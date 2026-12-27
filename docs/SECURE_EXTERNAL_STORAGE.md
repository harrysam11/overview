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
- 25 MiB hard limit. This implementation buffers one file in memory; do not raise the limit or use it for large files without a separately reviewed streaming/chunked format.

The passphrase is supplied at call time and is never persisted by this module. The caller must obtain it from the unlocked local vault; never put it in URLs, logs, analytics, provider metadata, or source code.

### Provider adapters

`src/lib/storage/encryptedStorageProviders.ts` contains upload/list/download/explicit-delete adapters for Google Drive, OneDrive, and Dropbox. They accept only serialized encrypted envelopes and opaque object names. They receive an access-token callback; the OAuth/UI layer must keep tokens in memory and supply a fresh token. Never store tokens in localStorage, IndexedDB, React state, URLs, or logs.

App-folder boundaries:
- Google Drive: `appDataFolder` (scope `https://www.googleapis.com/auth/drive.appdata`).
- OneDrive: `special/approot` (delegated scope `Files.ReadWrite.AppFolder`).
- Dropbox: app-folder root (configure the Dropbox app as App Folder).

Uploads use create/add semantics and opaque object names. The adapter does not implement OAuth, token refresh, background sync, disconnect cleanup, or automatic deletion. The explicit `delete` method is only for a separately confirmed user deletion action. Provider APIs and OAuth scopes must be validated against current provider documentation and test accounts before enabling in the UI.

## Android companion requirements

The web app cannot retain unrestricted Android folder access. The native companion must use Android Storage Access Framework (SAF) document/folder pickers and persist only user-granted URI permissions. Encrypt before writing to the selected document tree. Use Android Keystore to wrap a locally generated key; do not export the key or request broad storage permissions. Background retries must use WorkManager with network constraints and must not silently overwrite or delete user files.

The companion bridge must accept messages only from the exact HabitFlow production origin, validate a narrow versioned message schema, and expose no general filesystem or arbitrary URL method to web content. Prefer a signed/deep-link handoff over a broad JavaScript interface.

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

This branch provides the reusable encryption primitive, provider API adapters, and tests. It does not yet include the OAuth authorization UI/token refresh, integration settings UI, Android companion APK, persistent folder sync, or background sync orchestration. Do not describe the integration as production-ready until those pieces and end-to-end tests are complete.
