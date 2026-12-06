# p2p-call

A minimal 1:1 video call prototype that runs in the browser. Audio and video travel directly between the two browsers over WebRTC. The Node server only serves the page and relays the setup messages (signaling).

Files:

- `server.js`: Node http server with `ws` for WebSocket signaling at `/ws?room=<id>`. Also serves `./public`, `GET /config` (ICE servers) and `GET /healthz`.
- `public/index.html`: the whole client, in one file.
- `package.json`, `Dockerfile`, `render.yaml` (Render deploy config).
- `test/`: server, TURN and browser tests (`node test/server.test.js <port>`, `node test/turn.test.js`).

## Run locally

Requires Node 18 or later.

```sh
npm install
npm start
```

Open http://localhost:3000. The page creates a room id and puts it in the URL hash (`#abc123...`). Tap Join, share the link, and the other person opens it and taps Join. A room holds at most 2 people.

Set `PORT` to use a port other than 3000.

## Free setup: Render + Cloudflare TURN

This is the recommended setup. Both parts are free.

1. **Cloudflare TURN key.** In the Cloudflare dashboard, open Realtime > TURN Server and create a TURN key. Copy its **Key ID** and **API token**. The first 1,000 GB of relay traffic each month is free.
2. **GitHub.** Push this folder to a GitHub repository (private is fine).
3. **Render.** In the Render dashboard choose New > Blueprint, pick the repository and Apply. Render reads `render.yaml` and asks for `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN`; paste the two values from step 1.
4. Open the `https://<name>.onrender.com` address Render gives you. It is already HTTPS, so it works on phones.

How the TURN part works: on every call, the server asks Cloudflare for credentials that expire after 24 hours and gives only those to the browser. The long-lived API token never leaves the server. If Cloudflare can't be reached, the call falls back to STUN only.

Render's free plan stops the service after 15 minutes with no traffic. The first visit after that takes about a minute while it starts. Once a call is running, it stays up. To avoid the wait, open the link a minute before the call, or have a free cron service (such as cron-job.org) request `/healthz` every 10 minutes.

## Deploy elsewhere

Any host that can run a Node app, or build the Dockerfile, will work, as long as it serves HTTPS and passes WebSocket connections. Examples: a VPS behind Caddy or nginx with a certificate, or a container platform such as Fly.io, Render or Railway.

HTTPS matters for phones. Browsers allow camera and microphone access only on secure origins, and localhost is the only exception.

Minimal Caddyfile. Caddy handles the certificate and proxies WebSockets automatically:

```
call.example.com {
    reverse_proxy localhost:3000
}
```

Docker:

```sh
docker build -t p2p-call .
docker run -p 3000:3000 p2p-call
```

## TURN

Some direct connections fail. Mobile carriers often use carrier-grade NAT, and some firewalls block direct peer traffic. In those cases the media has to be relayed through a TURN server. Without TURN, those calls will not connect. When the relay is in use, the stats overlay shows `relay` instead of `direct`.

Options:

- Cloudflare Realtime TURN (recommended, see above): set `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN`. Optional: `CF_TURN_TTL` in seconds (default 86400, maximum 172800).
- Self-host coturn on a VPS, placed between the two callers (for example in Europe or Singapore).
- Another hosted TURN service with fixed credentials.

For coturn or fixed credentials, set these environment variables instead (placeholder values shown):

```sh
TURN_URLS=turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp
TURN_USERNAME=your-username
TURN_CREDENTIAL=your-credential
```

The server sends these credentials to the browser through `GET /config`, so anyone who can load the page can read them. That is acceptable for a private prototype. The Cloudflare setup avoids this, because it only ever sends short-lived credentials.

## Tuning quality

Set these as query parameters before the `#`:

- `?bitrate=` maximum video bitrate in kbps (default 4000). Raise it only if both ends have upload headroom.
- `?codec=` `vp9`, `h264`, `av1` or `vp8`. Default preference is VP9, then H264, then VP8.
- `?audio=` Opus bitrate in kbps (default 96).

Example: `https://your-host/?bitrate=6000&codec=h264#roomid`

Advice:

- H264 is usually hardware-encoded on phones, which runs cooler and uses less battery.
- VP9 gives better quality per bit.
- AV1 is heavy on phone CPUs.
- Watch `qualityLimitationReason` in the stats overlay. `cpu` means the encoder is the bottleneck. `bandwidth` means the network is.

## Limitations

- No incoming-call ring or push notifications. Both people must open the link.
- iOS stops the camera when the browser is backgrounded or the screen locks.
- Anyone with the room link can join. The room id is the only secret.
- Two participants per room, no more.
