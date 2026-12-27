# Secure external storage

## Security boundary

HabitFlow encrypts file bytes and file metadata in the client before calling a provider API. Provider object names are random opaque identifiers. The original filename, MIME type, and byte length are authenticated inside ciphertext. A provider can still observe the connected account, ciphertext size, access time, IP address, and the app's OAuth identity.

### Encryption primitive

`src/lib/storage/encryptedExternalFile.ts` provides:
- AES-256-GCM with a fresh random 96-bit IV per encryption.
- PBKDF2-HMAC-SHA-256 with 310,000 iterations and a fresh 128-bit salt.
- Authenticated additional data binds ciphertext to app format/version and caller-supplied owner scope.
- Original filename and MIME type are encrypted, not provider metadata.
- Strict envelope validation and authenticated decryption.
- Uploads accept only envelope objects generated locally or authenticated by successful decryption in the current app session.
- 25 MiB hard limit. This implementation buffers one file in memory; do not raise the limit or use it for large files without a separately reviewed streaming/chunked format.

The passphrase/key is supplied at call time and is never persisted by this module. The UI keeps it in component memory only. The generated `hfkey1:` owner key is portable between web and Android; the recovery file is downloaded only at the user's request. Keep that recovery file offline and private. Never put keys or passphrases in URLs, logs, analytics, provider metadata, or source code.

### Provider adapters and UI

`src/lib/storage/encryptedStorageProviders.ts` contains upload/list/download/explicit-delete adapters for Google Drive, OneDrive, and Dropbox. They accept only validated encrypted envelopes and opaque object names. The OAuth layer supplies access tokens held in module memory; no token is written to localStorage, IndexedDB, the database, URLs, logs, or analytics.

The Local Data page includes:
- Manual per-file encrypted upload and restore.
- Full-vault snapshot backup encrypted before upload; restore validates the snapshot and merges records into the current vault. It does not call the destructive replace path.
- Manual encrypted full-vault backup to a user-selected local browser folder where the File System Access API is supported.
- Restore from a selected encrypted local backup file.
- No provider delete action in the UI. New backups use new opaque names and do not overwrite earlier backups.

Full-vault import is limited to 15 MiB by the backup validator; individual external files are limited to 25 MiB. The browser folder handle is session-only and folder contents are not scanned until the user explicitly starts an operation.

App-folder boundaries:
- Google Drive: a user-visible `HabitFlow Backups` folder created and accessed using the narrow `drive.file` scope.
- OneDrive: `special/approot` using delegated `Files.ReadWrite.AppFolder`, currently limited to personal Microsoft accounts. OneDrive for Business/work-school accounts need a separate least-privilege permission review.
- Dropbox: app-folder root (configure the Dropbox app as App Folder).

Provider setup is optional for local/offline functionality. Without provider app registration values, cloud sign-in is unavailable and the UI must report the provider as not configured; it must not simulate a connection. OneDrive and Dropbox public app IDs can be entered in the UI. Google requires a matching browser client ID plus server-side client ID and confidential secret in the deployment environment; never put the Google secret in browser code or chat.

The provider adapters do not implement background sync, token refresh, disconnect cleanup, or automatic deletion. The separate OAuth module implements Authorization Code + PKCE. Google token exchange runs through a same-origin Vercel function because its confidential client secret must remain server-side. Microsoft and Dropbox use public-client PKCE exchanges. Access tokens are memory-only; there is no refresh-token persistence, so users reconnect after expiry or page reload. See `docs/EXTERNAL_STORAGE_OAUTH_SETUP.md` for provider registration.

## Android companion status

A native Android app exists under `android/`. It uses Android's Storage Access Framework (SAF) to request access only to a user-selected folder, stores the persistable folder URI permission, encrypts top-level files into opaque `.hfe` copies, and restores encrypted copies without overwriting existing files. Original files are never deleted. It does not request broad storage or internet permission, disables Android app backup, and blocks screenshots while open.

The Android implementation uses the same PBKDF2/AES-GCM envelope and owner scope as the web module. The passphrase is entered for each operation and is not persisted. It currently does not use Android Keystore because it does not cache encryption keys or provider tokens. A future OAuth/token cache must use Keystore-backed encryption.

The companion is standalone: it is not bridged to the PWA, does not provide cloud OAuth, and does not run background WorkManager sync. It remains a user-initiated local-folder encrypt/restore tool. Do not describe it as automatic folder sync.

## Release gates

- Wrong passphrase, altered ciphertext, wrong owner scope, malformed envelope and unsupported versions fail closed.
- Inspect actual network requests: no plaintext bytes, filenames, MIME types, passphrases, or vault data.
- Verify each OAuth app registration, exact redirect URI, requested scopes, and app-folder permissions with provider test accounts before enabling cloud use.
- Revoked/expired tokens fail safely; reconnect never deletes remote backups.
- Confirm that restore never silently overwrites files and that remote deletion remains a separate, explicit operation.
- Android SAF permission revocation, process death, interrupted writes, duplicate runs, and restore collision behavior require real-device testing on supported Android versions/providers.
- Logs, crash reports, analytics, source maps, and production assets contain no secrets.
- Any unresolved critical/high security issue blocks release.

## Current status

Implemented on the feature branch:
- BYOK owner key generation/import validation and encrypted recovery-key download.
- Encrypted per-file and full-vault backup/restore for the supported manual workflows.
- Local browser folder encrypted backup/restore where the browser supports the required API.
- Provider API adapters and OAuth Authorization Code + PKCE code paths for Google Drive, OneDrive and Dropbox.
- Google server-side token exchange endpoint; Google confidential secret remains server-side.
- Standalone Android SAF encrypt/restore companion using the shared envelope format.

Not yet verified or implemented:
- Provider app registration values and live OAuth/upload/download tests with the owner's accounts. No client IDs are needed for local/offline features, but real provider connections cannot be tested without provider app registrations.
- Automatic external cloud folder sync, token refresh/background cloud sync, PWA/native Android bridge, and Android WorkManager jobs.
- Real-device SAF testing and independent security review of the finished APK.
- Production deployment and release sign-off.

This is a manual encrypted backup feature, not automatic external cloud sync or a production-certified zero-leak system. Do not claim that all metadata is hidden: providers can see account identity, access times, IP address, app identity, and ciphertext sizes. The feature branch is not production-ready solely because CI passes; release gates above still apply.
