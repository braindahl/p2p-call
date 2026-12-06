// Throwaway server checks. Usage: node test/server.test.js <port>
const http = require('http');
const WebSocket = require('ws');
const port = process.argv[2] || 3100;
const base = `http://127.0.0.1:${port}`;
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const get = (p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, (r) => {
  let b = ''; r.on('data', (d) => b += d); r.on('end', () => res({ s: r.statusCode, h: r.headers, b }));
}).on('error', rej));
const client = (room) => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?room=${room}`);
  ws.msgs = []; ws.waiters = [];
  ws.on('message', (d) => { const m = JSON.parse(d); ws.msgs.push(m); ws.waiters.splice(0).forEach((w) => w()); });
  ws.closed = new Promise((r) => ws.on('close', (c) => r(c)));
  ws.on('error', () => {});
  ws.next = async (n) => { while (ws.msgs.length <= n) await new Promise((r) => { ws.waiters.push(r); setTimeout(r, 1000); }); return ws.msgs[n]; };
  ws.on('open', () => res(ws)); ws.on('close', () => res(ws));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let r = await get('/config'); let j = JSON.parse(r.b);
  ok(r.s === 200 && /json/.test(r.h['content-type']) && j.iceServers[0].urls.includes('stun:stun.l.google.com:19302') && j.iceServers.length === 1, '/config JSON default STUN, no TURN');
  r = await get('/healthz'); ok(r.s === 200 && r.b === 'ok', '/healthz ok');
  r = await get('/'); ok(r.s === 200 && /text\/html/.test(r.h['content-type']) && r.h['cache-control'] === 'no-cache' && r.b.includes('Join call'), 'index served with no-cache');
  for (const p of ['/../server.js', '/%2e%2e/server.js', '/..%2fserver.js', '/public/../server.js', '/%2e%2e%2f%2e%2e%2fetc/passwd']) {
    r = await get(p); ok(r.s !== 200 || !r.b.includes('WebSocketServer'), `traversal blocked ${p} (${r.s})`);
  }
  const bad = await client('ab'); ok((await bad.closed) === 1008, 'invalid room rejected');
  const a = await client('room-1234'); const b = await client('room-1234');
  const am = await a.next(0), bm = await b.next(0);
  ok(am.type === 'joined' && am.polite === false && am.peerPresent === false, 'first joiner impolite, no peer');
  ok(bm.type === 'joined' && bm.polite === true && bm.peerPresent === true, 'second joiner polite, peer present');
  ok((await a.next(1)).type === 'peer-joined', 'first gets peer-joined');
  a.send(JSON.stringify({ type: 'description', description: { type: 'offer', sdp: 'x' } }));
  const rb = await b.next(1); ok(rb.type === 'description' && rb.description.sdp === 'x', 'relay a->b');
  b.send(JSON.stringify({ type: 'candidate', candidate: { c: 1 } }));
  const ra = await a.next(2); ok(ra.type === 'candidate' && ra.candidate.c === 1, 'relay b->a');
  const c = await client('room-1234'); ok((await c.next(0)).type === 'full', 'third gets full'); ok((await c.closed) === 1008, 'third closed');
  b.close(); const pl = await a.next(3); ok(pl.type === 'peer-left', 'peer-left sent');
  // room reusable after leave: new joiner is polite with peer present
  const d = await client('room-1234'); const dm = await d.next(0); ok(dm.polite === true && dm.peerPresent === true, 'rejoin works');
  a.close(); d.close(); await sleep(100);
  const e = await client('room-1234'); const em = await e.next(0); ok(em.polite === false && em.peerPresent === false, 'empty room deleted/reset');
  e.send('x'.repeat(70000)); await sleep(200); ok((await e.closed.then(() => true, () => true)) , 'oversize message closes socket');
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})();
