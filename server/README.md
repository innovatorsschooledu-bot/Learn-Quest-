# Learnquest admin server

Receives progress snapshots from the app **only for children whose parent turned sharing on**, and serves the admin panel.
No npm packages. Needs **Node 22.13 or newer** (uses the built-in SQLite).

## What is stored
First name, school year, buddy id, stars, coins, questions answered/correct, streak, stickers, per-subject progress,
platform, app version, consent date, first/last seen, and a per-day total. **Never stored:** photos, PIN, custom questions, answers, email, birthday, location.
Children who have not played for `RETENTION_DAYS` (default 365) are deleted automatically.
A parent can switch sharing off in the app, which erases that child's record. The admin panel can also delete a child.

## Deploy on your VPS (Ubuntu example)
```bash
# 1. Node 22 (https://nodejs.org) and a place for the code
sudo useradd -r -m learnquest
sudo -u learnquest git clone https://github.com/innovatorsschooledu-bot/Learn-Quest-.git /home/learnquest/app

# 2. Secrets (pick long random values)
sudo tee /etc/learnquest.env >/dev/null <<'EOF'
APP_KEY=change-me-to-a-long-random-string
ADMIN_PASSWORD=change-me-to-a-long-passphrase
SESSION_SECRET=another-long-random-string
PORT=3000
DB_FILE=/home/learnquest/data/learnquest.db
# Only needed if you also publish the web version of the app (comma separated):
ALLOWED_ORIGINS=https://learnquest.vercel.app
EOF
sudo chmod 600 /etc/learnquest.env

# 3. Run it as a service
sudo tee /etc/systemd/system/learnquest-admin.service >/dev/null <<'EOF'
[Unit]
Description=Learnquest admin server
After=network.target
[Service]
User=learnquest
EnvironmentFile=/etc/learnquest.env
ExecStart=/usr/bin/node --no-warnings /home/learnquest/app/server/index.js
Restart=always
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl enable --now learnquest-admin
```

## HTTPS is required
Put the server behind nginx or Caddy with a certificate, for example with Caddy:
```
admin.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```
The server listens on 127.0.0.1 only, so it is never reachable without the proxy. Open `https://admin.yourdomain.com` and sign in with `ADMIN_PASSWORD`.

## Connect the app
Create `.env` in the project root (see `.env.example`) **before building**:
```
EXPO_PUBLIC_API_URL=https://admin.yourdomain.com
EXPO_PUBLIC_APP_KEY=<same value as APP_KEY>
```
Then build as usual (`eas build`; for EAS add the same two values as EAS environment variables). Without these values the app stays fully offline and hides the sharing option.
The app key ships inside the app, so treat it as a spam filter, not a secret. Rotate it by changing `APP_KEY` and releasing an app update.

## Backups
Copy `DB_FILE` (and its `-wal` file) regularly, for example with `sqlite3 learnquest.db ".backup backup.db"`. Backups contain children's names: keep them encrypted and delete them on the same schedule.

## Before you publish the app with sharing on
This changes the app from "no data collected" to collecting children's data with parental consent. Update, and check with a lawyer for your country (COPPA, GDPR-K, UK Children's Code):
- Privacy policy (already updated in `docs/PRIVACY_POLICY.md` and `public/privacy.html`; add your company name and address).
- Google Play **Data safety** form: declare name and app activity as collected, optional, with deletion available.
- Families Policy and Apple Kids Category rules.
