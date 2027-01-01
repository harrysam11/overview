# HabitFlow on Android Termux

## What this setup does

The Termux launcher starts two loopback-only processes:
- The Vite web app on `127.0.0.1:5173`.
- A small Python standard-library API on `127.0.0.1:8765` that stores the app's **already AES-GCM-encrypted vault record** in SQLite.

The browser continues to derive the encryption key from your vault passphrase and encrypt/decrypt the full HabitFlow data in the browser. The Python service receives and stores only the encrypted record; it never receives the passphrase or plaintext habit/journal data. SQLite uses WAL and FULL synchronous writes, and the database stays in Termux private app storage.

The existing browser IndexedDB data is not deleted during migration. On first unlock with SQLite mode enabled, HabitFlow copies an existing encrypted vault record into SQLite if one is present for this exact browser origin. If the SQLite vault already exists, it is authoritative. Keep an exported encrypted HabitFlow backup before changing environments or browser origins.

## First-time setup

Install the packages:

```sh
pkg update && pkg upgrade
pkg install git nodejs-lts python
```

Clone the repository using the complete HTTPS URL:

```sh
cd ~
git clone https://github.com/harrysam11/overview.git
cd ~/overview
git fetch origin
git checkout feat/habitflow-termux-local-storage
git pull --ff-only origin feat/habitflow-termux-local-storage
bash scripts/termux-start.sh
```

Open this address in Android Chrome:

```
http://127.0.0.1:5173
```

Keep Termux open while using HabitFlow. Stop the processes with Ctrl+C. The server is bound to loopback only and is not exposed to Wi-Fi or the public internet. Android battery management may still stop background processes.

## Existing repository recovery

If `~/overview` already exists:

```sh
cd ~/overview
git remote -v
git fetch origin
git checkout feat/habitflow-termux-local-storage
git pull --ff-only origin feat/habitflow-termux-local-storage
bash scripts/termux-start.sh
```

If the folder does not exist, use the first-time setup block instead. If Git reports an authentication or repository-access error, verify the account's access to the repository; do not create another repository with a guessed name.

## Verify SQLite service

In a second Termux session:

```sh
python3 -c 'import urllib.request; print(urllib.request.urlopen("http://127.0.0.1:8765/health").read().decode())'
```

Run the API smoke tests (they use a temporary database and do not touch your real HabitFlow data):

```sh
cd ~/overview
python scripts/test-termux-sqlite.py
```

The database is stored at:

```
$HOME/.local/share/habitflow/habitflow.sqlite3
```

You can override it with `HABITFLOW_DB` before starting the launcher. Do not put the live SQLite database on shared storage, Google Drive, or a document-provider folder; SQLite locking/WAL needs a normal local filesystem.

## Encrypted private GitHub backups

Install the backup tools:

```sh
pkg install sqlite age git coreutils
```

Create a separate **private** GitHub repository for backups and configure Git authentication for it. Then set these values in Termux (replace placeholders locally; never commit them):

```sh
export HABITFLOW_DB="$HOME/.local/share/habitflow/habitflow.sqlite3"
export HABITFLOW_BACKUP_REPO="git@github.com:YOUR_ACCOUNT/YOUR_PRIVATE_BACKUP_REPO.git"
export AGE_RECIPIENT="age1...YOUR_PUBLIC_RECIPIENT..."
export HABITFLOW_BACKUP_KEEP=30
```

Run the encrypted backup:

```sh
cd ~/overview
bash scripts/termux-backup-sqlite.sh
```

The backup script first verifies that the encrypted vault exists, takes a SQLite online snapshot, checks integrity, encrypts it to the age public recipient, and pushes only ciphertext files to the private backup repository. Keep the age private key separately and safely backed up; never place it in either Git repository. The script does not delete the live database.

For an additional encrypted copy in an Android shared folder, grant Termux storage access and set an export folder before running the same backup command:

```sh
termux-setup-storage
export HABITFLOW_EXPORT_DIR="$HOME/storage/shared/HabitFlow/backups"
bash scripts/termux-backup-sqlite.sh
```

The shared-folder copy is also age-encrypted; it never contains the plaintext SQLite database.

## Shared Android folders

Run `termux-setup-storage` if you want Termux access to Android shared storage. This provides shared-storage paths, not a native folder picker inside HabitFlow. Use shared storage for exported encrypted backups only. The separate Android Secure Storage companion's SAF folder picker is not integrated into this Termux web app.

## Current limitations

- This is a local Termux deployment, not a public internet deployment.
- Keep Termux running; reliable unattended background operation still needs Termux:Boot and Android battery configuration.
- The SQLite service is a single-user local service and only accepts browser requests from the expected local HabitFlow origins.
- Browser IndexedDB metadata such as the passphrase hint and backup timestamp remains browser-local. The encrypted vault itself is stored in SQLite.
- Existing data from a different browser origin (for example a previous port) must be exported from that origin and imported into the HabitFlow instance here. Do not clear old browser storage until the migration is verified.
