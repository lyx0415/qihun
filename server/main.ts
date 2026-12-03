import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import cors from '@fastify/cors'
import limit from '@fastify/rate-limit'
import files from '@fastify/static'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import type { WebSocket } from 'ws'
import { createRoom, initialise, joinRoom, RoomError, roomState, seatKey, submitMove } from './rooms'
import type { RoomState, Submission } from '../src/rooms/protocol'

const cell = { type: 'integer', minimum: 0, maximum: 89 }
const actionSchema = {
  type: 'object', required: ['id', 'expectedSeq', 'move'], additionalProperties: false,
  properties: {
    id: { type: 'string', format: 'uuid' }, expectedSeq: { type: 'integer', minimum: 0 },
    move: { oneOf: [
      { type: 'object', required: ['type','from','to'], additionalProperties: false, properties: { type: { const: 'play' }, from: cell, to: cell } },
      { type: 'object', required: ['type','side'], additionalProperties: false, properties: { type: { const: 'resign' }, side: { enum: [0,1] } } },
    ] },
  },
}
const roomParams = { type: 'object', required: ['code'], properties: { code: { type: 'string', pattern: '^[A-F0-9]{12}$' } } }
type RoomRoute = { Params: { code: string } }

export async function roomServer(databaseUrl: string) {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 })
  const app = Fastify({ trustProxy: process.env.ROOM_BEHIND_PROXY === '1' ? (_address, hop) => hop === 0 : false, bodyLimit: 4096, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } })
  pool.on('error', error => console.error('PostgreSQL idle connection:', error.message))
  const clients = new Map<string, Set<WebSocket>>()
  try {
    await initialise(pool)
    await app.register(limit, { global: false })
    await app.register(cors, { origin: (process.env.ROOM_CLIENT_ORIGINS ?? '').split(',').filter(Boolean), allowedHeaders: ['Authorization','Content-Type'] })
    await app.register(websocket, { options: { maxPayload: 1024 } })
    await app.register(files, { root: resolve('dist') })
  } catch (error) { await pool.end(); throw error }
  function auth(header?: string) { return seatKey(header?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]) }
  function broadcast(room: RoomState) {
    for (const ws of clients.get(room.code) ?? []) {
      if (ws.bufferedAmount > 512 * 1024) ws.terminate()
      else if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(room))
    }
    return room
  }
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const status = error.statusCode ?? 500
    reply.code(status).send({ error: error instanceof RoomError ? error.message : status >= 500 ? '服务暂时不可用' : '请求格式错误或过于频繁' })
  })
  app.get('/api/health', async () => { await pool.query('SELECT 1'); return { ok: true } })
  const admission = { rateLimit: { max: 60, timeWindow: '1 minute' } }
  app.post('/api/rooms', { config: admission }, async request => createRoom(pool, auth(request.headers.authorization)))
  app.post<RoomRoute>('/api/rooms/:code/join', { config: admission, schema: { params: roomParams } },
    async request => broadcast(await joinRoom(pool, request.params.code, auth(request.headers.authorization))))
  app.get<RoomRoute>('/api/rooms/:code', { schema: { params: roomParams } },
    async (request, reply) => { reply.header('Cache-Control', 'no-store'); return roomState(pool, request.params.code, auth(request.headers.authorization)) })
  app.post<RoomRoute & { Body: Submission }>('/api/rooms/:code/moves', { config: { rateLimit: { max: 180, timeWindow: '1 minute' } },
    schema: { params: roomParams, body: actionSchema } }, async request =>
    broadcast(await submitMove(pool, request.params.code, auth(request.headers.authorization), request.body)))
  app.get<RoomRoute>('/api/rooms/:code/live', { websocket: true, config: admission, schema: { params: roomParams } }, (ws, request) => {
    const code = request.params.code
    const timeout = setTimeout(() => ws.close(1008), 5000)
    let heartbeat: ReturnType<typeof setInterval> | undefined
    ws.once('message', async raw => {
      try {
        const key = seatKey(raw.toString())
        await roomState(pool, code, key)
        if (ws.readyState !== ws.OPEN) return
        const group = clients.get(code) ?? new Set<WebSocket>()
        clients.set(code, group)
        group.add(ws)
        clearTimeout(timeout)
        let alive = true
        ws.on('pong', () => { alive = true })
        heartbeat = setInterval(() => {
          if (!alive) { ws.terminate(); return }
          alive = false
          ws.ping()
          ws.send('heartbeat')
        }, 20000)
        // Subscribe before the final read so a concurrent commit is never missed.
        const state = await roomState(pool, code, key)
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(state))
      } catch (error) { ws.close(error instanceof RoomError ? 1008 : 1013) }
    })
    ws.on('close', () => {
      clearTimeout(timeout)
      clearInterval(heartbeat)
      const group = clients.get(code)
      group?.delete(ws)
      if (!group?.size) clients.delete(code)
    })
  })
  app.addHook('preClose', async () => { for (const group of clients.values()) for (const ws of group) ws.terminate() })
  app.addHook('onClose', async () => { await pool.end() })
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.env.DATABASE_URL) throw new Error('请配置 DATABASE_URL')
  const app = await roomServer(process.env.DATABASE_URL)
  console.log('棋魂好友房', await app.listen({ port: Number(process.env.PORT ?? 4174), host: process.env.HOST ?? '127.0.0.1' }))
  for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal, () => { void app.close() })
}
