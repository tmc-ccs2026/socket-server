import { z } from 'zod'

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  CLIENT_ORIGINS: z.string().min(1),
  SOCKET_TICKET_SECRET: z.string().min(32),
  SOCKET_PUBLISH_SECRET: z.string().min(32),
})

export function readConfig(source = process.env) {
  const parsed = schema.safeParse(source)
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${parsed.error.issues.map(i => i.path.join('.')).join(', ')}`)
  }
  const config = parsed.data
  if (config.SOCKET_TICKET_SECRET === config.SOCKET_PUBLISH_SECRET ||
      [config.SOCKET_TICKET_SECRET, config.SOCKET_PUBLISH_SECRET].some(s => s.startsWith('replace-with-'))) {
    throw new Error('Configure two different random socket secrets; example values are not allowed.')
  }
  const origins = config.CLIENT_ORIGINS.split(',').map(s => s.trim())
  for (const origin of origins) {
    let url
    try { url = new URL(origin) } catch { throw new Error('Invalid CLIENT_ORIGINS') }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin ||
        (config.NODE_ENV === 'production' && url.protocol !== 'https:' && !local)) {
      throw new Error('CLIENT_ORIGINS must contain exact HTTPS origins (HTTP loopback is allowed for local development).')
    }
  }
  return { ...config, origins }
}
