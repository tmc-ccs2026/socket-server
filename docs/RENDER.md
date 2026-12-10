# Deploy on Render and test online

This deploys only the standalone socket relay. For deploying the connected backend and clients, follow [APP-INTEGRATION.md](APP-INTEGRATION.md). Manual tests use a synthetic user and do not require a database.

## 1. Push the service to your Git repository

Include `package.json`, `package-lock.json`, `.node-version`, `src/` and the documentation. Do not commit `.env` or `node_modules/`. If your repository contains the entire EasyScrap workspace, the Render root directory is `socket-server`. If the repository contains only the socket service files at its root, leave Root Directory blank.

## 2. Create a Web Service

In Render choose **New → Web Service**, connect the repository and select the branch.

| Setting | Value |
| --- | --- |
| Runtime | Node |
| Root Directory | `socket-server` for the full workspace repository |
| Build Command | `npm ci --omit=dev` |
| Start Command | `npm start` |
| Health Check Path | `/health` |

The `.node-version` file selects Node 24. The service already listens on `HOST` and Render's supplied `PORT`; do not hardcode a public port or add `:4001` to your Render URL.

## 3. Environment variables

Generate two independent secrets locally (run this twice):

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set these under the Render service's **Environment** settings:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `HOST` | `0.0.0.0` |
| `CLIENT_ORIGINS` | Your actual HTTPS admin origin, e.g. `https://your-admin.example.com` |
| `SOCKET_TICKET_SECRET` | First generated secret |
| `SOCKET_PUBLISH_SECRET` | Second generated secret |

Use comma-separated exact origins when needed. No trailing slashes, paths or wildcards. Remote production origins require HTTPS; explicit HTTP loopback origins are allowed for local development. If the admin is not deployed yet, you can use this service's own `https://YOUR-SERVICE.onrender.com` origin for the isolated test. The local Node test client has no browser Origin, so it works without adding localhost to production origins. Update origins when the admin is integrated.

Do not copy `.env.example` placeholder secrets into production. The service rejects them at startup. These two secrets will also be needed by the backend integration, never Flutter or React builds.

## 4. Deploy and verify

Deploy the service. Look for `SOCKET_LISTENING` in Render logs. Visit:

```text
https://YOUR-SERVICE.onrender.com/health
```

Expected:

```json
{"status":"ok","service":"easyscrap-socket-server"}
```

Render terminates TLS; use the public `https://` origin with Socket.IO clients, which negotiate secure WebSockets. Free service instances can sleep when idle and need time to start again; warm the health URL first and allow for startup when testing. Reconnects after deploys/restarts are expected. No Render deployment has been performed by this workspace change.

## 5. Automatic online test

See [the local client guide](../../sokcet-client-test/README.md). Set its `.env` to your Render URL and matching secrets, then run `npm test`. Success requires health, authenticated WebSocket connection, authorized publishing and reception of the exact emitted notification ID.

## 6. Postman test

Use the local client as the Socket.IO receiver (`npm run listen`) and import [the HTTP Postman collection](../../sokcet-client-test/postman/Socket-Server.postman_collection.json). The collection checks health and publishes a notification. The terminal must show `notification:new`; an HTTP 202 by itself does not prove reception.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Build cannot find package.json | Render Root Directory matches the repository layout |
| Startup says invalid configuration | All env values set; distinct random secrets; HTTPS exact origins |
| Health works but `SOCKET_UNAUTHORIZED` | Local ticket signing secret matches Render; system clock correct; ticket not expired |
| HTTP 401 publishing | Local/Postman publish secret matches `SOCKET_PUBLISH_SECRET`, not the ticket secret |
| HTTP 400 publishing | Recipient IDs are strings, type allowed, `created_at` ISO timestamp |
| `connected_recipients: 0` | Start listener first; match recipient ID; listener ticket expires after five minutes |
| WebSocket timeout | Correct public URL, no port/path suffix; service awake; network permits WebSockets |
| Browser gets origin rejection | Add its exact HTTPS origin; the Node tester is not a browser |

Start with one Render instance: the current service uses in-memory rooms. Horizontal scaling requires a shared adapter. The internal rate limiter uses direct peer IP, so behind Render's proxy its allowance may be shared; review proxy trust and rate limiting before high-volume production use.

Official references: [Node deployment](https://render.com/docs/deploy-node-express-app), [WebSockets](https://render.com/docs/websocket), [monorepo root directory](https://render.com/docs/monorepo-support), [free service behavior](https://render.com/docs/free).
