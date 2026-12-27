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

The passphrase is supplied at call time and is never persisted by this module. The current UI keeps it in component memory only and clears the input only when the user leaves or changes it. Never put it in URLs, logs, analytics, provider metadata, or source code.

### Provider adapters and UI

`src/lib/storage/encryptedStorageProviders.ts` contains upload/list/download/explicit-delete adapters for Google Drive, OneDrive, and Dropbox. They accept only validated encrypted envelopes and opaque object names. The OAuth layer supplies access tokens held in module memory; no token is written to localStorage, IndexedDB, the database, URLs, logs, or analytics.

The Local Data page includes manual per-file upload/restore and full-vault snapshot backup/restore. File restore decrypts and downloads to the device. Full-vault restore validates the backup and merges records into the current vault; it does not call the destructive replace path. A full-vault backup is uploaded as a new opaque encrypted object and does not overwrite earlier backups. No provider delete action is exposed in the UI. Full-vault import is limited to 15 MiB by the backup validator; individual external files are limited to 25 MiB.

App-folder boundaries:
- Google Drive: a user-visible `HabitFlow Backups` folder created and accessed using the narrow `drive.file` scope.
- OneDrive: `special/approot` using delegated `Files.ReadWrite.AppFolder`, currently limited to personal Microsoft accounts. OneDrive for Business/work-school accounts need a separate least-privilege permission review.
- Dropbox: app-folder root (configure the Dropbox app as App Folder).

The provider adapters themselves do not implement OAuth, token refresh, background sync, disconnect cleanup, or automatic deletion. The separate OAuth module implements Authorization Code + PKCE. Google token exchange runs through a same-origin Vercel function because its confidential client secret must remain server-side. Microsoft and Dropbox use public-client PKCE exchanges. Access tokens are memory-only; there is no refresh-token persistence, so users reconnect after expiry or page reload. See `docs/EXTERNAL_STORAGE_OAUTH_SETUP.md` for provider registration.

## Android companion status

A native Android app exists under `android/`. It uses Android's Storage Access Framework (SAF) to request access only to a user-selected folder, stores the persistable folder URI permission, encrypts top-level files into opaque `.hfe` copies, and restores encrypted copies without overwriting existing files. Original files are never deleted. It does not request broad storage or internet permission, disables Android app backup, and blocks screenshots while open.

The Android implementation uses the same PBKDF2/AES-GCM envelope and owner scope as the web module. The passphrase is entered for each operation and is not persisted. It currently does not use Android Keystore because it does not cache encryption keys or provider tokens. A future OAuth/token cache must use Keystore-backed encryption.

The companion is not yet bridged to the PWA, does not provide cloud OAuth, and does not run background WorkManager sync. It remains a standalone local-folder encrypt/restore tool.

## Release gates

- Wrong passphrase, altered ciphertext, wrong owner scope, malformed envelope and unsupported versions fail closed.
- Inspect actual network requests: no plaintext bytes, filenames, MIME types, passphrases, or vault data.
- Verify each OAuth app registration, exact redirect URI, requested scopes, and app-folder permissions with provider test accounts.
- Revoked/expired tokens fail safely; reconnect never deletes remote backups.
- Confirm that restore never silently overwrites files and that remote deletion remains a separate, explicit operation.
- Android SAF permission revocation, process death, interrupted writes, duplicate runs, and restore collision behavior are tested on supported Android versions/providers.
- Logs, crash reports, analytics, source maps, and production assets contain no secrets.
- Any unresolved critical/high security issue blocks release.

## Current status

Implemented on the feature branch:
- Encrypted per-file envelope and provider API adapters for Google Drive, OneDrive and Dropbox.
- OAuth Authorization Code + PKCE, state validation, a memory-only access-token cache, and a Google server-side token exchange endpoint.
- Manual cloud connect, encrypted upload, list and download/restore UI on the Local Data page.
- Standalone Android SAF encrypt/restore companion.

Still outstanding:
- Provider app registration values and live OAuth/upload/download tests with the owner's accounts.
- PWA/native Android bridge, background WorkManager sync, and full-vault snapshot backup to external drives.
- Real-device SAF testing and security review of the finished APK.
- Production deployment and release sign-off.

This is a manual encrypted file backup feature, not an automatic cloud sync or production-certified zero-leak system. Do not claim that all metadata is hidden: providers can see account identity, access times, IP address, app identity, and ciphertext sizes.
