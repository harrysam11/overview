import { beforeAll, describe, expect, it } from "vitest";
import {
  createOpaqueExternalObjectName,
  decryptExternalFile,
  encryptExternalFile,
  validateEncryptedExternalFile,
} from "./encryptedExternalFile";

const passphrase = "test-only-habitflow-passphrase-2026";
const ownerScope = "synthetic-user-scope-1";
const makeFile = () => {
  const blob = new Blob(["private document contents"], { type: "text/plain" }) as File;
  Object.defineProperty(blob, "name", { value: "private-notes.txt" });
  return blob;
};

describe("external file encryption", () => {
  beforeAll(() => {
    if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is required in the test runtime.");
  });
  it("round-trips file bytes and private metadata", async () => {
    const envelope = await encryptExternalFile(makeFile(), passphrase, ownerScope);
    const restored = await decryptExternalFile(envelope, passphrase, ownerScope);
    expect(restored.name).toBe("private-notes.txt");
    expect(restored.type).toBe("text/plain");
    expect(await restored.blob.text()).toBe("private document contents");
    expect(JSON.stringify(envelope)).not.toContain("private-notes.txt");
    expect(JSON.stringify(envelope)).not.toContain("private document contents");
    expect(validateEncryptedExternalFile(envelope)).toEqual(envelope);
  });
  it("requires authentication before a serialized envelope can be uploaded", async () => {
    const envelope = await encryptExternalFile(makeFile(), passphrase, ownerScope);
    const serialized = JSON.parse(JSON.stringify(envelope));
    expect(() => validateEncryptedExternalFile(serialized))
      .toThrow("Only a locally encrypted or authenticated HabitFlow file can be uploaded.");
    await decryptExternalFile(serialized, passphrase, ownerScope);
    expect(validateEncryptedExternalFile(serialized)).toEqual(envelope);
  });
  it("rejects a wrong passphrase", async () => {
    const envelope = await encryptExternalFile(makeFile(), passphrase, ownerScope);
    await expect(decryptExternalFile(envelope, "wrong-test-passphrase-2026", ownerScope))
      .rejects.toThrow("Encryption passphrase is incorrect or the encrypted file was modified.");
  });
  it("binds the ciphertext to its owner scope", async () => {
    const envelope = await encryptExternalFile(makeFile(), passphrase, ownerScope);
    await expect(decryptExternalFile(envelope, passphrase, "another-user-scope"))
      .rejects.toThrow("Encryption passphrase is incorrect or the encrypted file was modified.");
  });
  it("rejects modified ciphertext", async () => {
    const envelope = await encryptExternalFile(makeFile(), passphrase, ownerScope);
    const bytes = Uint8Array.from(atob(envelope.ciphertext), (c) => c.charCodeAt(0));
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    const tampered = { ...envelope, ciphertext: btoa(String.fromCharCode(...bytes)) };
    await expect(decryptExternalFile(tampered, passphrase, ownerScope))
      .rejects.toThrow("Encryption passphrase is incorrect or the encrypted file was modified.");
  });
  it("creates opaque names without user filenames", () => {
    const first = createOpaqueExternalObjectName();
    const second = createOpaqueExternalObjectName();
    expect(first).toMatch(/^hf-[A-Za-z0-9_-]+\.hfe$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain("private-notes");
  });
  it("rejects unsupported envelope versions", async () => {
    const envelope = await encryptExternalFile(makeFile(), passphrase, ownerScope);
    await expect(decryptExternalFile({ ...envelope, version: 2 }, passphrase, ownerScope))
      .rejects.toThrow("Encrypted file format is invalid or unsupported.");
  });
});
