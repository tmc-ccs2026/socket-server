import jwt from 'jsonwebtoken'
import { z } from 'zod'

export const TICKET_ISSUER = 'easyscrap-api'
export const TICKET_AUDIENCE = 'easyscrap-socket'
export const MAX_TICKET_SECONDS = 300
const claimsSchema = z.object({
  sub: z.string().regex(/^[1-9]\d{0,19}$/),
  role: z.enum(['admin', 'household', 'buyer']),
  session_id: z.string().min(1).max(200),
  jti: z.string().min(1).max(200),
  iat: z.number().int(),
  exp: z.number().int(),
})

export function verifyTicket(ticket, secret) {
  if (typeof ticket !== 'string' || ticket.length > 4096) throw new Error('Invalid ticket')
  const claims = claimsSchema.parse(jwt.verify(ticket, secret, {
    algorithms: ['HS256'], issuer: TICKET_ISSUER, audience: TICKET_AUDIENCE,
  }))
  const now = Math.floor(Date.now() / 1000)
  if (claims.iat > now || claims.exp <= claims.iat || claims.exp - claims.iat > MAX_TICKET_SECONDS) {
    throw new Error('Invalid ticket lifetime')
  }
  return claims
}

export const userRoom = id => `user:${id}`
