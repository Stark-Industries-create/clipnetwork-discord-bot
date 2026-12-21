import http from 'node:http';
import type { Client } from 'discord.js';
import type { CampaignStore } from './storage/store.js';

/**
 * Starts a lightweight HTTP healthcheck server whenever the cloud platform
 * provides PORT or HEALTH_PORT (Railway, Koyeb, Render, Fly.io, Coolify).
 */
export function startHealthServer(
  client: Client,
  store: CampaignStore,
): http.Server | null {
  const portRaw = process.env.PORT || process.env.HEALTH_PORT;
  if (!portRaw) return null;

  const port = Number(portRaw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;

  const startedAt = Date.now();
  const server = http.createServer((req, res) => {
    const path = req.url?.split('?')[0] ?? '/';
    if (path === '/' || path === '/health') {
      const payload = {
        ok: true,
        service: 'clipnetwork-bot',
        discordReady: client.isReady(),
        botTag: client.user?.tag ?? null,
        trackedCampaigns: store.getTotalCampaignCount(),
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[Health] Listening on http://0.0.0.0:${port}/health`);
  });

  return server;
}
