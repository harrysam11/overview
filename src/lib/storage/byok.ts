const PREFIX = "hfkey1:";
const KEY_BYTES = 32;

/** Generates a high-entropy, portable 256-bit owner key. Keep the returned value private. */
export const generateOwnerKey = (): string => {
  if (!globalThis.crypto?.getRandomValues) throw new Error("Secure random generation is unavailable in this browser.");
  const bytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return PREFIX + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

/** Validate the portable key syntax. Existing 12+ character passphrases remain supported. */
export const isOwnerKey = (value: string): boolean => {
  if (!value.startsWith(PREFIX)) return false;
  const encoded = value.slice(PREFIX.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) return false;
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/") + "=";
    return atob(base64).length === KEY_BYTES;
  } catch {
    return false;
  }
};

export const validateEncryptionSecret = (value: string): boolean =>
  value.startsWith(PREFIX)
    ? isOwnerKey(value)
    : value.length >= 12 && value.length <= 1024;

/** Creates a user-controlled recovery download. The file is intentionally plaintext; store it offline. */
export const downloadOwnerKeyRecoveryFile = (key: string): void => {
  if (!isOwnerKey(key)) throw new Error("Generate or enter a valid HabitFlow owner key first.");
  const payload = [
    "HabitFlow BYOK recovery key",
    "Keep this file offline and private. Anyone with this key can decrypt your backups.",
    "Do not upload it to cloud storage or send it by email.",
    "",
    key,
    "",
  ].join("\n");
  const blob = new Blob([payload], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "habitflow-owner-key-recovery.txt";
  anchor.rel = "noopener";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
