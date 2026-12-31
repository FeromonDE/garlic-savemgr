# Garlic SaveMgr for PS5

PS5 save decrypt/encrypt/browse with embedded web UI.

## Usage

1. Send `garlic-savemgr.elf` to elfldr
2. Open `http://<ps5-ip>:8082` in your browser on your PC
3. Drag and drop files into the browse tab to add/replace files

## Firmware compatibility

v2.0.16 is built from the upstream PS5 Payload SDK revision recorded in
`sdk-revision.txt`, including firmware 14.23, 14.40 and 14.42 support and the
intervening kernel-copy and runtime-library fixes. Previous SDK firmware
support is retained. Physical hardware validation on 14.40 and 14.42 is still
required; a working, firmware-compatible payload environment is necessary.

This release selectively backports local save handling from upstream v2.0.13–v2.0.16
while retaining profile-separated backups, profile-safe imports, dual-format
automatic backup, per-profile retention and the mobile UI. It adds safe
repeat USB file copying, valid JSON file listings, ZIP descriptor consistency,
save search and directory uploads, and confirmation-based correction of
mismatched local PS5 title IDs in a copy of chives.json. Original archives
remain unchanged; online imports still reject mismatched metadata.
Full upstream UI redesign and newer online/cloud integrations are not merged.
Upstream GarlicSaves/Save DB, direct Google Drive integration and the Android
companion are not included in this branch.

The automatic backup format can be encrypted, decrypted, or both. Both
creates independent archives in each profile folder, encrypted first.
Existing configurations retain their previous choice. The interface offers
16 languages; untranslated fork-specific strings fall back to English.

## Console profiles

Choose a console profile in Browse before managing saves. Title export, manual cloud backup, USB dumps, deletion, and import use that profile. Switching profiles finalizes the save mounted in the browser.

New USB dumps are stored under `PS5/SAVEDATA/GARLIC/Profiles/<nickname>~<UserID>/<TitleID>/`. Decrypted dumps use a `Decrypted/` folder between the profile and title folders. The ID identifies the owner even when profiles use the same nickname. Existing USB dumps under `GARLIC/<TitleID>/` appear as shared USB saves and can still be imported into the selected profile.

## Local UI tests

The Playwright suite mocks the native API and checks ZIP encryption, SFO geometry recovery, and import success/error reporting. Run it locally with Node.js 18 or newer:

```sh
npm install
npx playwright install chromium
npm run test:ui
```

Native PFS creation and save installation still require validation on a PS5.

## Cloud Backups

Open the Settings tab in the web UI to edit `/data/garlic/cloud.json`.
You can also create the file manually:

```json
{
  "enabled": true,
  "provider": "ftp",
  "watch_titles": ["PPSA01234", "CUSA12345"],
  "ftp": {
    "host": "ftp.example.com",
    "port": 21,
    "user": "username",
    "pass": "password",
    "remote_path": "/ps5-saves/",
    "use_tls": false
  },
  "auto_backup": {
    "enabled": true,
    "poll_seconds": 5,
    "settle_seconds": 15,
    "queue_for_browser_drive": true
  },
  "backup_targets": {
    "keep_last": 0,
    "local": {
      "enabled": false,
      "path": "/data/garlic/backups"
    },
    "usb": {
      "enabled": true,
      "path": "/mnt/usb0/garlic-backups"
    },
    "ftp": {
      "enabled": true
    },
    "google_drive": {
      "enabled": false
    }
  },
  "google_drive": {
    "mode": "browser",
    "folder_id": "drive_folder_id_shared_with_service_account",
    "service_account": {
      "type": "service_account",
      "project_id": "...",
      "private_key_id": "...",
      "private_key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n",
      "client_email": "...",
      "client_id": "...",
      "auth_uri": "https://accounts.google.com/o/oauth2/auth",
      "token_uri": "https://oauth2.googleapis.com/token",
      "auth_provider_x509_cert_url": "...",
      "client_x509_cert_url": "...",
      "universe_domain": "googleapis.com"
    }
  }
}
```

The Browse tab exposes Cloud Backup actions for a selected save and for all saves under a title. Backups are encrypted/restorable ZIP archives. PS5 archives contain the raw save image; PS4 archives include the `sdimg_...` image and its `.bin` key companion when present.

Supported destinations:

- `local`: writes encrypted/restorable ZIP archives on the PS5, defaulting to `/data/garlic/backups`.
- `usb`: writes encrypted/restorable ZIP archives to a connected USB drive, defaulting to `/mnt/usb0/garlic-backups`.
- `ftp`: uploads from the PS5 to a passive plain FTP server.
- `google_drive` with `"mode": "browser"`: the browser fetches the backup ZIP from the PS5 and uploads it to Google Drive. Use service-account auth for Shared Drives, or Browser OAuth Token auth for normal personal My Drive folders.
- `google_drive` with `"mode": "direct"`: uploads directly from the PS5 using BearSSL HTTPS and OAuth2, with a separate title/profile folder. Service accounts remain supported in browser mode only.
- `garlicsaves`: optional private cloud backups using a separate per-profile device authorization. The readable archive name carries the profile UID suffix to distinguish profiles sharing a GarlicSaves account. Restore from Import → GarlicSaves Cloud shows backups produced by this fork for the selected profile. Legacy cloud archives without the marker are not listed (download those from the GarlicSaves site and import manually).
- Online → GarlicSaves Save DB: independently authorize the selected profile, search PS4/PS5 community saves and select slots to import. Apollo remains available.

The legacy top-level `provider` field still works, but `backup_targets` can enable multiple destinations at once. Manual title backups package one encrypted/restorable ZIP for the selected profile. Automatic title backups package one ZIP per PS4/PS5 console profile. Each archive is staged under `/data/garlic/tmp` and sent to the enabled destinations.

### Backup retention (`keep_last`)

Every backup writes a new timestamped ZIP (`<target>/<TitleID>/<ProfileNickname>/<YYYYMMDD-HHMMSS>_<rest>.zip`), so old backups pile up. Set `backup_targets.keep_last` (Settings -> Backup Destinations -> "Keep last N backups per title") to limit this:

- `0` (default): keep everything, same as before.
- `N` (1-1000): after a ZIP is written successfully to the `local` or `usb` target, only the N newest ZIPs of the same series stay in that folder; older ones are deleted and each deletion is logged.

A series is every file in the same folder named `<YYYYMMDD-HHMMSS>_<rest>` with the same `<rest>` as the new file (same title, profile, and backup type or save). Files with other names, `.tmp` files and folders are never touched. The ZIP that was just written is always kept, even if a file with a newer timestamp exists (for example after a clock change); it counts as one of the N. FTP, Google Drive and GarlicSaves are not pruned. If a POST to `/api/settings/cloud` leaves out `keep_last`, the stored value is kept.

For Google Drive browser mode, the Drive folder ID is required. Folder names like `ps5_saves` are not accepted as IDs. Service accounts do not have storage quota in normal My Drive folders, so they can only upload to Shared Drives or Workspace delegated drives. For a personal My Drive folder, select Browser OAuth Token in Settings and paste a Drive-scoped access token. Settings -> Test Drive Access verifies the selected auth can see and upload to the folder.

When `auto_backup.enabled` is true, Garlic SaveMgr starts a watcher thread. It probes the PS5 LNC symbols for the running Big App title, snapshots watched save mtimes/sizes when a title starts, then waits `settle_seconds` after the title closes before backing up changed saves. If the LNC probe is unavailable, it falls back to mtime polling for watched titles.

Auto upload behavior:

- Encrypted archives remain the default. Enable `auto_backup.decrypted` in Settings to use `_auto_dec.zip` archives for automatic backups, with recovered SFO and geometry metadata. Manual Cloud backups remain encrypted; decrypted automatic backups stage files temporarily on the console and do not write the mounted image back.
- Import accepts classic ZIP archives containing multiple decrypted save folders or encrypted images (and their PS4 companion keys). Every save is imported separately into the profile selected in the browser. Stored local ZIPs are verified in chunks (classic ZIP, below 4 GiB); compressed ZIP expansion retains the existing 512 MiB browser limit. Raw uploads retain the 11 GiB limit.

- Local, USB, and FTP store each profile's ZIP under `<target>/<TitleID>/<ProfileNickname>/`, for example `PPSA01234/Player-One/`. Garlic reads the nickname from the local console profile. If the nickname is missing, it uses `User~<UserID>`. If nicknames collide or a name is reserved, Garlic appends the local ID to the folder name. Local and USB write `.tmp` files first, then rename them when complete. Retention applies separately inside each profile's folder.
- Google Drive browser mode writes pending ZIPs to `/data/garlic/cloud_queue/`. When the Settings page is open with valid Drive auth, it uploads each profile's ZIP to `<configured Drive folder>/<TitleID>/<ProfileNickname>/`, creating folders as needed.
- Existing archives in `all` and legacy pending Drive backups remain accessible in their existing layouts.
- Google Drive direct mode uploads immediately from the PS5 over HTTPS, using the same title/profile hierarchy; it never enters the browser queue.

The manual API endpoints are:

- `GET /api/settings/cloud`
- `POST /api/settings/cloud`
- `GET /api/cloud/status`
- `POST /api/cloud/upload?idx=N&uid=<hex>&mode=enc`
- `POST /api/cloud/upload_title?id=<title_id>&uid=<hex>&mode=enc`
- `GET /api/cloud/package?idx=N&uid=<hex>`
- `GET /api/cloud/package_title?id=<title_id>&uid=<hex>`
- `GET /api/cloud/auto_status`
- `POST /api/cloud/auto_scan`
- `GET /api/cloud/queue`
- `GET /api/cloud/queue_download?id=<queue_id>`
- `POST /api/cloud/queue_done?id=<queue_id>`

Single-profile exports and cloud backups require an explicit profile ID. The browser verifies the archive profile before downloading or uploading it. Deletion also requires a profile ID. **Back Up All Profiles → Cloud** builds a separate archive for each game and profile from the console inventory. The game menu limits that action to one title. The all-profile action includes games outside `watch_titles`. FTP `use_tls` still fails with a clear error instead of silently downgrading.

## Quick Setup: Local FTP Server (Windows & Docker)

If you want to test cloud backups locally without routing through a cloud service, you can spin up a temporary, isolated FTP server on your Windows PC using Docker.

This setup automatically bridges a local folder on your PC to the FTP server, so any files sent from your PS5 will instantly appear on your desktop.

### Prerequisites

1. Install [Docker Desktop for Windows](https://www.docker.com/products/docker-desktop/).
2. Ensure Docker Desktop is open and the Engine is running.
3. Open a **PowerShell** window.

### Step 1: Prepare your Workspace

First, create a folder where you want your saves to land, and navigate inside it using PowerShell:

```powershell
# Create the folder on your desktop and navigate to it
mkdir ~\Desktop\PS5_SAVES
cd ~\Desktop\PS5_SAVES
```

### Step 2: Spin up the FTP Server

Run the following command.

*Note: Replace `192.168.1.X` with your computer's actual local network IP address (you can find this by running `ipconfig` and looking for your IPv4 Address).*

```powershell
docker run -d -p 21:21 -p 21000-21010:21000-21010 `
  -e USERS="ps5_saves|password|/ftp/ps5_saves" `
  -e ADDRESS="192.168.1.X" `
  -v "${PWD}:/ftp/ps5_saves" `
  delfer/alpine-ftp-server
```

**What this does:**

* Creates an FTP user named `ps5_saves` with the password `password`.
* Locks the user into the `/ftp/ps5_saves` directory.
* Maps your current Windows folder (`${PWD}`) directly to that internal directory so files sync instantly.
* Broadcasts your real local IP (`ADDRESS`) so passive FTP connections don't time out.

### Step 3: Windows Firewall (Crucial)

By default, Windows aggressively blocks external devices from talking to Docker. To let your PS5 connect:

1. Ensure your Windows Network Profile is set to **Private**, not Public.
2. In your Windows Defender Firewall settings, allow the **Docker Desktop Backend** executable through the firewall on Private networks.

### Step 4: Configure Garlic SaveMgr

Open the web UI at `http://<ps5-ip>:8082`, go to **Settings**, and set the FTP provider (or edit `/data/garlic/cloud.json` directly):

```json
"ftp": {
  "host": "192.168.1.X",
  "port": 21,
  "user": "ps5_saves",
  "pass": "password",
  "remote_path": "/",
  "use_tls": false
}
```

Use **Test FTP** in Settings to verify connectivity, then run **Cloud Backup** (or **Cloud Backup All** on a title) from the save list. Files will drop into your Windows `PS5_SAVES` folder.

**Tear Down:**

When you are done testing, kill the background server by grabbing the container ID and forcing it to stop:

```powershell
docker ps
docker rm -f <CONTAINER_ID>
```

## Building

Requires the [PS5 Payload SDK](https://github.com/ps5-payload-dev/sdk).

```sh
make PS5_PAYLOAD_SDK=/path/to/ps5-payload-sdk
```


### Build 2.0.17

Initialize the pinned TLS dependency: `git submodule update --init --recursive`. GarlicSaves is off by default. Choose Settings → Backup Destinations and connect each PS5 user separately, then enable and save the desired destination. Direct Drive requires writable folder access and OAuth2 refresh credentials. Use the console web UI at its numeric LAN address for protected cloud actions. The new cloud restore browser enforces the upstream 512 MiB download cap; transfer larger archives manually.
