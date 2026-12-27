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

The passphrase is supplied at call time and is never persisted by this module. The caller must obtain it from the unlocked local vault; never put it in URLs, logs, analytics, provider metadata, or source code.

### Provider adapters

`src/lib/storage/encryptedStorageProviders.ts` contains upload/list/download/explicit-delete adapters for Google Drive, OneDrive, and Dropbox. They accept only validated encrypted envelopes and opaque object names. They receive an access-token callback; the OAuth/UI layer must keep tokens in memory and supply a fresh token. Never store tokens in localStorage, IndexedDB, React state, URLs, or logs.

App-folder boundaries:
- Google Drive: a user-visible `HabitFlow Backups` folder created and accessed using the non-sensitive `drive.file` scope. The adapter tags its folder with app-private metadata and only lists its opaque backup objects.
- OneDrive: `special/approot` using delegated `Files.ReadWrite.AppFolder`, currently limited to personal Microsoft accounts. OneDrive for Business/work-school accounts need a separate least-privilege permission review.
- Dropbox: app-folder root (configure the Dropbox app as App Folder).

Uploads use create/add semantics and opaque object names. The adapter does not implement OAuth, token refresh, background sync, disconnect cleanup, or automatic deletion. The explicit `delete` method is only for a separately confirmed user deletion action. Provider APIs and OAuth scopes must be validated against current provider documentation and test accounts before enabling in the UI.

## Android companion status

An initial native Android app now exists under `android/`. It uses Android's Storage Access Framework (SAF) to request access only to a user-selected folder, stores the persistable folder URI permission, encrypts top-level files into opaque `.hfe` copies, and restores encrypted copies without overwriting existing files. Original files are never deleted. It does not request broad storage or internet permission, disables Android app backup, and blocks screenshots while open.

The Android implementation uses the same PBKDF2/AES-GCM envelope and owner scope as the web module. The passphrase is entered for each operation and is not persisted. It currently does not use Android Keystore because it does not cache encryption keys or provider tokens. A future OAuth/token cache must use Keystore-backed encryption.

The companion is not yet bridged to the PWA, does not provide cloud OAuth, and does not run background WorkManager sync. It is a standalone local-folder encrypt/restore tool at this stage.

## Release gates

- Wrong passphrase, altered ciphertext, wrong owner scope, malformed envelope and unsupported versions fail closed.
- Inspect actual network requests: no plaintext bytes, filenames, MIME types, passphrases, or vault data.
- OAuth scopes and token storage are reviewed for each provider.
- Revoked/expired tokens fail safely; reconnect never deletes remote backups.
- Restore is versioned and requires explicit user confirmation; no automatic destructive overwrite.
- Android SAF permission revocation, process death, offline retry, duplicate delivery, and interrupted writes are tested.
- Logs, crash reports, analytics, source maps, and production assets contain no secrets.
- Any unresolved critical/high security issue blocks release.

## Current status

This branch contains the encryption primitive, provider API adapters, an initial Android SAF companion, and unit tests. It does not yet include OAuth authorization UI/token refresh, HabitFlow settings UI and user-facing connect/backup/restore workflow, PWA/native bridge, cloud/background sync orchestration, or provider sandbox end-to-end tests. Do not describe this as a production-ready connected automatic backup solution until those pieces and checks are complete.
