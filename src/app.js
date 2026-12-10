import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import express from 'express'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { Server } from 'socket.io'
import { z } from 'zod'
import { userRoom, verifyTicket } from './auth.js'

const id = z.string().regex(/^[1-9]\d{0,19}$/)
const noticeSchema = z.object({
  // Stable ID from the backend outbox; clients use this to deduplicate retries.
  id: z.string().min(1).max(100),
  recipient_ids: z.array(id).min(1).max(100),
  type: z.enum(['message', 'pickup', 'verification', 'announcement', 'account', 'test']),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(2000),
  data: z.record(z.string().max(100), z.string().max(2000)).default({}),
  created_at: z.iso.datetime(),
}).strict()

export function createSocketServer(config, logger = console) {
  const app = express()
  app.disable('x-powered-by')
  app.use(helmet())
  const httpServer = createServer(app)
  const io = new Server(httpServer, {
    serveClient: false,
    maxHttpBufferSize: 16384,
    cors: { origin: config.origins, methods: ['GET', 'POST'] },
    // CORS alone does not protect WebSocket upgrades. Native Flutter has no Origin.
    allowRequest: (req, done) => done(null,
      !req.headers.origin || config.origins.includes(req.headers.origin)),
  })

  io.use((socket, next) => {
    try {
      socket.data.identity = verifyTicket(socket.handshake.auth?.ticket, config.SOCKET_TICKET_SECRET)
      next()
    } catch {
      const error = new Error('A valid socket ticket is required.')
      error.data = { code: 'SOCKET_UNAUTHORIZED' }
      next(error)
    }
  })
  io.on('connection', socket => {
    const identity = socket.data.identity
    // Never accept a client-supplied user ID or room subscription.
    socket.join(userRoom(identity.sub))
    const expiry = setTimeout(() => {
      socket.emit('session:expired', { code: 'SOCKET_TICKET_EXPIRED' })
      socket.disconnect(true)
    }, Math.max(1, identity.exp * 1000 - Date.now()))
    expiry.unref()
    socket.on('disconnect', () => clearTimeout(expiry))
    socket.emit('session:ready', {
      user_id: identity.sub, role: identity.role,
      expires_at: new Date(identity.exp * 1000).toISOString(),
    })
  })

  app.get('/health', (req, res) => res.json({ status: 'ok', service: 'easyscrap-socket-server' }))
  app.use('/internal', rateLimit({
    windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false,
  }))
  app.use('/internal', (req, res, next) => {
    const expected = Buffer.from(`Bearer ${config.SOCKET_PUBLISH_SECRET}`)
    const actual = Buffer.from(req.get('authorization') || '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return res.status(401).json({ error: 'Unauthorized' })
    }
    next()
  })
  app.post('/internal/notifications', express.json({ limit: '32kb' }), (req, res) => {
    const parsed = noticeSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid notification payload' })
    const { recipient_ids, ...notification } = parsed.data
    const rooms = [...new Set(recipient_ids)].map(userRoom)
    // Expiry can pass before its timer executes under load; exclude expired sockets.
    let connections = 0
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.identity.exp * 1000 <= Date.now()) {
        socket.disconnect(true)
      } else if (rooms.some(room => socket.rooms.has(room))) {
        connections++
      }
    }
    io.to(rooms).emit('notification:new', notification)
    // This is an emit count, not a client acknowledgement or delivery guarantee.
    res.status(202).json({ accepted: true, connected_recipients: connections })
  })
  app.use((req, res) => res.status(404).json({ error: 'Not found' }))
  app.use((error, req, res, next) => {
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' })
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' })
    logger.error({ code: 'SOCKET_HTTP_ERROR' })
    res.status(500).json({ error: 'Internal server error' })
  })

  return { app, httpServer, io, close: () => new Promise(resolve => io.close(resolve)) }
}
