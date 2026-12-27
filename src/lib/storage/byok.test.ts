import { describe, expect, it } from "vitest";
import { generateOwnerKey, isOwnerKey, validateEncryptionSecret } from "./byok";

describe("owner BYOK key", () => {
  it("generates a portable 256-bit key", () => {
    const key = generateOwnerKey();
    expect(isOwnerKey(key)).toBe(true);
    expect(key).toMatch(/^hfkey1:[A-Za-z0-9_-]{43}$/);
  });

  it("generates independent keys", () => {
    expect(generateOwnerKey()).not.toBe(generateOwnerKey());
  });

  it("accepts legacy passphrases without changing their compatibility", () => {
    expect(validateEncryptionSecret("a sufficiently long passphrase")).toBe(true);
    expect(validateEncryptionSecret("short")).toBe(false);
  });

  it("rejects malformed BYOK values", () => {
    expect(isOwnerKey("hfkey1:short")).toBe(false);
    expect(validateEncryptionSecret("hfkey1:short")).toBe(false);
  });
});
