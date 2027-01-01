import { z } from "zod";
import { getLocalDb, LocalStoreError, type EncryptedVaultRecord } from "./localDb";
import { isSqliteVaultEnabled, readSqliteVaultRecord, writeSqliteVaultRecord } from "./sqliteVault";
import {
  BACKUP_APP_ID,
  backupSchema,
  backupSchemaV2,
  backupSchemaV3,
  backupSchemaV4,
  legacyBackupSchema,
  encryptedPayloadSchema,
  localProjectSchema,
  localTaskSchema,
  localVaultDataSchema,
  LIMITS,
  type LocalBackup,
  type LocalProject,
  type LocalTask,
  type LocalVaultData,
  SYNC_COLLECTIONS,
  type SyncTombstone,
} from "./schema";

const PBKDF2_ITERATIONS = 310_000;
const VAULT_ID = "primary" as const;

const readVaultRecord = async (db: Awaited<ReturnType<typeof getLocalDb>>) =>
  isSqliteVaultEnabled() ? readSqliteVaultRecord() : db.get("vault", VAULT_ID);

const writeVaultRecord = async (
  db: Awaited<ReturnType<typeof getLocalDb>>,
  record: EncryptedVaultRecord,
  expectedRevision: number | null,
): Promise<boolean> => {
  if (isSqliteVaultEnabled()) return writeSqliteVaultRecord(record, expectedRevision);
  const tx = db.transaction("vault", "readwrite");
  const store = tx.objectStore("vault");
  const latest = await store.get(VAULT_ID);
  if (expectedRevision === null ? Boolean(latest) : !latest || latest.revision !== expectedRevision) {
    tx.abort();
    try { await tx.done; } catch { /* expected conflict abort */ }
    return false;
  }
  await store.put(record);
  await tx.done;
  return true;
};
const BACKUP_KIND = "encrypted-backup" as const;
export const LOCAL_VAULT_CHANGED_EVENT = "habitflow:local-vault-changed";
export const CLOUD_SYNC_CONFIG_CHANGED_EVENT = "habitflow:cloud-sync-config-changed";
const CLOUD_SECRET_META_KEY = "cloud_sync_secret";
const CLOUD_SECRET_AAD = new TextEncoder().encode("habitflow:cloud-sync-secret:v1");
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export class LocalVaultError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "LocalVaultError";
  }
}

const backupEnvelopeSchema = encryptedPayloadSchema.extend({
  app: z.literal(BACKUP_APP_ID),
  kind: z.literal(BACKUP_KIND),
});

let activeKey: CryptoKey | null = null;
let activeSalt: Uint8Array<ArrayBuffer> | null = null;
let mutationQueue: Promise<void> = Promise.resolve();

const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(binary);
};

const fromBase64 = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const randomBytes = (length: number): Uint8Array<ArrayBuffer> => {
  const value = new Uint8Array(length);
  crypto.getRandomValues(value);
  return value;
};

const deriveKey = async (passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> => {
  if (!globalThis.crypto?.subtle) {
    throw new LocalVaultError("Secure encryption is unavailable. Open HabitFlow on localhost or a secure local connection.");
  }
  const material = await crypto.subtle.importKey("raw", encoder.encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
};

const encryptJson = async (value: unknown, key: CryptoKey, salt: Uint8Array) => {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(JSON.stringify(value)));
  return {
    version: 1 as const,
    kdf: "PBKDF2-SHA256" as const,
    iterations: PBKDF2_ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
};

const decryptJson = async (payload: { salt: string; iv: string; ciphertext: string; iterations: number }, passphrase: string) => {
  try {
    const salt = fromBase64(payload.salt);
    const key = await deriveKey(passphrase, salt, payload.iterations);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(payload.iv) },
      key,
      fromBase64(payload.ciphertext),
    );
    return { value: JSON.parse(decoder.decode(plaintext)) as unknown, key, salt };
  } catch (error) {
    if (error instanceof LocalVaultError) throw error;
    throw new LocalVaultError("Passphrase is incorrect or the encrypted data is damaged.", error);
  }
};

const readLegacyData = async (): Promise<LocalVaultData> => {
  const db = await getLocalDb();
  const tx = db.transaction(["habits", "daily_records", "journal_entries"], "readonly");
  const [habits, daily_records, journal_entries] = await Promise.all([
    tx.objectStore("habits").getAll(),
    tx.objectStore("daily_records").getAll(),
    tx.objectStore("journal_entries").getAll(),
  ]);
  await tx.done;
  let tasks: unknown[] = [];
  let projects: unknown[] = [];
  try {
    if (typeof localStorage !== "undefined") {
      const savedTasks = localStorage.getItem("habitflow-lifeos-tasks");
      const savedProjects = localStorage.getItem("habitflow-lifeos-projects");
      tasks = savedTasks ? JSON.parse(savedTasks) as unknown[] : [];
      projects = savedProjects ? JSON.parse(savedProjects) as unknown[] : [];
    }
  } catch (error) {
    throw new LocalVaultError("Older local tasks or projects could not be read. Existing data was left unchanged.", error);
  }
  const parsed = localVaultDataSchema.safeParse({ habits, daily_records, journal_entries, tasks, projects });
  if (!parsed.success) throw new LocalVaultError("Older local data needs repair before it can be encrypted. Existing data was left unchanged.", parsed.error);
  return parsed.data;
};

const migrateLegacyDataAtomically = async (data: LocalVaultData, key: CryptoKey, salt: Uint8Array) => {
  const payload = await encryptJson(data, key, salt);
  const db = await getLocalDb();
  const tx = db.transaction(["vault", "habits", "daily_records", "journal_entries"], "readwrite");
  const vault = tx.objectStore("vault");
  const existing = await vault.get(VAULT_ID);
  if (existing) {
    tx.abort();
    throw new LocalVaultError("Another tab initialized the secure vault. Reload and unlock it.");
  }
  await Promise.all([
    vault.add({ id: VAULT_ID, ...payload, revision: 1 }),
    tx.objectStore("habits").clear(),
    tx.objectStore("daily_records").clear(),
    tx.objectStore("journal_entries").clear(),
  ]);
  await tx.done;
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem("habitflow-lifeos-tasks");
    localStorage.removeItem("habitflow-lifeos-projects");
  } catch {
    // Encrypted task/project copies are already committed; legacy keys can be removed later.
  }
};

const clearLegacyBrowserStoresAfterSqliteMigration = async () => {
  const db = await getLocalDb();
  const tx = db.transaction(["habits", "daily_records", "journal_entries"], "readwrite");
  await Promise.all([
    tx.objectStore("habits").clear(),
    tx.objectStore("daily_records").clear(),
    tx.objectStore("journal_entries").clear(),
  ]);
  await tx.done;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem("habitflow-lifeos-tasks");
      localStorage.removeItem("habitflow-lifeos-projects");
    }
  } catch {
    // The encrypted SQLite vault is already committed; stale legacy keys can be removed later.
  }
};

const withMutationLock = async <T>(operation: () => Promise<T>): Promise<T> => {
  const lockManager = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (lockManager) return lockManager.request("habitflow-local-vault", { mode: "exclusive" }, operation);
  const previous = mutationQueue;
  let release = () => {};
  mutationQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
};

export const hasEncryptedVault = async () => {
  const db = await getLocalDb();
  const activeRecord = await readVaultRecord(db);
  if (activeRecord) return true;
  // Preserve the existing unlock screen while an IndexedDB vault awaits first-run migration.
  return isSqliteVaultEnabled() ? Boolean(await db.get("vault", VAULT_ID)) : false;
};

const removeLegacyTaskKeys = () => {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem("habitflow-lifeos-tasks");
    localStorage.removeItem("habitflow-lifeos-projects");
  } catch {
    // The encrypted vault remains authoritative if storage cleanup is blocked.
  }
};

export const getPassphraseHint = async (): Promise<string | null> => {
  try {
    const db = await getLocalDb();
    const hint = await db.get("meta", "passphrase_hint");
    return typeof hint === "string" ? hint : null;
  } catch {
    return null;
  }
};

export const setPassphraseHint = async (hint: string | null): Promise<void> => {
  const db = await getLocalDb();
  if (hint && hint.trim()) {
    await db.put("meta", hint.trim(), "passphrase_hint");
  } else {
    await db.delete("meta", "passphrase_hint");
  }
};

export const getLastBackupTime = async (): Promise<string | null> => {
  try {
    const db = await getLocalDb();
    const time = await db.get("meta", "last_backup_at");
    return typeof time === "string" ? time : null;
  } catch {
    return null;
  }
};

export const recordBackupTime = async (): Promise<void> => {
  try {
    const db = await getLocalDb();
    await db.put("meta", new Date().toISOString(), "last_backup_at");
  } catch {
    // non-fatal
  }
};

export const unlockLocalVault = async (passphrase: string, hint?: string | null): Promise<void> => {
  if (passphrase.length < 12 || passphrase.length > 1024) {
    throw new LocalVaultError("Use a passphrase between 12 and 1,024 characters.");
  }
  const db = await getLocalDb();
  let encrypted = await readVaultRecord(db);
  if (!encrypted && isSqliteVaultEnabled()) {
    const browserRecord = await db.get("vault", VAULT_ID);
    if (browserRecord) {
      const copied = { ...browserRecord, revision: 1 };
      if (await writeSqliteVaultRecord(copied, null)) encrypted = copied;
      else encrypted = await readSqliteVaultRecord();
    }
  }
  if (encrypted) {
    const parsed = encryptedPayloadSchema.safeParse(encrypted);
    if (!parsed.success) throw new LocalVaultError("The encrypted data format is damaged.");
    const decrypted = await decryptJson(parsed.data, passphrase);
    const valid = localVaultDataSchema.safeParse(decrypted.value);
    if (!valid.success) throw new LocalVaultError("The encrypted data failed its integrity check.");
    activeKey = decrypted.key;
    activeSalt = decrypted.salt;
    removeLegacyTaskKeys();
    return;
  }

  const legacyData = await readLegacyData();
  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt);
  await withMutationLock(async () => {
    const existing = await readVaultRecord(db);
    if (existing) throw new LocalVaultError("Another tab initialized the secure vault. Reload and unlock it.");
    if (isSqliteVaultEnabled()) {
      const payload = await encryptJson(legacyData, key, salt);
      const created = await writeSqliteVaultRecord({ id: VAULT_ID, ...payload, revision: 1 }, null);
      if (!created) throw new LocalVaultError("Another tab initialized the SQLite vault. Reload and unlock it.");
      // Only clear the legacy plaintext stores after the encrypted SQLite record is committed.
      try {
        await clearLegacyBrowserStoresAfterSqliteMigration();
      } catch {
        // Keep the committed encrypted SQLite vault authoritative if legacy cleanup is blocked.
      }
    } else {
      await migrateLegacyDataAtomically(legacyData, key, salt);
    }
    if (hint && hint.trim()) {
      await db.put("meta", hint.trim(), "passphrase_hint");
    }
  });
  activeKey = key;
  activeSalt = salt;
  removeLegacyTaskKeys();
};

export const changePassphrase = async (newPassphrase: string, newHint?: string | null): Promise<void> => {
  if (newPassphrase.length < 12 || newPassphrase.length > 1024) {
    throw new LocalVaultError("Use a passphrase between 12 and 1,024 characters.");
  }
  const { key } = requireUnlocked();
  const db = await getLocalDb();
  const currentRecord = await readVaultRecord(db);
  if (!currentRecord) throw new LocalVaultError("Encrypted local data could not be found.");
  const currentData = await decryptVaultRecord(currentRecord, key);
  const storedCloudSecret = await db.get("meta", CLOUD_SECRET_META_KEY);
  const cloudSecret = storedCloudSecret ? await decryptCloudSecret(storedCloudSecret, key) : null;

  const newSalt = randomBytes(16);
  const newKey = await deriveKey(newPassphrase, newSalt);
  const payload = await encryptJson(currentData, newKey, newSalt);
  const rewrappedCloudSecret = cloudSecret ? await encryptCloudSecret(cloudSecret, newKey) : null;

  await withMutationLock(async () => {
    if (isSqliteVaultEnabled()) {
      const saved = await writeSqliteVaultRecord(
        { id: VAULT_ID, ...payload, revision: (currentRecord.revision ?? 0) + 1 },
        currentRecord.revision ?? 0,
      );
      if (!saved) throw new LocalVaultError("Another tab changed the vault. Please retry.");
      if (rewrappedCloudSecret) await db.put("meta", rewrappedCloudSecret, CLOUD_SECRET_META_KEY);
      if (newHint !== undefined) {
        if (newHint && newHint.trim()) await db.put("meta", newHint.trim(), "passphrase_hint");
        else await db.delete("meta", "passphrase_hint");
      }
      return;
    }
    const tx = db.transaction(["vault", "meta"], "readwrite");
    const vaultStore = tx.objectStore("vault");
    const metaStore = tx.objectStore("meta");
    const latest = await vaultStore.get(VAULT_ID);
    if (rewrappedCloudSecret) await metaStore.put(rewrappedCloudSecret, CLOUD_SECRET_META_KEY);
    await vaultStore.put({ id: VAULT_ID, ...payload, revision: (latest?.revision ?? 0) + 1 });
    if (newHint !== undefined) {
      if (newHint && newHint.trim()) await metaStore.put(newHint.trim(), "passphrase_hint");
      else await metaStore.delete("passphrase_hint");
    }
    await tx.done;
  });

  activeKey = newKey;
  activeSalt = newSalt;
};

export const lockLocalVault = () => {
  activeKey = null;
  activeSalt = null;
};

const encryptCloudSecret = async (secret: string, key: CryptoKey) => {
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: CLOUD_SECRET_AAD, tagLength: 128 },
    key,
    encoder.encode(secret),
  );
  return { version: 1, iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
};

const decryptCloudSecret = async (value: unknown, key: CryptoKey): Promise<string> => {
  if (!value || typeof value !== "object") throw new LocalVaultError("Saved cloud sync settings are invalid.");
  const candidate = value as { version?: unknown; iv?: unknown; ciphertext?: unknown };
  if (candidate.version !== 1 || typeof candidate.iv !== "string" || typeof candidate.ciphertext !== "string") {
    throw new LocalVaultError("Saved cloud sync settings are invalid.");
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(candidate.iv), additionalData: CLOUD_SECRET_AAD, tagLength: 128 },
      key,
      fromBase64(candidate.ciphertext),
    );
    return decoder.decode(plaintext);
  } catch (error) {
    throw new LocalVaultError("Saved cloud sync settings could not be unlocked. Reconnect cloud sync.", error);
  }
};

const notifyVaultChanged = (eventName = LOCAL_VAULT_CHANGED_EVENT) => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(eventName));
};

export const setCloudSyncPassphrase = async (passphrase: string): Promise<void> => {
  if (passphrase.length < 12 || passphrase.length > 1024) {
    throw new LocalVaultError("Use a cloud passphrase between 12 and 1,024 characters.");
  }
  const { key } = requireUnlocked();
  const db = await getLocalDb();
  const encrypted = await encryptCloudSecret(passphrase, key);
  await db.put("meta", encrypted, CLOUD_SECRET_META_KEY);
  notifyVaultChanged(CLOUD_SYNC_CONFIG_CHANGED_EVENT);
};

export const getCloudSyncPassphrase = async (): Promise<string | null> => {
  const { key } = requireUnlocked();
  const db = await getLocalDb();
  const encrypted = await db.get("meta", CLOUD_SECRET_META_KEY);
  if (!encrypted) return null;
  return decryptCloudSecret(encrypted, key);
};

export const clearCloudSyncPassphrase = async (): Promise<void> => {
  const db = await getLocalDb();
  await db.delete("meta", CLOUD_SECRET_META_KEY);
  notifyVaultChanged(CLOUD_SYNC_CONFIG_CHANGED_EVENT);
};

const mergeSyncTombstones = (current: SyncTombstone[], incoming: SyncTombstone[]): SyncTombstone[] => {
  const merged = new Map<string, SyncTombstone>();
  for (const item of [...current, ...incoming]) {
    const key = `${item.collection}:${item.id}`;
    const previous = merged.get(key);
    if (!previous || item.deleted_at > previous.deleted_at) merged.set(key, item);
  }
  return Array.from(merged.values());
};

const applySyncTombstones = (data: LocalVaultData, tombstones: SyncTombstone[]): LocalVaultData => {
  const blocked = new Set(tombstones.map((item) => `${item.collection}:${item.id}`));
  const next = { ...data, sync_tombstones: tombstones } as LocalVaultData;
  for (const collection of SYNC_COLLECTIONS) {
    const rows = (next as unknown as Record<string, unknown>)[collection];
    if (Array.isArray(rows)) {
      (next as unknown as Record<string, unknown>)[collection] =
        rows.filter((row) => !row || typeof row !== "object" || !("id" in row) ||
          !blocked.has(`${collection}:${String((row as { id: unknown }).id)}`));
    }
  }
  return next;
};

const requireUnlocked = () => {
  if (!activeKey || !activeSalt) throw new LocalVaultError("Unlock your local data to continue.");
  return { key: activeKey, salt: activeSalt };
};

const decryptVaultRecord = async (record: EncryptedVaultRecord, key: CryptoKey): Promise<LocalVaultData> => {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(record.iv) },
    key,
    fromBase64(record.ciphertext),
  );
  return localVaultDataSchema.parse(JSON.parse(decoder.decode(plaintext)) as unknown);
};

export const readVaultData = async (): Promise<LocalVaultData> => {
  const { key } = requireUnlocked();
  const db = await getLocalDb();
  const record = await readVaultRecord(db);
  if (!record) throw new LocalVaultError("Encrypted local data could not be found.");
  try {
    return await decryptVaultRecord(record, key);
  } catch (error) {
    throw new LocalVaultError("The encrypted data failed its integrity check.", error);
  }
};

export const updateVaultData = async (update: (data: LocalVaultData) => LocalVaultData, options: { emitChange?: boolean; trackDeletes?: boolean } = {}): Promise<LocalVaultData> => {
  const { key, salt } = requireUnlocked();
  return withMutationLock(async () => {
    const db = await getLocalDb();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const record = await readVaultRecord(db);
      if (!record) throw new LocalVaultError("Encrypted local data could not be found.");
      const current = await decryptVaultRecord(record, key);
      const proposed = localVaultDataSchema.parse(update(current));
      const tombstones = new Map<string, SyncTombstone>();
      for (const item of [...(current.sync_tombstones || []), ...(proposed.sync_tombstones || [])]) tombstones.set(`${item.collection}:${item.id}`, item);
      const proposedIds = new Map<string, Set<string>>();
      for (const collection of SYNC_COLLECTIONS) {
        const rows = (proposed as unknown as Record<string, unknown>)[collection];
        proposedIds.set(collection, new Set(Array.isArray(rows) ? rows.map((row) => (row as { id: string }).id) : []));
      }
      const deletedAt = new Date().toISOString();
      if (options.trackDeletes !== false) for (const collection of SYNC_COLLECTIONS) {
        const rows = (current as unknown as Record<string, unknown>)[collection];
        if (!Array.isArray(rows)) continue;
        const nextIds = proposedIds.get(collection)!;
        for (const row of rows as Array<{ id: string }>) {
          if (!nextIds.has(row.id)) tombstones.set(`${collection}:${row.id}`, {
            collection,
            id: row.id,
            deleted_at: deletedAt,
          });
        }
      }
      const safeNext = applySyncTombstones(proposed, Array.from(tombstones.values()));
      const payload = await encryptJson(safeNext, key, salt);
      const saved = await writeVaultRecord(
        db,
        { id: VAULT_ID, ...payload, revision: (record.revision ?? 0) + 1 },
        record.revision ?? 0,
      );
      if (!saved) continue;
      if (options.emitChange !== false) notifyVaultChanged();
      return safeNext;
    }
    throw new LocalVaultError("Another tab is updating data. Please retry.");
  });
};

export const exportEncryptedBackup = async (backup: LocalBackup): Promise<string> => {
  const { key, salt } = requireUnlocked();
  const payload = await encryptJson(backup, key, salt);
  const encrypted = JSON.stringify({ app: BACKUP_APP_ID, kind: BACKUP_KIND, ...payload });
  if (new TextEncoder().encode(encrypted).byteLength > LIMITS.maxImportBytes) {
    throw new LocalVaultError("Backup is larger than 10 MB and cannot be exported.");
  }
  recordBackupTime().catch(() => {});
  return encrypted;
};

export const decryptBackupWithPassphrase = async (text: string, passphrase: string): Promise<LocalBackup> => {
  if (new TextEncoder().encode(text).byteLength > LIMITS.maxImportBytes) {
    throw new LocalVaultError("Backup is larger than 10 MB.");
  }
  if (passphrase.length < 12 || passphrase.length > 1024) throw new LocalVaultError("Use a passphrase between 12 and 1,024 characters.");
  let unknownJson: unknown;
  try {
    unknownJson = JSON.parse(text) as unknown;
  } catch {
    throw new LocalVaultError("Backup file is not valid JSON.");
  }
  const envelope = backupEnvelopeSchema.safeParse(unknownJson);
  if (!envelope.success) throw new LocalVaultError("This is not an encrypted HabitFlow backup.");
  const decrypted = await decryptJson(envelope.data, passphrase);
  
  const v4 = backupSchemaV4.safeParse(decrypted.value);
  if (v4.success) return v4.data;

  const v3 = backupSchemaV3.safeParse(decrypted.value);
  if (v3.success) {
    return {
      app: BACKUP_APP_ID,
      schema_version: 4,
      exported_at: v3.data.exported_at,
      data: localVaultDataSchema.parse(v3.data.data),
    };
  }

  const v2 = backupSchemaV2.safeParse(decrypted.value);
  if (v2.success) {
    return {
      app: BACKUP_APP_ID,
      schema_version: 4,
      exported_at: v2.data.exported_at,
      data: localVaultDataSchema.parse(v2.data.data),
    };
  }

  const v1 = legacyBackupSchema.safeParse(decrypted.value);
  if (v1.success) {
    return {
      app: BACKUP_APP_ID,
      schema_version: 4,
      exported_at: v1.data.exported_at,
      data: localVaultDataSchema.parse(v1.data.data),
    };
  }

  throw new LocalVaultError("Backup content failed validation.", v4.error);
};

export function validateLifeOsEntry(value: unknown, kind: "task"): LocalTask;
export function validateLifeOsEntry(value: unknown, kind: "project"): LocalProject;
export function validateLifeOsEntry(value: unknown, kind: "task" | "project"): LocalTask | LocalProject {
  const result = kind === "task" ? localTaskSchema.safeParse(value) : localProjectSchema.safeParse(value);
  if (!result.success) throw new LocalStoreError(`Invalid ${kind} data.`);
  return result.data;
}