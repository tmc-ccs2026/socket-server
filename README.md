# EasyScrap Socket.IO server

Standalone Node 24 service for Flutter and React admin real-time notifications. The backend retains notification history/outbox and publishes authorized events after commit. Clients authenticate using five-minute tickets issued by backend-api, join only their own private room, and refresh missed history on reconnect.

**Start here:** [complete Render/backend/admin/Flutter deployment steps](docs/APP-INTEGRATION.md). Initial Render setup: [RENDER.md](docs/RENDER.md). Local online tester and Postman collection: [sokcet-client-test](../sokcet-client-test/README.md).

## Run locally

```powershell
cd socket-server
npm ci
Copy-Item .env.example .env
# Generate two different secrets and configure .env before starting:
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npm run dev
```

Health: `http://localhost:4001/health`. Run `npm test` for real HTTP/Socket.IO integration tests; `npm start` starts without the watcher. Host supports Render's assigned `PORT`. Keep `SOCKET_TICKET_SECRET` and `SOCKET_PUBLISH_SECRET` different; share them only with backend-api and trusted local operator tools.

## Browser origins

`CLIENT_ORIGINS` is an exact comma-separated allowlist, without paths or trailing slashes. Production remote origins require HTTPS; explicit HTTP loopback origins (`localhost`/`127.0.0.1`) are allowed for local development. Both polling and WebSocket check browser Origin. Native Flutter may omit Origin but must still authenticate.

## Socket protocol

Connect with Socket.IO v4 `auth: { ticket }`. Flutter uses `transports: ['websocket']`. Obtain `{ticket,url,expires_at}` from authenticated `POST /api/v1/notifications/socket-ticket` on backend-api, sending JSON `{}`. A normal login JWT is not a socket ticket.

The server verifies HS256, issuer `easyscrap-api`, audience `easyscrap-socket`, numeric-string subject, role (`admin`, `household`, `buyer`), session ID, JWT ID and a lifetime of at most 300 seconds. Tickets never outlive the login token. User IDs and rooms cannot be chosen by clients.

Events:

- `session:ready`: `{user_id,role,expires_at}`.
- `notification:new`: `{id,type,title,body,data,created_at}`.
- `session:expired`: `{code:'SOCKET_TICKET_EXPIRED'}`, followed by disconnect.
- `connect_error` carries `data.code='SOCKET_UNAUTHORIZED'` for invalid tickets.

Clients renew tickets before expiry. After server disconnect/expiry they fetch a fresh authenticated ticket and explicitly reconnect. Multiple tabs/devices work; logout disposes the connection. Already-issued tickets can remain valid up to five minutes after backend session revocation. See the integration guide for this bounded revocation limitation.

## Backend-only publishing

```http
POST /internal/notifications
Authorization: Bearer <SOCKET_PUBLISH_SECRET>
Content-Type: application/json

{
  "id": "notice-123",
  "recipient_ids": ["12", "34"],
  "type": "message",
  "title": "New pickup message",
  "body": "You have a new message about your pickup.",
  "data": {"pickup_id":"7","screen":"messages"},
  "created_at": "2026-10-21T00:00:00.000Z"
}
```

Allowed types: `message`, `pickup`, `verification`, `announcement`, `account`, `test`. Up to 100 string recipient IDs, a string-to-string data map and a 32 KB HTTP body. The backend chooses recipients using business authorization. The service has no client publish/chat-write/room-join API.

HTTP 202 returns `{accepted:true,connected_recipients:N}`. N counts sockets, not unique people; zero means offline recipients. Acceptance is not a client acknowledgement or proof a user saw it. Stable outbox IDs let clients deduplicate retries. The relay stores no offline events; persistent SQL/API history is authoritative.

## Operations and limitations

Deploy one always-running Node instance behind HTTPS/WSS with WebSocket upgrades supported. Multiple instances require a shared adapter and sticky sessions if using polling. The internal rate limiter uses direct peer IP, which may be shared behind a proxy; configure trusted proxies only for your deployment topology. SIGTERM/SIGINT closes connections gracefully. Logs omit tickets, secrets and notification contents.

Socket connections do not reliably wake terminated/suspended Android apps or closed browser tabs. Reopening/reconnecting fetches missed history. Browser alerts require an open page and permission; Android local alerts require an active process and permission.

References: [authentication](https://socket.io/docs/v4/middlewares/), [delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/), [origin checks](https://socket.io/docs/v4/handling-cors/).
