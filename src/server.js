import { readConfig } from './config.js'
import { createSocketServer } from './app.js'

const config = readConfig()
const service = createSocketServer(config)
service.httpServer.listen(config.PORT, config.HOST, () => {
  console.info(JSON.stringify({ code: 'SOCKET_LISTENING', host: config.HOST, port: config.PORT }))
})
service.httpServer.on('error', error => {
  console.error(JSON.stringify({ code: 'SOCKET_LISTEN_FAILED', reason: error.code }))
  process.exitCode = 1
})
let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  const timeout = setTimeout(() => process.exit(1), 10000)
  timeout.unref()
  await service.close()
  clearTimeout(timeout)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
