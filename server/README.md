# Learnquest admin server

Receives progress snapshots from the app **only for children whose parent turned sharing on**, and serves the admin panel.
Data is stored in **MongoDB Atlas**. One npm package (`mongodb`). Needs Node 18 or newer.

## The admin panel
- **Overview:** totals, questions answered over 14 days, children by year, accuracy spread, average subject progress, top learners, and a "needs attention" list.
- **Children:** search, filters (year, activity, accuracy), sortable columns, paging, select several for bulk export or delete, CSV export of the current filter.
- **Child details:** accuracy ring, what stands out (strongest/weakest subject, streaks, long absences), progress bars, daily activity, a private admin note, and delete.
- **Audit log:** sign-ins, exports, notes and deletions (never a child's name).
- Light, dark and automatic themes, auto-refresh every 30 seconds, works on phones.

## What is stored
First name, school year, buddy id, stars, coins, questions answered/correct, streak, stickers, per-subject progress,
platform, app version, consent date, first/last seen, and a per-day total. **Never stored:** photos, PIN, custom questions, answers, email, birthday, location.
Children who have not played for `RETENTION_DAYS` (default 365) are deleted automatically.
A parent can switch sharing off in the app, which erases that child's record. The admin panel can also delete a child.

## 1. Create the MongoDB Atlas database
1. At cloud.mongodb.com create a free **M0** cluster (pick a region near your VPS).
2. **Database Access** → Add Database User → username + strong password, role **Read and write to any database** (or only the `learnquest` database).
3. **Network Access** → Add IP Address → your **VPS public IP** (do not use 0.0.0.0/0).
4. **Connect** → Drivers → copy the connection string, e.g. `mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority`. Put your real password in it (URL-encode special characters).
Test the connection first: `MONGODB_URI="mongodb+srv://..." node check-db.js` (it writes, reads and deletes one test record and prints PASS/FAIL for each step).
The server creates the `learnquest` database and its `children` and `daily` collections by itself on first start.

## 2. Deploy on your VPS (Ubuntu example)
```bash
# 1. Node 18+ (https://nodejs.org) and a place for the code
sudo useradd -r -m learnquest
sudo -u learnquest git clone https://github.com/innovatorsschooledu-bot/Learn-Quest-.git /home/learnquest/app
cd /home/learnquest/app/server && sudo -u learnquest npm install --omit=dev

# 2. Secrets (pick long random values)
sudo tee /etc/learnquest.env >/dev/null <<'EOF'
APP_KEY=change-me-to-a-long-random-string
ADMIN_PASSWORD=change-me-to-a-long-passphrase
SESSION_SECRET=another-long-random-string
PORT=5050
MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority
MONGODB_DB=learnquest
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

## Try it on your own computer first
```bash
cd server && npm install
APP_KEY=a-long-random-string ADMIN_PASSWORD=a-long-passphrase MONGODB_URI="mongodb+srv://..." INSECURE_COOKIE=1 node index.js
```
Then open **http://localhost:5050** (add your own IP to Atlas Network Access). `INSECURE_COOKIE=1` is for local http only; never use it on the VPS.

## HTTPS is required
Put the server behind nginx or Caddy with a certificate, for example with Caddy:
```
admin.yourdomain.com {
    reverse_proxy 127.0.0.1:5050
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
Atlas M0 has no automatic backups. Use `mongodump --uri="$MONGODB_URI"` on a schedule, or a paid Atlas tier with Cloud Backup. Backups contain children's names: keep them encrypted and delete them on the same schedule.

## Before you publish the app with sharing on
This changes the app from "no data collected" to collecting children's data with parental consent. Update, and check with a lawyer for your country (COPPA, GDPR-K, UK Children's Code):
- Privacy policy (already updated in `docs/PRIVACY_POLICY.md` and `public/privacy.html`; add your company name and address).
- Google Play **Data safety** form: declare name and app activity as collected, optional, with deletion available.
- Families Policy and Apple Kids Category rules.
