import { z } from "zod";

const APP_ID = "habitflow-lifeos";
const FORMAT = "habitflow-encrypted-file";
const VERSION = 1;
const KDF_ITERATIONS = 310_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const trustedEnvelopes = new WeakSet<object>();

const envelopeSchema = z.object({
  app: z.literal(APP_ID),
  format: z.literal(FORMAT),
  version: z.literal(VERSION),
  kdf: z.literal("PBKDF2-SHA256"),
  iterations: z.literal(KDF_ITERATIONS),
  salt: z.string().min(20).max(32),
  iv: z.string().min(16).max(24),
  ciphertext: z.string().min(1).max(36_000_000),
}).strict();

export type EncryptedExternalFile = z.infer<typeof envelopeSchema>;

export const parseEncryptedExternalFile = (value: unknown): EncryptedExternalFile => {
  const parsed = envelopeSchema.safeParse(value);
  if (!parsed.success) throw new Error("Encrypted file format is invalid or unsupported.");
  return parsed.data;
};

export const validateEncryptedExternalFile = (value: unknown): EncryptedExternalFile => {
  const parsed = parseEncryptedExternalFile(value);
  if (!value || typeof value !== "object" || !trustedEnvelopes.has(value)) {
    throw new Error("Only a locally encrypted or authenticated HabitFlow file can be uploaded.");
  }
  return parsed;
};

export interface DecryptedExternalFile {
  name: string;
  type: string;
  blob: Blob;
}

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
};
const fromBase64 = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};
const randomBytes = (length: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
};
const deriveKey = async (passphrase: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> => {
  if (!globalThis.crypto?.subtle) throw new Error("Secure encryption requires HTTPS or localhost and Web Crypto.");
  if (passphrase.length < 12 || passphrase.length > 1024) throw new Error("Use an encryption passphrase between 12 and 1,024 characters.");
  const material = await crypto.subtle.importKey(
    "raw", encoder.encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: KDF_ITERATIONS, hash: "SHA-256" },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
};
const aadFor = (ownerScope: string) => {
  if (!ownerScope || ownerScope.length > 256) throw new Error("A valid owner scope is required.");
  return encoder.encode(`${APP_ID}:${FORMAT}:v${VERSION}:${ownerScope}`);
};

export const encryptExternalFile = async (
  file: File,
  passphrase: string,
  ownerScope: string,
): Promise<EncryptedExternalFile> => {
  if (!(file instanceof Blob)) throw new Error("A valid file is required.");
  if (file.size > MAX_FILE_BYTES) throw new Error("Files larger than 25 MB are not supported by this encrypted-file format.");
  const name = typeof file.name === "string" ? file.name.slice(0, 255) : "file";
  const type = (file.type || "application/octet-stream").slice(0, 255);
  const content = new Uint8Array(await file.arrayBuffer());
  const metadata = encoder.encode(JSON.stringify({ name, type, size: content.byteLength }));
  const plaintext = new Uint8Array(4 + metadata.byteLength + content.byteLength);
  new DataView(plaintext.buffer).setUint32(0, metadata.byteLength, false);
  plaintext.set(metadata, 4);
  plaintext.set(content, 4 + metadata.byteLength);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  let ciphertext: ArrayBuffer;
  try {
    const key = await deriveKey(passphrase, salt);
    ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aadFor(ownerScope), tagLength: 128 },
      key,
      plaintext,
    );
  } finally {
    plaintext.fill(0);
    content.fill(0);
    metadata.fill(0);
  }
  const envelope = envelopeSchema.parse({
    app: APP_ID, format: FORMAT, version: VERSION, kdf: "PBKDF2-SHA256",
    iterations: KDF_ITERATIONS, salt: toBase64(salt), iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  });
  trustedEnvelopes.add(envelope);
  return envelope;
};

export const decryptExternalFile = async (
  value: unknown,
  passphrase: string,
  ownerScope: string,
): Promise<DecryptedExternalFile> => {
  const envelope = parseEncryptedExternalFile(value);
  try {
    const key = await deriveKey(passphrase, fromBase64(envelope.salt));
    const plaintext = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(envelope.iv), additionalData: aadFor(ownerScope), tagLength: 128 },
      key,
      fromBase64(envelope.ciphertext),
    ));
    try {
      if (plaintext.byteLength < 4) throw new Error("Invalid encrypted file payload.");
      const metadataLength = new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength).getUint32(0, false);
      if (metadataLength < 2 || metadataLength > 1024 || 4 + metadataLength > plaintext.byteLength) {
        throw new Error("Invalid encrypted file metadata.");
      }
      const metadata = JSON.parse(decoder.decode(plaintext.subarray(4, 4 + metadataLength))) as {
        name?: unknown; type?: unknown; size?: unknown;
      };
      const content = plaintext.slice(4 + metadataLength);
      if (
        typeof metadata.name !== "string" || metadata.name.length > 255 ||
        typeof metadata.type !== "string" || metadata.type.length > 255 ||
        metadata.size !== content.byteLength
      ) throw new Error("Encrypted file metadata failed validation.");
      const blob = new Blob([content], { type: metadata.type || "application/octet-stream" });
      content.fill(0);
      trustedEnvelopes.add(value as object);
      return { name: metadata.name, type: metadata.type || "application/octet-stream", blob };
    } finally {
      plaintext.fill(0);
    }
  } catch {
    throw new Error("Encryption passphrase is incorrect or the encrypted file was modified.");
  }
};

export const createOpaqueExternalObjectName = (): string => {
  const id = toBase64(randomBytes(18)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `hf-${id}.hfe`;
};
