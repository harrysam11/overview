# HabitFlow Secure Storage companion (Android)

This native companion is an offline-first SAF folder tool. It is a separate Android application module and does not yet communicate with the HabitFlow PWA or cloud providers.

## Current functionality

- User explicitly selects a folder using Android's Storage Access Framework.
- Persist only the URI permission granted by Android for that folder.
- Encrypt top-level files into opaque `.hfe` files using the same envelope format as the web encryption module.
- Original filenames and MIME types remain encrypted.
- Restore `.hfe` files without overwriting existing files (a numbered restored filename is used on collision).
- No original file is deleted.
- Passphrase is held in memory only and is cleared from the temporary character array after each operation.
- Screenshot capture is blocked; Android app backup is disabled.
- No broad storage permission and no network permission.

## Compatibility contract

The Kotlin implementation uses the same values as the web module:
- PBKDF2-HMAC-SHA-256, 310,000 iterations, 256-bit key.
- AES-256-GCM, random 16-byte salt, random 12-byte IV, 128-bit tag.
- AAD: `habitflow-lifeos:habitflow-encrypted-file:v1:habitflow-personal-vault`.
- Plaintext: 4-byte big-endian metadata JSON length, metadata JSON (`name`, `type`, `size`), then file bytes.
- Standard Base64 fields in the JSON envelope.

The PWA must use `ownerScope = "habitflow-personal-vault"` when encrypting files intended for this companion.

## Build

Requires JDK 17, Android SDK Platform 35, and Gradle 8.9:
```sh
gradle -p android assembleDebug
```

This app currently performs user-initiated local folder encryption/restore only. It does not yet provide OAuth, cloud upload, background sync, WorkManager jobs, or a web/native bridge. Those must be implemented and tested before describing this as a connected automatic backup solution.
