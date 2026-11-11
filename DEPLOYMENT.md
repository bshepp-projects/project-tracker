# Project Tracker Deployment

## Requirements

- Node.js 18+
- A web browser

## Setup

### Option 1: Quick Setup

```bash
git clone https://github.com/bshepp-projects/project-tracker.git
cd project-tracker
./setup.sh
cd server && npm start
```

Then open `http://localhost:3001/` in your browser.

### Option 2: Manual Setup

```bash
git clone https://github.com/bshepp-projects/project-tracker.git
cd project-tracker/server
npm install
npm start
```

`npm start` automatically builds the TypeScript source before starting. The server runs on `http://localhost:3001` and serves the pages itself — open that URL in your browser.

### Option 3: Frontend Only (No Backend)

Just open `project-tracker.html` directly. It shows sample data only. Note that a page opened from disk cannot talk to a running backend either, unless the backend was started with `ALLOW_FILE_ORIGIN=1` (see "Request origin checks").

### Development Mode

For auto-reloading during development:
```bash
cd server && npm run dev
```

## Configuration

### Changing the Port

```bash
PORT=8080 npm start
```

Then open `http://localhost:8080/`. No frontend change is needed: the pages call the API relative to wherever they were served from, which is also what makes them work unmodified behind a reverse proxy (e.g. nginx serving the app under `/tracker/`).

### Request origin checks

The server refuses any request whose `Host` header — or `Origin` header, when the browser sends one — is not a loopback name. This is what stops other websites (and DNS-rebinding attacks) from driving the API through your browser.

If people reach the tracker under any other name, list it:

```bash
ALLOWED_HOSTS=tracker.lan,192.168.1.50 npm start
```

**Reverse proxy:** set `ALLOWED_HOSTS` to the hostname or IP users type into the browser. Without it, pages still load if the proxy rewrites `Host` to the upstream address, but every save (tags, favorites, hide/unhide) is refused with a 403, because the browser's `Origin` header names the public host.

**Pages opened from disk:** `file://` pages send `Origin: null`, which any website can also produce, so they are refused by default. `ALLOW_FILE_ORIGIN=1` re-enables them at that cost.

### Data directory

`PROJECT_TRACKER_DATA_DIR=/some/dir` moves `directories.json`, `user-data.json` and `projects-cache.json` out of `server/` (used by CI to run against an empty scratch directory).

### Adding Project Directories

Either:
1. Use the "Manage Directories" button in the UI (adds explicit pins)
2. Edit `server/directories.json` directly. Recommended shape:

```jsonc
{
  "roots": ["/path/to/projects-parent"],   // auto-discovers projects inside
  "directories": [],                         // explicit pins (also legacy format)
  "exclude": [],                             // extra dir names to skip
  "maxDepth": 3
}
```

A legacy `{ "directories": [...] }` file keeps working; unreachable entries are reported in the UI instead of vanishing. This file is gitignored — it stays local.

### Local Actions (opt-in, localhost only)

The per-project action buttons (open folder, launch Claude, etc.) copy a command by default. To make them execute, run the server **locally** with:

```bash
ENABLE_LOCAL_ACTIONS=1 npm start
```

The bridge is gated three ways and only fires when **all** hold: the flag is set, the server is bound to a loopback host (the default), and the request originates from the same machine. On any networked deployment (`HOST=0.0.0.0`, reverse proxy, remote box) it is inert and the buttons safely fall back to copy. Do **not** enable it on a shared/networked server.

### Customizing Tag Detection

Edit `server/src/config/tag-rules.json` to add rules for auto-detecting tags based on project names or paths. Changes take effect on server restart.

## Data Files

All generated in `server/`:
- `directories.json` - Which directories to scan
- `user-data.json` - Your tags and favorites (gitignored). If this file is ever corrupt, the server leaves it untouched, reports it in the UI, and refuses to save tags/favorites until you repair or remove it
- `projects-cache.json` - Cached scan results

## Troubleshooting

### Backend won't start

```bash
cd server && npm install
npm start
```

If the TypeScript build fails, check for errors with `npm run build`.

### Frontend can't connect

Check that:
1. Backend is running (`curl http://localhost:3001/api/health`)
2. You opened the page from the server (`http://localhost:3001/`), not from disk
3. A 403 mentioning `ALLOWED_HOSTS` means you are browsing under a name the server does not trust — see "Request origin checks"

### Different port needed

```bash
PORT=3002 npm start
```

Then open `http://localhost:3002/`.

### Running tests

```bash
cd server && npm test
```
