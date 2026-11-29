import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/local/backup", () => ({
  backupCounts: vi.fn(),
  exportLocalData: vi.fn(),
  mergeLocalData: vi.fn(),
  parseBackup: vi.fn(),
}));
import { localVaultDataSchema, type LocalBackup } from "@/lib/local/schema";
import { decryptCloudBackup, encryptCloudBackup } from "./encryptedCloudVault";

const passphrase = "synthetic-test-passphrase-2026";
const userId = "00000000-0000-4000-8000-000000000001";

const makeBackup = (): LocalBackup => ({
  app: "habitflow-lifeos",
  schema_version: 4,
  exported_at: "2026-11-29T00:00:00.000Z",
  data: localVaultDataSchema.parse({
    habits: [],
    daily_records: [],
    journal_entries: [],
    tasks: [{ id: "task-1", title: "Synthetic test task", done: false }],
  }),
});

describe("encrypted cloud vault cryptography", () => {
  beforeAll(() => {
    if (!globalThis.crypto?.subtle) {
      throw new Error("The test runtime must provide Web Crypto.");
    }
  });

  it("round-trips a synthetic local backup", async () => {
    const backup = makeBackup();
    const envelope = await encryptCloudBackup(backup, passphrase, userId);

    await expect(decryptCloudBackup(envelope, passphrase, userId)).resolves.toEqual(backup);
    expect(envelope.app).toBe("habitflow-lifeos");
    expect(envelope.format).toBe("encrypted-cloud-vault");
    expect(envelope.iterations).toBe(310_000);
  });

  it("rejects a wrong passphrase", async () => {
    const envelope = await encryptCloudBackup(makeBackup(), passphrase, userId);

    await expect(decryptCloudBackup(envelope, "a-different-passphrase", userId))
      .rejects.toThrow("Cloud passphrase is incorrect or the encrypted vault is damaged.");
  });

  it("rejects ciphertext tampering", async () => {
    const envelope = await encryptCloudBackup(makeBackup(), passphrase, userId);
    const bytes = Uint8Array.from(atob(envelope.ciphertext), (character) => character.charCodeAt(0));
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    const tampered = {
      ...envelope,
      ciphertext: btoa(String.fromCharCode(...bytes)),
    };

    await expect(decryptCloudBackup(tampered, passphrase, userId))
      .rejects.toThrow("Cloud passphrase is incorrect or the encrypted vault is damaged.");
  });

  it("binds ciphertext to the authenticated user id", async () => {
    const envelope = await encryptCloudBackup(makeBackup(), passphrase, userId);

    await expect(decryptCloudBackup(envelope, passphrase, "00000000-0000-4000-8000-000000000002"))
      .rejects.toThrow("Cloud passphrase is incorrect or the encrypted vault is damaged.");
  });

  it("rejects unsupported envelope versions and KDF parameters before decrypting", async () => {
    const envelope = await encryptCloudBackup(makeBackup(), passphrase, userId);

    await expect(decryptCloudBackup({ ...envelope, version: 2 }, passphrase, userId))
      .rejects.toThrow("Cloud vault format is invalid or unsupported.");
    await expect(decryptCloudBackup({ ...envelope, iterations: 100_000 }, passphrase, userId))
      .rejects.toThrow("Cloud vault format is invalid or unsupported.");
  });
});
