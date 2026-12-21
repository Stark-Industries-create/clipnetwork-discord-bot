# 3-Minute 24/7 Cloud Deploy Guide — clipnetwork.io Bot

Everything in this folder is pre-configured and Git-ready. Your `.env` (bot token) and local `data/` folder are **gitignored** so they will never be pushed to GitHub.

---

## Step 1: Push to a Private GitHub Repo

1. Create a **new Private repository** on GitHub (e.g., `clipnetwork-discord-bot`) — leave it empty (do **not** initialize with README).
2. Run these 2 commands inside this folder (replace `YOUR_USERNAME` with your GitHub username):

```powershell
cd C:\Users\outla\.gemini\antigravity\scratch\clipping-campaigns-bot
git remote add origin https://github.com/YOUR_USERNAME/clipnetwork-discord-bot.git
git push -u origin main
```

---

## Step 2: Deploy 24/7 on Railway (Recommended — Fastest)

1. Go to **https://railway.com** → **New Project** → **Deploy from GitHub repo** → choose `clipnetwork-discord-bot`.
   - Railway automatically detects `Dockerfile` + `railway.json` (Node 24 + built-in `/health` endpoint).
2. **Attach a Persistent Volume** (so deduplication & `/route` settings survive redeploys):
   - Open your service → **Volumes** → **Add Volume** → Mount Path: `/app/data`
3. **Add Your Environment Variables** (Service → **Variables** → **Raw Editor**):
   - Open your local `.env` file, copy all lines, paste them into Railway's Raw Editor, and make sure this line is set to the mounted volume:
     ```env
     DATABASE_PATH=/app/data/campaigns.db
     ```
   - *(Tip: If you don't want 3 preview posts re-posted when Railway boots its fresh volume, change `INITIAL_POST_COUNT=0` — it will still index all ~440+ campaigns silently and post every brand-new drop going forward!)*
4. Click **Deploy**. Within ~60 seconds, check Railway **Logs** for:
   ```text
   [Discord] Logged in as clipnetwork.io#6382
   [Discord] Registered 11 guild slash command(s) for server 1575795587029274624.
   [Scheduler] Started polling every 10 min + 30s delay/digest ticker.
   ```

---

## Alternative 24/7 Hosts (Also Pre-Configured)

### Option B: Fly.io (`fly.toml` included)
```powershell
fly launch --no-deploy
fly volumes create bot_data --size 1
fly secrets set DISCORD_TOKEN="..." DISCORD_CLIENT_ID="1582676968191828051" DISCORD_GUILD_ID="1575795587029274624" DISCORD_CHANNEL_ID="1581946290206679041" DISCORD_PING_ROLE_IDS="1581923520663912640,1581927030222618698,1581923340539404349,1575801393376141402"
fly deploy
```

### Option C: Any VPS — Oracle Cloud Free / Google Cloud Free / Hetzner (`docker-compose.yml` included)
```bash
git clone https://github.com/YOUR_USERNAME/clipnetwork-discord-bot.git
cd clipnetwork-discord-bot
# Copy your .env file here, then:
docker compose up -d --build
docker compose logs -f
```

---

## Step 3: Commands to Run in Your Discord Server Right After Deploy

All **11 slash commands** auto-register the moment the bot logs in:

1. **`/status`** — verify all 10 live clipping platforms (~440+ active campaigns) are green.
2. **`/welcome-panel channel:#start-here pin:True`** — post your pinned `clipnetwork.io` onboarding banner.
3. **`/setup logs channel:#bot-logs`** — route scraper health alerts to your private admin channel.
4. **`/setup digest channel:#campaigns hour_utc:14 send_now:True`** — post & schedule the Daily Top-5 digest.
5. **`/push-all`** — push all active live campaigns into your channel in one command (optional `limit:20` or `site:...`).
6. **`/route add`** — optionally add separate channels (e.g., `#vip-high-cpm` with `min_cpm:2`, `#free-delayed` with `delay_minutes:45`).
7. **`/tools channel:#resources`** — post the Clip Network + 10 campaign marketplaces panel.
8. **`/campaigns`**, **`/calc`**, **`/sponsor post` / `stats`**, **`/check-now`**, **`/license`** — ready anytime!

> **Important:** Never run your local PC copy (`npm start`) at the same time as your cloud deployment—only run one copy of the bot at a time.
