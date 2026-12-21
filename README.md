# clipnetwork.io — Clipping Campaigns Discord Bot

A production TypeScript (`discord.js`) Discord bot that monitors live clipping campaign platforms and powers both **paid clipping communities** and **multi-server SaaS bot monetization**.

## Supported Platforms

| Site ID | Platform | Method |
| --- | --- | --- |
| `content_rewards` | **Content Rewards (Whop / Virality / Clip Farm / Clipping Culture)** | Public SSR across all 9 hubs (Clipping, UGC, Music, High-Paying, TikTok, YouTube, Instagram, X, Discover — 230+ live) |
| `clipster` | **Clipster** (`clipster.com`) | Public Discover API (`api.clipster.com/campaigns/public`, 115+ live) |
| `reach` | **Reach Clipping** (`reachclipping.whop.site/campaigns` + `reachclipping.com/campaigns`) | Public SSR & Whop site board (40+ live) |
| `vues` | **Vues** (`vues.app`) | Public live funded brands directory (15+ active brands) |
| `metaclip` | **MetaClip** (`metaclip.app`) | Public SSR Roblox & gaming clipping marketplace (9+ live) |
| `clipflip` | **ClipFlip** (`clipflip.io/campaigns`) | Public SSR clipping & logo campaigns (7+ live) |
| `vyro` | **Vyro** (`vyro.com`) | Public SSR campaigns directory (6+ live) |
| `ssemble` | **Ssemble Clip Rewards** (`ssemble.com`) | Public Clip Rewards API (4+ live) |
| `clip2earn` | **Clip2Earn** (`clip2earn.money`) | Public Explore API (active open campaigns, ghosts filtered out) |
| `elev8or` | **Elev8or Bounties** (`elev8or.io/discover`) | Public Bounty List API |
| `custom` | **Custom JSON / RSS Feeds** | Any URLs in `CUSTOM_FEED_URLS` |

> *Note:* `clipping.net` is gated by a Vercel Security Checkpoint (HTTP 429) and is intentionally not bypassed. Plug any official feed/export into `CUSTOM_FEED_URLS`.

---

## Feature Suite

### 1. Paid Clipping Community (VIP vs. Free Tiers)
- **Multi-Channel Routing (`/route add`):** Send campaigns to multiple channels with independent rules—for example:
  - `#vip-instant` (`delay_minutes: 0`, all sites, pings VIP roles)
  - `#vip-high-cpm` (`delay_minutes: 0`, `min_cpm: 2`, `min_budget: 10000`)
  - `#free-campaigns` (`delay_minutes: 45`, custom `footer_cta: "Get instant alerts + $2+ CPM in #vip"`)
- **Persistent Delay Queue:** Delayed Free-tier posts survive bot restarts via SQLite (`pending_deliveries`).
- **Budget Restock, CPM Increase & 80% Full Alerts:** Automatically alerts instant/VIP channels when a campaign adds budget, raises CPM, or crosses 80% spent.
- **Interactive `🔔 Watch Alerts` Button:** Clippers click **Watch Alerts** on any campaign card to get a DM when that campaign hits 80% spent, restocks, or increases CPM.
- **Inline Earnings Estimates + `/calc`:** Every CPM card shows 100K / 500K / 1M view payout estimates, plus `/calc views:250k cpm:2`.
- **Daily Top-5 Digest (`/setup digest`):** Automatically posts the top 5 highest-paying campaigns every day (great for `#free-campaigns`).

### 2. Bot Premium / SaaS for Other Servers
- Enable `SAAS_MODE=true` in `.env` when inviting other servers:
  - **Free servers:** 1 route, 30-min delay, max 2 sites, no custom filters/role pings, branded footer.
  - **Pro servers:** Unlimited routes, instant alerts (0m delay), all sites, custom CPM/budget/platform filters, multi-role pings, restock/80% alerts.
- **Unlock Pro automatically via:**
  - Owner-generated keys (`/license generate` → buyer runs `/license activate`)
  - **Whop Membership License Validation** (set `WHOP_API_KEY` in `.env`)
  - **Discord App Subscriptions** (set `DISCORD_PRO_SKU_ID` in `.env`)

### 3. Sponsored Campaign Announcements + Click Tracking
- `/sponsor post` publishes a gold **`⭐ SPONSORED CAMPAIGN`** card with a tracked CTA button.
- `/sponsor stats` reports **total clicks** and **unique clippers** per sponsored post so you can prove ROI to brands.

### 4. Affiliate & Referral Monetization
- Set `REF_CONTENT_REWARDS`, `REF_CLIPSTER`, `REF_VYRO`, or `REF_VUES` in `.env` (e.g. `ref=clipnetwork`) to automatically append referral query params to campaign links.
- Edit `config/tools.json` with your affiliate links (OpusClip, CapCut, Submagic, etc.) and run `/tools channel:#resources` to publish a polished resources panel.

### 5. Reliability & 24/7 Cloud Hosting
- **`#bot-logs` Health Monitor (`/setup logs`):** Alerts your private admin channel if any scraper fails 2 cycles in a row and sends a recovery message once it's back online.
- **24/7 Deployment Ready:** Includes `Dockerfile`, `docker-compose.yml`, `railway.json`, and `fly.toml` with persistent `/app/data` volume mounts for SQLite.

---

## All 10 Slash Commands

| Command | Description |
| --- | --- |
| `/campaigns` | Browse & filter live cached campaigns by site, platform, min CPM, min budget, or keyword |
| `/push-all` | Push **all** active campaigns to a channel (batched 5/msg or 1 card + buttons/msg, with **Stop Push** button) |
| `/check-now` | Trigger an immediate scrape across all or one site |
| `/route add \| list \| remove \| pause \| resume` | Manage multi-channel VIP Instant, High-CPM, and Free Delayed routes |
| `/setup channel \| filters \| logs \| digest \| pause \| resume \| view` | Configure primary channel, `#bot-logs`, and Daily Top-5 Digest |
| `/sponsor post \| stats` | Publish gold sponsored campaign cards & inspect click analytics |
| `/calc` | Calculate clipper payout from target views (e.g. `250k`, `1.5m`) and CPM |
| `/tools` | Display or post the affiliate Clipper Toolkit & Resources panel |
| `/license status \| activate \| generate \| grant` | Check server tier, redeem Whop/`CLIP-...` keys, or generate keys as bot owner |
| `/status` | View scraper health, routes, queue count, and server plan |

---

## Deploying 24/7

### Option A: Railway (Easiest)
1. Push this folder to a private GitHub repo (`.env` and `data/` are gitignored).
2. Create a new Railway project → **Deploy from GitHub repo** (uses `Dockerfile` + `railway.json` automatically).
3. Add a **Volume** mounted at `/app/data` and set `DATABASE_PATH=/app/data/campaigns.db` + your `.env` variables in Railway's **Variables** tab.
4. Stop your local copy once Railway logs `Logged in as ...`.

### Option B: Fly.io
```bash
fly launch --no-deploy
fly volumes create bot_data --size 1
fly secrets set DISCORD_TOKEN=... DISCORD_CLIENT_ID=... DISCORD_GUILD_ID=... DISCORD_CHANNEL_ID=... DISCORD_PING_ROLE_IDS=...
fly deploy
```

### Option C: VPS with Docker Compose (Hetzner / DigitalOcean / Oracle Free)
```bash
docker compose up -d --build
docker compose logs -f
```
