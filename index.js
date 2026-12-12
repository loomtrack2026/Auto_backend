import dns from 'node:dns';
import dotenv from 'dotenv';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

dotenv.config({ path: path.resolve('.env'), quiet: true });

// Node's SRV resolver uses the DNS servers configured here, not dns.lookup().
// Preserve the platform resolver by default (especially on serverless hosts).
// Override with a comma-separated DAK_DNS_SERVERS value only when needed.
const dnsServers = (process.env.DAK_DNS_SERVERS || '')
  .split(',')
  .map((server) => server.trim())
  .filter(Boolean);
if (dnsServers.length > 0) dns.setServers(dnsServers);

let app;

async function getApp() {
  if (!app) {
    const { createApp } = await import('./src/app.js');
    app = createApp();
  }
  return app;
}

export default async function handler(req, res) {
  const expressApp = await getApp();
  const { initServerlessDb } = await import('./src/db/connection.js');
  await initServerlessDb();
  return expressApp(req, res);
}

// Vercel imports the default handler; direct Node execution starts the standalone server.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await import('./src/server.js');
}
