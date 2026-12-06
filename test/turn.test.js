// Checks Cloudflare TURN credential handling against a mock API. Usage: node test/turn.test.js
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const get = (port, p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, (r) => {
  let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res({ s: r.statusCode, h: r.headers, b }));
}).on('error', rej));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let mode = 'array'; let lastReq = null;
const mock = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
    lastReq = { url: req.url, method: req.method, auth: req.headers.authorization, body };
    if (mode === 'fail') { res.writeHead(401); return res.end('{}'); }
    const servers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
      { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u1', credential: 'c1' }];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ iceServers: mode === 'object' ? servers[1] : servers }));
  });
});

(async () => {
  await new Promise((r) => mock.listen(0, r));
  const mockPort = mock.address().port, port = 3931;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: port, CF_TURN_KEY_ID: 'key123', CF_TURN_API_TOKEN: 'tok456', CF_TURN_API_BASE: `http://127.0.0.1:${mockPort}` },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = ''; srv.stderr.on('data', (d) => (stderr += d));
  await sleep(700);
  try {
    let r = await get(port, '/config'); let j = JSON.parse(r.b);
    ok(lastReq.method === 'POST' && lastReq.url === '/v1/turn/keys/key123/credentials/generate-ice-servers', 'calls generate-ice-servers with key id');
    ok(lastReq.auth === 'Bearer tok456' && JSON.parse(lastReq.body).ttl === 86400, 'sends bearer token and ttl');
    const all = j.iceServers.flatMap((s) => s.urls);
    ok(all.includes('turn:turn.cloudflare.com:3478?transport=udp') && all.includes('turns:turn.cloudflare.com:443?transport=tcp'), 'TURN urls passed through');
    ok(!all.some((u) => /:53(\?|$)/.test(u)), 'port 53 urls removed');
    ok(j.iceServers.find((s) => s.username === 'u1' && s.credential === 'c1'), 'credentials included');
    ok(r.h['cache-control'] === 'no-store', 'config not cacheable');
    ok(!r.b.includes('tok456'), 'API token never sent to browser');
    mode = 'object'; r = await get(port, '/config'); j = JSON.parse(r.b);
    ok(j.iceServers.length === 1 && j.iceServers[0].username === 'u1', 'object-shaped response handled');
    mode = 'fail'; r = await get(port, '/config'); j = JSON.parse(r.b);
    ok(r.s === 200 && j.iceServers[0].urls.includes('stun:stun.l.google.com:19302'), 'API failure falls back to STUN');
    ok(/TURN credential fetch failed/.test(stderr), 'failure logged');
  } finally { srv.kill(); mock.close(); }
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})();
