# External cloud storage connection setup

## What works without provider credentials

Provider registration is optional. HabitFlow's local-first vault, offline app shell, local encrypted backup/restore, selected-folder browser backup (where supported), and standalone Android SAF companion do not require Google, Microsoft or Dropbox client IDs.

Cloud connections remain disabled until the corresponding provider app is registered. The app must show an unconfigured state and must not pretend a provider is connected. You can finish using HabitFlow locally and configure cloud providers later.

The /data External Cloud Storage panel supports manual encrypted per-file upload/restore and manual full-vault snapshot backup/restore. File bytes and metadata are encrypted on-device before upload. Full-vault restore validates and merges records into the current vault; it does not destructively replace local data. Provider object names are random opaque identifiers.

## App identifiers and secrets

| Provider value | Where it belongs | Required now? |
|---|---|---|
| Google browser client ID | VITE_GOOGLE_DRIVE_CLIENT_ID build environment | Only if enabling Google Drive |
| Google server client ID | GOOGLE_DRIVE_CLIENT_ID server environment | Only if enabling Google Drive |
| Google confidential client secret | GOOGLE_DRIVE_CLIENT_SECRET server environment only | Only if enabling Google Drive |
| OneDrive public application ID | Enter in app's External Cloud Storage panel, or optional VITE_ONEDRIVE_CLIENT_ID fallback | Only if enabling OneDrive |
| Dropbox public app key | Enter in app's External Cloud Storage panel, or optional VITE_DROPBOX_APP_KEY fallback | Only if enabling Dropbox |

OneDrive and Dropbox public identifiers entered in the UI are saved in this browser's localStorage. They are public app identifiers, not secrets. Google is deliberately different: the client ID and confidential secret must match in the browser build and server environment. Never put the Google secret in browser settings, a VITE_ variable, source files, logs, chat, or this repository.

After changing build-time environment variables, rebuild/redeploy. For local development, use an ignored .env.local; never commit it. The Google server secret must be available to the local Vercel dev runtime as well.

## Exact callback URLs

Production callback: https://overview-silk.vercel.app/data

Local Vite callback: http://127.0.0.1:8080/data

Each provider's registered redirect URI must match exactly, including scheme, host, port and path. Preview deployments are not allowed by the current Google server endpoint origin allowlist; add preview origins deliberately only after reviewing them.

## Google Drive (optional)

1. In Google Cloud Console, create/select a project and enable Google Drive API.
2. Configure the OAuth consent screen and add the account used for testing.
3. Create an OAuth client of type Web application.
4. Add https://overview-silk.vercel.app to Authorized JavaScript origins.
5. Add https://overview-silk.vercel.app/data to Authorized redirect URIs. Add the localhost callback only for local testing.
6. Set the same OAuth client ID in VITE_GOOGLE_DRIVE_CLIENT_ID and server-only GOOGLE_DRIVE_CLIENT_ID; set the confidential secret only in server-only GOOGLE_DRIVE_CLIENT_SECRET.
7. HabitFlow requests only https://www.googleapis.com/auth/drive.file and creates a user-visible HabitFlow Backups folder. It does not request full Drive access.

Google's web authorization-code flow needs a confidential token exchange. The code and PKCE verifier are sent to the same-origin Vercel function, which adds the server-only client secret and returns only a short-lived access token. No refresh token is stored or returned.

## Microsoft OneDrive (optional)

1. Register an app in Microsoft Entra ID.
2. Select personal Microsoft accounts (or a supported account type that includes them).
3. Add a Single-page application (SPA) redirect URI: https://overview-silk.vercel.app/data.
4. Add http://127.0.0.1:8080/data separately for development.
5. Configure delegated Files.ReadWrite.AppFolder. Do not add broad Files.ReadWrite or Files.ReadWrite.All.
6. Enter the public Application (client) ID in the app's External Cloud Storage panel, or set the optional build fallback VITE_ONEDRIVE_CLIENT_ID.

The current implementation uses Microsoft's consumers authority and therefore supports personal Microsoft accounts only. Work/school OneDrive support needs a separately reviewed tenant authority and account policy change.

## Dropbox (optional)

1. Create a Dropbox API app with App Folder access, not Full Dropbox.
2. Enable only files.content.read and files.content.write scopes.
3. Add https://overview-silk.vercel.app/data as the OAuth redirect URI.
4. Add the localhost callback only for development.
5. Enter the public App key in the app's External Cloud Storage panel, or set the optional build fallback VITE_DROPBOX_APP_KEY.

Dropbox uses the public-client Authorization Code + PKCE flow and does not require a client secret in the browser.

## OAuth and token handling

- Authorization Code + PKCE (S256), random state, and a 10-minute pending-state expiry.
- PKCE verifier/state are held in sessionStorage only during the redirect round-trip and cleared before token exchange.
- Access tokens are memory-only; no localStorage, IndexedDB, database, URL, logs, or analytics persistence.
- No refresh token is stored. On expiry or page reload, reconnect interactively.
- Disconnect clears only the in-memory token and never deletes provider backups.
- The Google secret remains in Vercel server environment and is never included in the response to the browser.

## Limitations and verification required before relying on cloud backup

- External provider operations are manual; no automatic external cloud folder sync or background provider upload is implemented.
- Per-file encrypted external backups are limited to 25 MiB and buffered in memory. Full-vault snapshot import is limited to 15 MiB.
- Browser-selected folder backup uses the File System Access API and requires a supported browser; folder permission is session-scoped and must be reselected after reload.
- Android SAF companion is a separate offline app; it has no PWA bridge, OAuth, cloud upload, or WorkManager background sync.
- Provider app registration, consent-screen state, exact redirect URI, account-specific permission availability and live upload/restore must be tested with owner-controlled provider accounts before enabling cloud use.
- Validate connect, upload, list, download, wrong-key rejection, expired/revoked access, and disconnect while confirming remote data remains untouched.
- Providers can observe account identity, app identity, IP address, access times and ciphertext sizes. Do not promise zero metadata leakage.
