# Deploy the complete Socket.IO notification integration

Notifications now use the SQL outbox → authenticated HTTP publish → Socket.IO private user room. Flutter and admin obtain a short-lived ticket from the existing authenticated backend. No signing/publishing secret belongs in Flutter, React, Vite or a public build.

## 1. Update the Render socket service

Deploy the latest `socket-server/` source (Root Directory `socket-server`, build `npm ci --omit=dev`, start `npm start`, health `/health`, Node 24).

Keep the existing two secret values and set:

```dotenv
NODE_ENV=production
HOST=0.0.0.0
CLIENT_ORIGINS=https://YOUR-ADMIN-DOMAIN,http://localhost:5173,http://localhost:5174
SOCKET_TICKET_SECRET=<your existing ticket secret>
SOCKET_PUBLISH_SECRET=<your existing publish secret>
```

Replace `https://YOUR-ADMIN-DOMAIN` with your actual admin site's origin. No trailing slash. Add any other browser origins explicitly. The latest server allows HTTP loopback origins for local development even in production; other production origins require HTTPS. Native Android does not send Origin, but still requires a valid ticket. Redeploy after changing code/environment. Keep one instance until a shared Socket.IO adapter is configured.

## 2. Update backend-api (Vercel or your current API host)

Keep existing DB/JWT/R2 settings. Add these **backend-only** values:

```dotenv
SOCKET_ENABLED=true
SOCKET_URL=https://socket-server-1exs.onrender.com
SOCKET_TICKET_SECRET=<same value as Render>
SOCKET_PUBLISH_SECRET=<same value as Render>
```

Remove the old push-provider variables (`FCM_ENABLED` and `FIREBASE_ADMIN_*`) from the hosting dashboard. They are no longer read. Local backend `.env` and `.env.aiven`, when present, have been updated from the local tester configuration without printing secrets. They are not uploaded by Vercel; set dashboard values yourself and redeploy the backend.

From a trusted terminal using the intended database environment:

```powershell
cd backend-api
npm ci
npm run db:migrate
```

Migration 007 drops only the obsolete `push_deliveries` and `push_devices` transport tables, including their old registration tokens. It retains users, sessions, message records, `mobile_notifications` and `notification_outbox`. Review/back up the target database before applying a migration. Cloud database migration is not performed automatically by these code changes. Migration 006 still provides the R2 file tables and notification outbox for fresh installs; it no longer creates device-token tables.

The authenticated endpoint `POST /api/v1/notifications/socket-ticket` accepts JSON `{}`. Flutter uses its Bearer login token; admin uses its existing HttpOnly session cookie plus trusted browser Origin. Identity/role are derived server-side, not supplied by the client. Response `data` contains `{ticket,url,expires_at}`; tickets expire within five minutes and never outlive the login JWT. Device registration endpoints have been removed.

Events publish only after the business transaction commits. Inactive/ineligible recipients and expired or wrong-audience announcements are rejected before sending. HTTP failures/timeouts retain outbox retries, up to six attempts. Keep a scheduler calling the authenticated `GET /api/v1/internal/notifications/dispatch` endpoint with `Authorization: Bearer <CRON_SECRET>`, or run `npm run notifications:dispatch` locally. No scheduler is provisioned by this change.

An outbox `sent` status means the relay accepted the event. It does not mean a device was connected or a user saw it. Clients reconcile durable history on connection/reconnection. Repeated publishes can happen after crashes/timeouts; clients deduplicate recent notification IDs in memory.

## 3. Update admin-side

Keep only your public `API_URL` setting (including `/api/v1`); no socket secrets or separate socket URL are needed in the frontend. The backend ticket response supplies the relay URL. Remove old `FRONT_FIREBASE_*` hosting variables, then rebuild/redeploy:

```powershell
cd admin-side
npm ci
npm run build
```

After login, the client connects automatically, renews tickets before expiry and retries interrupted connections with fresh authenticated tickets. Open the bell menu to see connection status, reconnect or send yourself a test. Toasts and history refresh work without browser notification permission. The optional browser alert requires permission and an open connected page. A legacy worker registration is unregistered on the next signed-in visit to retire existing installations.

## 4. Rebuild Flutter

```powershell
cd app-side
flutter pub get
flutter build apk --release --dart-define=API_URL=https://YOUR-BACKEND-DOMAIN/api/v1
```

Install `build/app/outputs/flutter-apk/app-release.apk`. Use your public deployed backend URL; the default localhost API URL does not point at your PC from a physical phone. No `google-services.json`, messaging SDK or Google Services Gradle plugin is needed. Maps keep their separate Maps API configuration.

Android and Flutter web connect using a backend-issued ticket, renew it, retry on network loss and fetch current API state after reconnect/resume. Android uses local notifications for events received while the process is alive and permitted; taps reopen Notifications/Buyer Documents through existing routes. Logout disposes the connection; account switching starts with a fresh ticket and duplicate cache.

**Closed/suspended Android apps and closed browser tabs have no reliable socket connection.** Missed records appear after reopening/reconnecting via the persistent API history; this transport does not wake a terminated app to show an OS alert. iOS notification integration remains outside this implementation.

An issued socket ticket can remain valid for up to five minutes after backend logout/password/role changes. Normal clients disconnect immediately on logout and all data operations retain API authorization. Immediate hostile-client ticket revocation would require an additional server session invalidation channel. Short-lived tickets bound this existing limitation; they do not eliminate it.

## 5. Verify deployment

1. Run `npm test` in `sokcet-client-test/` with the Render URL and matching secrets. This tests the relay separately from app login.
2. Log in to admin. Bell menu should show **Real-time notifications connected**. Send a self-test; expect a toast and refreshed notification history.
3. Log in to Android as a household and buyer. Wait for **Real-time updates connected** in Notifications. Send chat between the assigned participants; the recipient gets a live update and Android alert if permitted.
4. Register a new account, submit buyer documents, approve/reject, change pickup status and publish an announcement. Check only intended recipients receive events.
5. Disable/re-enable networking, resume the app, reload admin, switch accounts and log out. Verify reconnection/history and no new events for the old account.

Automated checks cover real MySQL authorization/outbox/retry behavior, backend HTTP publishing, socket authentication/routing/expiry and admin browser event reception through a local real relay. They do not substitute for deployment/physical-phone checks.

## Validation on 2026-10-21

| Check | Result |
| --- | --- |
| Backend tests with local MySQL | 50 passed |
| Flutter tests | 53 passed; one opt-in live API test skipped |
| Socket server HTTP/Socket.IO tests | 6 passed |
| Admin browser tests with a real local relay | 2 passed, including notification event reception |
| Admin production build | Passed |
| Flutter analyzer | No issues found |
| Android debug APK assembly | Passed using the installed NetBeans JDK |
| Existing Render relay online smoke test | Health, ticket authentication, publish and matching event reception passed |
| Flutter Dart Socket.IO package against Render | Authenticated connection and matching event reception passed |

Cloud app/backend redeployment and database migration are still operator steps. No physical Android device delivery has been claimed.

On this Windows workspace, the Flutter build command initially selected a missing Android Studio JBR. Verification used `C:\Program Files\Apache NetBeans\jdk` for the Gradle process only; global Java/Flutter settings were not changed. If your Flutter command has the same JDK error, configure Flutter to use an installed compatible JDK before rebuilding.

## Instant chat and release notification icon fix

Deploy the updated backend first, then rebuild/install Flutter. This fix needs no new environment variable, SQL migration or Socket.IO relay change.

- Sender chat shows a pending `Sending...` bubble immediately, replaces it with the canonical server message after confirmation, and removes it on failure while preserving the compose text.
- The message endpoint now returns HTTP 201 with canonical message data. Recipient socket events include the confirmed message ID, text, sender and timestamp as string fields so the app inserts the message before a full state refresh. Publication remains after DB commit. Dispatch rechecks conversation membership before sending message content.
- Canonical IDs deduplicate live events and snapshots. Pending/live messages survive a stale refresh; failed sends are not presented as delivered.
- Android `res/raw/keep.xml` preserves `ic_notification` in release resource shrinking. The previous local release APK did not contain that named resource, which the alert plugin looks up by name. Rebuilding is required; changing server settings cannot repair an already-installed APK.
- Android alert initialization failures and denied permission are shown separately from socket connection status. Check Notifications for both connection and alert errors.

These changes improve active/connected chat and alerts; they do not wake a terminated Android app.

The updated release APK assembled successfully and its resource table contains `drawable/ic_notification` (verified with Android `aapt2`). The targeted mobile API integration suite passed, including canonical response/event identity and recipient checks. Flutter tests cover immediate pending state, rollback on failed sends, duplicate suppression and preservation across stale refreshes. Physical phone testing still requires backend redeployment and installing this APK.
