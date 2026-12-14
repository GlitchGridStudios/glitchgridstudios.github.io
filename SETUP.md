# GlitchGrid Online — how it fits together

```
Phone app (APK) ─┐
                 ├─► https://glitchgridstudios.github.io  (web app = the files at the top of this repo)
Browser / Wix ───┘            │  Google sign-in token
                              ▼
               Apps Script backend (/backend/Code.gs, runs as you)
                              │
        Google Sheets (Content Tracker, Editing Progress, Schedule, Payments…) + Drive
```

- The **web app** is plain HTML/JS at the top of this repo. GitHub Pages publishes it automatically
  within a minute of any change.
- The **Android app** is built by the "Build Android app" workflow (runs when android/, icons or
  the manifest change, or by hand from the Actions tab).
  Newest APK: `https://github.com/<you>/<you>.github.io/releases/latest/download/GlitchGrid.apk`.
  It opens the live site full-screen, so app changes appear without reinstalling.
- The **backend** checks every request's Google sign-in, then the **App Users** tab in the master
  spreadsheet. The owner (OWNER_EMAIL) always has full access.
- Project details shared with the desktop app live in the hidden **GlitchGrid Meta** tab
  (desktop V1.41.0+).

## One-time setup

### 1. Backend (Apps Script)
1. script.google.com → New project → name it **GlitchGrid Online**.
2. Paste `backend/Code.gs` into Code.gs. Project Settings → tick *Show "appsscript.json"* →
   paste `backend/appsscript.json`.
3. Project Settings → Script Properties:
   | Property | Value |
   |---|---|
   | `OWNER_EMAIL` | your Google address |
   | `GOOGLE_CLIENT_ID` | the client ID from step 2 |
   | `APP_URL` | `https://<you>.github.io` |
   | `DISCORD_WEBHOOK_URL` | (optional) your Discord webhook, for review alerts |
4. Run **checkSetup** once (allow access when asked). The log should show ✅ for every line.
5. Deploy → New deployment → Web app → Execute as **Me**, Who has access **Anyone** → Deploy.
   Copy the Web app URL.
6. Optional: run **setupAlerts** for Discord "ready to review" messages. (If you used the old
   GlitchGrid Mobile script, delete its trigger so you don't get double alerts.)

### 2. Google sign-in (Cloud Console)
In the Google Cloud project your desktop app's credentials come from:
APIs & Services → Credentials → Create credentials → OAuth client ID → **Web application**,
Authorised JavaScript origins: `https://<you>.github.io`. Copy the client ID.

### 3. Web app config
Edit `config.js`: `API_URL` = Web app URL from 1.5, `CLIENT_ID` = from step 2,
`APK_URL` = the releases link above. Commit → it publishes itself.

### 4. Android signing
Repo Settings → Secrets and variables → Actions:
`ANDROID_KEYSTORE_B64` and `ANDROID_KEYSTORE_PASSWORD` (from the GlitchGrid Android Key folder).
**Keep that key backed up** — the app can only be updated in place if it's signed with the same key.
Its fingerprint is in `.well-known/assetlinks.json`; that file lets Android open the site
full-screen without a browser bar.

### 5. Settings → Pages
Source: **Deploy from a branch**, branch `main`, folder `/ (root)`.

## Updating
- Backend change: paste the new Code.gs, then Deploy → Manage deployments → ✏️ → New version.
  The URL stays the same.
- Web change: commit to `web/`. The site updates within a minute, and the APK rebuilds.
- Sheet tab renamed in the desktop app? Update the matching name in `CONFIG` at the top of Code.gs.
