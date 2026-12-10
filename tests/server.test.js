import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { io as connect } from 'socket.io-client'
import { createSocketServer } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { verifyTicket } from '../src/auth.js'

const config = readConfig({
  NODE_ENV: 'test', CLIENT_ORIGINS: 'http://localhost:5173',
  SOCKET_TICKET_SECRET: 'test-ticket-secret-'.repeat(3),
  SOCKET_PUBLISH_SECRET: 'test-publish-secret-'.repeat(3),
})
function ticket(user = '1', role = 'household', overrides = {}, secret = config.SOCKET_TICKET_SECRET) {
  const now = Math.floor(Date.now() / 1000)
  return jwt.sign({ sub: user, role, session_id: randomUUID(), jti: randomUUID(),
    iat: now, exp: now + 300, iss: 'easyscrap-api', aud: 'easyscrap-socket', ...overrides },
  secret, { algorithm: 'HS256' })
}
async function setup(t) {
  const server = createSocketServer(config)
  await new Promise(resolve => server.httpServer.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.httpServer.address().port}`
}
function open(t, url, auth, options = {}) {
  const socket = connect(url, { auth, reconnection: false, forceNew: true, ...options })
  t.after(() => socket.disconnect())
  return socket
}
function event(socket, name) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out: ${name}`)), 3000)
    socket.once(name, value => { clearTimeout(timeout); resolve(value) })
  })
}
const notice = {
  id: 'notice-123', recipient_ids: ['1'], type: 'message',
  title: 'New pickup message', body: 'You have a new message about your pickup.',
  data: { pickup_id: '7', screen: 'messages' }, created_at: '2026-10-21T00:00:00.000Z',
}
async function publish(url, body = notice, key = config.SOCKET_PUBLISH_SECRET) {
  return fetch(`${url}/internal/notifications`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
}

test('configuration rejects placeholder/shared secrets and wildcard origins', () => {
  assert.throws(() => readConfig({ ...config, CLIENT_ORIGINS: '*' }))
  assert.throws(() => readConfig({ ...config, SOCKET_PUBLISH_SECRET: config.SOCKET_TICKET_SECRET }))
  assert.ok(readConfig({ ...config, NODE_ENV: 'production' }))
  assert.throws(() => readConfig({ ...config, NODE_ENV: 'production', CLIENT_ORIGINS: 'http://admin.example.com' }))
})

test('tickets reject wrong issuer, audience, signature, role, expiry and lifetime', () => {
  assert.equal(verifyTicket(ticket(), config.SOCKET_TICKET_SECRET).sub, '1')
  for (const overrides of [{ iss: 'other' }, { aud: 'easyscrap-mobile' },
    { exp: 1 }, { exp: Math.floor(Date.now() / 1000) + 600 },
    { role: 'superadmin' }, { sub: 'user:2' }, { iat: Math.floor(Date.now() / 1000) + 30 }]) {
    assert.throws(() => verifyTicket(ticket('1', 'household', overrides), config.SOCKET_TICKET_SECRET))
  }
  assert.throws(() => verifyTicket(ticket('1', 'household', {}, 'wrong-secret'), config.SOCKET_TICKET_SECRET))
})

test('missing tickets and disallowed browser WebSocket origins cannot connect', async t => {
  const url = await setup(t)
  const missing = open(t, url, {})
  assert.equal((await event(missing, 'connect_error')).data.code, 'SOCKET_UNAUTHORIZED')
  const blocked = open(t, url, { ticket: ticket() }, {
    transports: ['websocket'], extraHeaders: { Origin: 'https://untrusted.example' },
  })
  assert.ok(await event(blocked, 'connect_error'))
})

test('private user routing reaches all own devices and excludes other users/admins', async t => {
  const url = await setup(t)
  const first = open(t, url, { ticket: ticket(), user_id: '2' })
  const second = open(t, url, { ticket: ticket() }, { transports: ['websocket'] })
  const other = open(t, url, { ticket: ticket('2', 'buyer') })
  const admin = open(t, url, { ticket: ticket('3', 'admin') })
  const ready = await Promise.all([first, second, other, admin].map(s => event(s, 'session:ready')))
  assert.equal(ready[0].user_id, '1')
  const unexpected = []
  other.on('notification:new', n => unexpected.push(n))
  admin.on('notification:new', n => unexpected.push(n))
  // Unsupported client commands cannot subscribe or publish.
  other.emit('join', 'user:1')
  other.emit('notification:new', notice)
  const received = [event(first, 'notification:new'), event(second, 'notification:new')]
  const response = await publish(url)
  assert.equal(response.status, 202)
  assert.equal((await response.json()).connected_recipients, 2)
  for (const n of await Promise.all(received)) {
    assert.equal(n.id, notice.id)
    assert.equal(n.data.pickup_id, '7')
    assert.equal(n.recipient_ids, undefined)
  }
  // A round trip to another recipient establishes a delivery barrier.
  const own = event(other, 'notification:new')
  await publish(url, { ...notice, recipient_ids: ['2'] })
  await own
  assert.equal(unexpected.length, 1)
  const adminNotice = event(admin, 'notification:new')
  await publish(url, { ...notice, type: 'account', recipient_ids: ['3'] })
  assert.equal((await adminNotice).type, 'account')
})

test('internal publishing requires a secret and validates payload; offline is explicit', async t => {
  const url = await setup(t)
  assert.equal((await fetch(`${url}/health`)).status, 200)
  assert.equal((await publish(url, notice, 'bad-key')).status, 401)
  for (const invalid of [{ ...notice, recipient_ids: [] }, { ...notice, recipient_ids: ['*'] },
    { ...notice, type: 'unknown' }, { ...notice, extra: true }, { ...notice, created_at: 'yesterday' }]) {
    assert.equal((await publish(url, invalid)).status, 400)
  }
  assert.deepEqual(await (await publish(url)).json(), { accepted: true, connected_recipients: 0 })
  const malformed = await fetch(`${url}/internal/notifications`, {
    method: 'POST', headers: { authorization: `Bearer ${config.SOCKET_PUBLISH_SECRET}`, 'content-type': 'application/json' }, body: '{',
  })
  assert.equal(malformed.status, 400)
})

test('a connected socket is disconnected when its ticket expires', async t => {
  const url = await setup(t)
  const socket = open(t, url, { ticket: ticket('1', 'household', { exp: Math.floor(Date.now() / 1000) + 2 }) })
  await event(socket, 'session:ready')
  const expired = event(socket, 'session:expired')
  const disconnected = event(socket, 'disconnect')
  assert.equal((await expired).code, 'SOCKET_TICKET_EXPIRED')
  assert.equal(await disconnected, 'io server disconnect')
})
