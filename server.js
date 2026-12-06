'use strict';
/**
 * Minimal 1:1 WebRTC signaling + static file server.
 * Plain Node http + ws. Rooms hold at most two peers; all messages are relayed verbatim.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const ROOM_RE = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_MSG = 64 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

/** Build the ICE server list from environment variables. */
function buildIceServers() {
  const stun = list(process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478');
  const servers = [];
  if (stun.length) servers.push({ urls: stun });
  const turn = list(process.env.TURN_URLS);
  if (turn.length) {
    servers.push({
      urls: turn,
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || '',
    });
  }
  return servers;
}

/**
 * Cloudflare Realtime TURN: if CF_TURN_KEY_ID and CF_TURN_API_TOKEN are set,
 * fetch short-lived credentials for each /config request. The long-lived key
 * never leaves the server. Falls back to buildIceServers() on any error.
 */
const CF_API = process.env.CF_TURN_API_BASE || 'https://rtc.live.cloudflare.com';
const CF_TTL = Math.min(parseInt(process.env.CF_TURN_TTL, 10) || 86400, 172800);

async function cloudflareIceServers() {
  const keyId = process.env.CF_TURN_KEY_ID;
  const token = process.env.CF_TURN_API_TOKEN;
  if (!keyId || !token) return null;
  const res = await fetch(`${CF_API}/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: CF_TTL }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Cloudflare TURN API returned ${res.status}`);
  const data = await res.json();
  const list = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
  // Browsers block port 53, so drop those URLs to avoid slow ICE timeouts.
  const servers = list
    .filter((s) => s && s.urls)
    .map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) }))
    .filter((s) => s.urls.length);
  if (!servers.length) throw new Error('Cloudflare TURN API returned no ICE servers');
  return servers;
}

async function getIceServers() {
  try {
    const cf = await cloudflareIceServers();
    if (cf) return cf;
  } catch (e) {
    console.error('TURN credential fetch failed, using STUN/TURN env config:', e.message);
  }
  return buildIceServers();
}

/** Serve a file from ./public with traversal protection. */
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end('Bad request'); }
  if (rel.includes('\0')) { res.writeHead(400); return res.end('Bad request'); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + path.sep + rel);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache' });
    return res.end('ok');
  }
  if (pathname === '/config') {
    return getIceServers().then((iceServers) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ iceServers }));
    });
  }
  serveStatic(req, res, pathname);
});

// ---- Signaling ----
const rooms = new Map(); // roomId -> Set<WebSocket>
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG });

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return socket.destroy(); }
  if (url.pathname !== '/ws') return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, url));
});

const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

wss.on('connection', (ws, req, url) => {
  const room = url.searchParams.get('room') || '';
  if (!ROOM_RE.test(room)) return ws.close(1008, 'invalid room');

  let peers = rooms.get(room);
  if (!peers) { peers = new Set(); rooms.set(room, peers); }
  if (peers.size >= 2) {
    send(ws, { type: 'full' });
    return ws.close(1008, 'room full');
  }

  const peerPresent = peers.size === 1;
  const other = peerPresent ? [...peers][0] : null;
  peers.add(ws);
  ws.room = room;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  send(ws, { type: 'joined', polite: peerPresent, peerPresent });
  if (other) send(other, { type: 'peer-joined' });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const text = data.toString();
    if (text.length > MAX_MSG) return;
    try { JSON.parse(text); } catch { return; }
    for (const p of peers) if (p !== ws) p.readyState === 1 && p.send(text);
  });

  ws.on('close', () => {
    peers.delete(ws);
    for (const p of peers) send(p, { type: 'peer-left' });
    if (peers.size === 0 && rooms.get(room) === peers) rooms.delete(room);
  });
  ws.on('error', () => {});
});

// Heartbeat: terminate sockets that missed a pong.
const hb = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
wss.on('close', () => clearInterval(hb));

server.listen(PORT, () => console.log(`p2p-call listening on :${PORT}`));
