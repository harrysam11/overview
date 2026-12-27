# BYOK owner encryption

## Owner-controlled encryption key

The web and Android file-encryption workflows accept either:
- A generated portable `hfkey1:` owner key containing 256 bits from the platform cryptographic random-number generator, or
- An existing 12–1,024 character passphrase for backward compatibility.

The key string is used as input to the existing PBKDF2-HMAC-SHA-256 (310,000 rounds) and AES-256-GCM envelope. Web and Android use the same secret and envelope format. No existing encrypted file is migrated or rewritten.

The Local Data page can generate an owner key and download a recovery text file. The recovery file is plaintext by design: store it offline, preferably in more than one physically secure location. Never upload it to the same cloud account as encrypted backups. Anyone who obtains it can decrypt corresponding backups. HabitFlow does not transmit or persist this key. If the key is lost, HabitFlow cannot recover it.

## What this key protects

The owner key is accepted by:
- Encrypted per-file backup to supported external cloud providers.
- Full-vault snapshot backup to supported external cloud providers.
- Encrypted full-vault backup to a user-selected local browser folder (where the File System Access API is supported).
- The standalone Android SAF folder encrypt/restore companion.

Full-vault restore validates the backup schema and merges records into the currently unlocked local vault. It does not invoke destructive replacement. Per-file restore downloads the decrypted file; it does not silently overwrite a destination file.

The local IndexedDB vault has its own existing passphrase/unlock lifecycle. The external-backup BYOK key is not automatically the local-vault unlock key. The separate encrypted Supabase vault sync also retains its own cloud-sync passphrase. A unified key migration across these separate encryption domains is not implemented; do not assume one key unlocks every existing store.

## External provider setup is optional

Google Drive, OneDrive and Dropbox app registrations are optional. The local vault, offline app shell, local encrypted exports and local-folder backups do not require provider client IDs. Without an app registration, the cloud provider cannot be connected and the UI should report it as unconfigured rather than simulate a connection.

OneDrive and Dropbox public app IDs can be entered in the External Cloud Storage panel and are saved in this browser's localStorage. They are public identifiers, not secrets. Google requires a matching browser client ID and server-side client ID plus confidential secret in the deployment environment. The Google secret must never be placed in browser settings, source code, chat, or a `VITE_` variable.

## AI provider BYOK

The AI Habit Coach supports an optional OpenAI-compatible endpoint, model and owner-supplied API key. The API key is held in page memory only and must be re-entered after reload. The prompt and habit context are sent directly to the endpoint selected by the owner; HabitFlow does not proxy or persist the key. Use HTTPS for remote endpoints; localhost Ollama is supported for local use. Do not send sensitive journal or finance information to a provider unless you trust its privacy policy.

## Backup limits and key rotation

- Full-vault snapshot import is limited to 15 MiB by the current backup validator.
- Individual encrypted external files are limited to 25 MiB and buffered in memory. Do not raise the limit without a reviewed streaming/chunked format.
- Browser folder grants are session-scoped in this implementation; reselect the folder after a reload.
- External cloud backups are user-initiated; they are not continuous background folder sync.
- No automatic key rotation exists. Rotation requires decrypting and re-encrypting each object, verifying new copies, and retaining originals until verification succeeds.

## Security boundary

AES-GCM authenticates encrypted contents, and opaque names hide original filenames from provider listings. Providers can still observe account identity, app identity, IP address, access times and ciphertext sizes. This is not a guarantee of zero metadata leakage or an independent security certification.
