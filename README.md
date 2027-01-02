# HabitFlow LifeOS 🌿

> **A private, local-first, self-hostable personal operating system & habit tracker.**  
> Keep all your habits, notes, finances, tasks, files, and personal growth on your own device with zero cloud dependencies and client-side AES-GCM encryption.

---

## ✨ Features

- 📅 **Habit Tracking & Consistency Heatmaps**
  - Positive ("Do") and negative ("Don't") habits with streak calculations.
  - GitHub-style 365-day consistency contribution graph & day-of-week breakdown.
  - Gamified XP, levels, and milestone badges.

- 📝 **Markdown Notes Workspace (Obsidian / Notion-like)**
  - Live preview markdown editor with frontmatter metadata.
  - Organization tags, pinning, and full-text search.
  - Import & export notes seamlessly as `.md` or standalone HTML.

- 💰 **Personal Finance & Investment Trackers**
  - Income and expense transaction ledger with category breakdowns.
  - Monthly budget tracking with progress indicators.
  - Asset portfolio allocation tracker and CSV import/export.

- 📁 **Inside-Webapp Virtual Filesystem**
  - Encrypted file attachments and documents stored securely inside IndexedDB.
  - Filter by file category (Documents, Images, Archives, Data).
  - Client-side download and preview.

- 🎯 **LifeOS Productivity Suite**
  - Daily planner & Eisenhower matrix task management.
  - Multi-tier goals & milestones.
  - Private journal, reflective diary, idea cards, and scratchpad.

- 🧠 **Dual-Engine Private AI Coach**
  - **Built-in Offline Engine:** Works instantly out-of-the-box with zero external software.
  - **Optional Ollama Integration:** Connect to your local [Ollama](https://ollama.com/) instance (`http://127.0.0.1:11434`) for private LLM reflections.

- 🔒 **Security & Privacy Hardening**
  - Passphrase-derived **AES-GCM 256-bit** encrypted vault for all local data.
  - Non-extractable encryption keys kept only in memory.
  - Exponential brute-force backoff protection against rapid unlock attempts.
  - Configurable idle auto-lock timers (5 to 60 minutes).
  - Emergency Vault Recovery Kit (`.html`) generator.
  - Zero external network requests (no third-party analytics, fonts, or telemetry).

- 📱 **Mobile & PWA Ready**
  - Standalone Progressive Web App (PWA) with offline asset caching.
  - Installable directly on iOS Safari and Android Chrome.

- 🔄 **Cross-Device Sync Merge**
  - Conflict-free JSON sync merge across 25 local entities.
  - Sync between your desktop and mobile phone securely without an intermediary server.

---

## 🚀 Quick Start

### Option 1: Docker (Recommended for Self-Hosting)

The fastest way to deploy HabitFlow LifeOS locally or on your home server:

```bash
# Clone the repository
git clone https://github.com/harrysam11/overview.git
cd overview

# Create your private server login and configure the HTTPS hostname/IP
chmod +x scripts/setup-self-hosted-auth.sh scripts/start-self-hosted.sh
./scripts/setup-self-hosted-auth.sh

# Build and start the private HTTPS instance
./scripts/start-self-hosted.sh
```

Open the HTTPS URL printed by the script (for example, `https://192.168.0.105:8443`). Trust the generated private CA certificate on your own devices first. The server login protects the website; the separate vault passphrase decrypts your browser's personal data. See [SELF_HOSTING.md](SELF_HOSTING.md) for Android certificate installation and remote-access safety.

---

### Option 2: Local Development (Node.js)

**Prerequisites:** Node.js 18+ and npm.

```bash
# 1. Clone repository
git clone https://github.com/harrysam11/overview.git
cd overview

# 2. Install dependencies
npm install

# 3. Start local development server
npm run dev
```

Visit **`http://127.0.0.1:8080`** to access the application.

To create an optimized production build:
```bash
npm run build
npm run preview
```

---

## 📱 Mobile Installation (PWA)

HabitFlow LifeOS is designed to look and feel like a native mobile app:

1. Open your self-hosted URL (e.g., `http://192.168.1.50:8080` or Tailscale IP) on your phone.
2. **iOS (Safari):** Tap the **Share** button $\rightarrow$ Select **"Add to Home Screen"**.
3. **Android (Chrome):** Tap the **Menu (⋮)** $\rightarrow$ Select **"Install App"** or **"Add to Home screen"**.
4. Launch HabitFlow directly from your home screen. It will open in full-screen standalone mode and function 100% offline.

For detailed self-hosting, reverse proxy (Nginx, Caddy), and LAN/Tailscale instructions, see [SELF_HOSTING.md](SELF_HOSTING.md).

---

## 🧪 Testing & Verification

HabitFlow includes comprehensive Vitest unit tests covering local store operations, crypto encryption/decryption, sync merge conflict resolution, and offline tools:

```bash
# Run test suite
npm test
```

---

## 📜 Architecture & Technology Stack

- **Frontend:** React 18, TypeScript, Vite 5, Tailwind CSS, Radix UI / shadcn
- **Storage:** Client-side IndexedDB (`idb`) with WebCrypto API (AES-GCM / PBKDF2)
- **Editor:** TipTap rich-text & Markdown workspace
- **Charts:** Recharts (Habit heatmaps, financial breakdowns, streak analytics)
- **Deployment:** Nginx Alpine Docker container & Vite PWA Service Worker

---

## 🛡️ License

This project is open source and available under the [MIT License](LICENSE).

---

## 💾 Termux SQLite Persistence & Backups

The Termux launcher stores the encrypted vault database outside the Git checkout:

- Database: `~/.local/share/habitflow/habitflow.sqlite3`
- Backups: `~/.local/share/habitflow/backups/`
- Stable recovery copy: `backups/latest.sqlite3`
- Timestamped snapshots: `backups/habitflow-YYYYMMDDTHHMMSSZ.sqlite3`

The SQLite service uses WAL journaling and `synchronous=FULL`. It refreshes the verified `latest.sqlite3` recovery copy after every committed vault write, and creates timestamped SQLite-consistent snapshots at service startup and every six hours while the service is running. Each snapshot is checked with `PRAGMA integrity_check` before being published; snapshots are retained for up to 30 days (with a 120-snapshot cap). The backup folder is outside the repository, so `git pull`, source-code updates, and rebuilding the web app do not overwrite the database or its backups.

**Important:** These are on-device backups. They protect against app/code changes and many database-level failures, but not loss, theft, damage, or factory reset of the phone. For disaster recovery, periodically copy the entire `~/.local/share/habitflow/backups/` folder to a separate device or private cloud location. Do not put the live SQLite database in Git; only copy verified backups, and keep the vault passphrase safe because backups contain encrypted data that cannot be recovered without it.

To inspect backup files in Termux:

```bash
ls -lh ~/.local/share/habitflow/backups/
```

To restore, stop HabitFlow first, preserve the current database as a separate copy, then copy a verified snapshot to `~/.local/share/habitflow/habitflow.sqlite3`. Never restore over a running SQLite service.


### Private GitHub disaster-recovery sync (Termux)

The optional uploader in `scripts/termux-backup-github.sh` encrypts verified local SQLite backups with `age`, writes a SHA-256 sidecar for every encrypted file, and pushes them to the separate private repository `harrysam11/habitflow-db-backups` on the `encrypted-backups` branch. The Termux launcher attempts a sync after startup and every six hours while it remains running. The source repository and live database are not uploaded.

Install the Termux tools once:

```bash
pkg install age git gh coreutils
gh auth login -h github.com -p https -w
```

The uploader derives the public age recipient from the existing private identity file at `~/.config/age/keys.txt`. Keep that identity file private and maintain a separate safe copy. If your existing identity is stored elsewhere, set `HABITFLOW_AGE_IDENTITY` to its actual path in your Termux shell environment before starting HabitFlow. Do not put the private identity or GitHub token in the repository.

The uploader publishes the latest verified backup plus the 30 newest timestamped local snapshots. It uses a dedicated orphan branch whose contents are refreshed on each upload, avoiding an ever-growing commit history of full database copies. It refuses encrypted files larger than 90 MiB. The repository's `main` branch and README remain intact.

To run a sync manually:

```bash
cd ~/overview
bash scripts/termux-backup-github.sh
```

To verify a remote file, download its matching `.sha256` file and run `sha256sum -c filename.age.sha256` in the same directory. Restore requires the matching age private identity and a verified checksum; never replace the live database until the decrypted SQLite file passes `PRAGMA integrity_check`.

**Important:** Automatic remote sync only succeeds when Termux has network access, the age identity exists at the configured path, and `gh auth` is valid. Check the Termux startup output for the uploader's `SUCCESS` line. Local on-device backups continue to work independently if remote sync is unavailable.
