# BYOK owner encryption

## Owner-controlled key format

The web and Android file-encryption workflows accept either:
- An existing 12–1,024 character passphrase (backward compatible), or
- A generated owner key in the portable `hfkey1:` format.

The owner key contains 256 bits from the platform cryptographic random-number generator. Its canonical ASCII representation is supplied as the encryption secret to the existing PBKDF2-HMAC-SHA-256 (310,000 rounds) and AES-256-GCM envelope. Android and web therefore use the same exact secret and existing envelope format; no ciphertext migration is needed for existing passphrase-encrypted files.

The web Local Data panel can generate an owner key and download a recovery text file. The recovery file is plaintext by design: store it offline, preferably in more than one physically secure location. Never upload it to the same cloud account as encrypted backups. Anyone who obtains it can decrypt the corresponding files. HabitFlow does not transmit or persist this key.

## Important current limits

- This first BYOK increment covers the encryption secret for per-file cloud backups and the Android SAF companion. Enter the same owner key in both.
- The cloud vault snapshot still uses its existing passphrase interface. A coordinated vault-key migration and recovery workflow is not yet implemented; do not assume this file key automatically decrypts an older cloud-vault snapshot.
- Provider OAuth client IDs are public application identifiers, not encryption keys. They remain configured through the documented build environment in this increment; per-owner OAuth app registration/configuration UI is still outstanding. Google confidential client secrets must remain server-side and must never be placed in browser settings.
- The AI Habit Coach supports an optional OpenAI-compatible BYOK endpoint. The API key stays in page memory only and must be re-entered after reload; endpoint/model are session-only. The prompt and habit names/context are sent directly to the endpoint you choose. HabitFlow does not proxy, persist, or log the key. Use HTTPS for remote endpoints; HTTP is allowed only for localhost. The local heuristic and Ollama paths remain available without a remote API.
- Existing passphrase-encrypted files remain readable. No existing data or remote backup is rewritten.

## Recovery and loss

A lost owner key cannot be reconstructed by HabitFlow or the cloud provider. Verify the recovery file before encrypting important data. Do not rotate keys by replacing the old key in place: rotation requires decrypting and re-encrypting each object, verifying the new copies, and retaining the originals until verification succeeds.
