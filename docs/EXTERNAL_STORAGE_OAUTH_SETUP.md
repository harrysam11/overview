# External cloud storage connection setup

The external storage panel on `/data` performs manual encrypted file backup/restore and manual full-vault snapshot backup/restore. Full-vault restore validates and merges records; it does not automatically sync the complete LifeOS vault. File bytes, filename, MIME type and size metadata are encrypted locally before upload. Provider APIs receive ciphertext under a random opaque filename.

## Environment configuration

Set these Vercel environment variables:

| Variable | Location | Purpose |
|---|---|---|
| `VITE_GOOGLE_DRIVE_CLIENT_ID` | Browser build | Public Google OAuth client ID |
| `GOOGLE_DRIVE_CLIENT_ID` | Server only | Same Google OAuth client ID for token exchange |
| `GOOGLE_DRIVE_CLIENT_SECRET` | Server only | Google confidential client secret; never prefix with `VITE_` |
| `VITE_ONEDRIVE_CLIENT_ID` | Browser build (optional fallback) | Public Microsoft application (client) ID |
| `VITE_DROPBOX_APP_KEY` | Browser build (optional fallback) | Public Dropbox app key |

Only public identifiers are exposed in the browser bundle. The Google client secret is read only by the Vercel serverless token-exchange endpoint at `/api/oauth/google/token`. It is never returned to the browser. Do not add secrets, service-account keys, refresh tokens, or passwords to `VITE_` variables, source files, or this repository.

After adding or changing variables, rebuild/redeploy. For local development, put values in your ignored `.env.local`; never commit it. The server-only Google secret must be available to the local Vercel dev runtime too.

## Exact callback URL

Production callback:
`https://overview-silk.vercel.app/data`

Local Vite callback:
`http://127.0.0.1:8080/data`

The callback must match exactly, including scheme, host, port and path. Preview deployments are not allowed by the current server endpoint origin allowlist; add preview origins deliberately only if you need them.

## Google Drive

1. In Google Cloud Console, create/select a project and enable Google Drive API.
2. Configure the OAuth consent screen and add the account used for testing.
3. Create an OAuth client of type **Web application**.
4. Add `https://overview-silk.vercel.app` to Authorized JavaScript origins.
5. Add `https://overview-silk.vercel.app/data` to Authorized redirect URIs. Add the localhost callback only for local testing.
6. Set the OAuth client ID in both `VITE_GOOGLE_DRIVE_CLIENT_ID` and server-only `GOOGLE_DRIVE_CLIENT_ID`; set its client secret only in server-only `GOOGLE_DRIVE_CLIENT_SECRET`.
7. HabitFlow requests only `https://www.googleapis.com/auth/drive.file` and creates a user-visible `HabitFlow Backups` folder. It does not request full Drive access.

Google's web authorization-code flow needs a confidential token exchange. The code and PKCE verifier are sent to the same-origin Vercel function, which adds the server-only client secret and returns only a short-lived access token. No refresh token is stored or returned.

## Microsoft OneDrive

1. Register an app in Microsoft Entra ID.
2. Select accounts in any organizational directory **and personal Microsoft accounts**, or personal-only if preferred.
3. Add a **Single-page application (SPA)** redirect URI: `https://overview-silk.vercel.app/data`.
4. Add `http://127.0.0.1:8080/data` separately for development.
5. Configure delegated `Files.ReadWrite.AppFolder`. Do not add broad `Files.ReadWrite` or `Files.ReadWrite.All`.
6. Put the Application (client) ID in `VITE_ONEDRIVE_CLIENT_ID`.

This implementation uses the Microsoft `consumers` authority and therefore currently supports personal Microsoft accounts only. Work/school OneDrive support needs an explicitly reviewed tenant authority and account policy change. Microsoft SPA redirect URIs must be registered with the SPA platform type to support browser token exchange.

## Dropbox

1. Create a Dropbox API app with **App Folder** access, not Full Dropbox.
2. Enable only `files.content.read` and `files.content.write` scopes.
3. Add `https://overview-silk.vercel.app/data` as the OAuth redirect URI.
4. Add the localhost callback only for development.
5. Put the App key in `VITE_DROPBOX_APP_KEY`.

Dropbox uses the public-client Authorization Code + PKCE flow and does not require a client secret in the browser.

## OAuth and token handling

- Authorization Code + PKCE (S256), random state, and a 10-minute pending-state expiry.
- PKCE verifier/state are held in sessionStorage only during the redirect round-trip and cleared before token exchange.
- Access tokens are memory-only; no localStorage, IndexedDB, database, URL, logs, or analytics persistence.
- No refresh token is stored. On expiry or page reload, reconnect interactively.
- Disconnect clears only the in-memory token and never deletes provider backups.
- The Google secret remains in Vercel server environment and is never included in the response to the browser.

## Current limitations and required verification

- Upload/restore is manual and per-file, limited to 25 MiB; this format buffers the file in memory. Do not increase the limit without a reviewed streaming/chunked format.
- This is not full LifeOS snapshot backup or automatic sync.
- Provider OAuth app registration, consent-screen publishing/testing state, exact redirect URI, account-specific permission availability and provider sandbox testing must be verified before relying on backups.
- Validate with test accounts: connect, upload, list, download, wrong-passphrase rejection, expired/revoked access, and disconnect-with-remote-data-preserved.
- Providers can observe account identity, app identity, IP address, access times, and ciphertext sizes. The app cannot promise that no metadata leaks.
