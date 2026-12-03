import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'
import { chromium, expect, type Browser, type Page } from '@playwright/test'
import { configuredRules, replay } from '../../src/rules'
import type { RoomState, Submission } from '../../src/rooms/protocol'

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>(resolve => server.close(() => resolve()))
  return address.port
}

const root = await mkdtemp(join(tmpdir(), 'qihun-room-test-'))
const pgPort = await freePort()
const port = await freePort()
const password = randomBytes(24).toString('hex')
const db = new EmbeddedPostgres({ databaseDir: join(root, 'db'), port: pgPort, user: 'qihun', password,
  persistent: true, authMethod: 'scram-sha-256', autoRehydrateSymlinks: true, initdbFlags: ['--locale=C', '--encoding=UTF8'],
  postgresFlags: ['-h', '127.0.0.1', '-k', root], onLog: () => {} })
const url = 'http://127.0.0.1:' + port
let webUrl = url
let proxy: ChildProcess | undefined
let service: ChildProcess | undefined
let browser: Browser | undefined

async function start() {
  service = spawn(process.execPath, ['room-build/main.mjs'], { stdio: ['ignore','inherit','inherit'], env: { ...process.env,
    PORT: String(port), HOST: '127.0.0.1', DATABASE_URL: 'postgres://qihun:' + password + '@127.0.0.1:' + pgPort + '/postgres' } })
  await expect.poll(async () => {
    assert.equal(service?.exitCode, null, '好友房进程退出')
    return fetch(url + '/api/health').then(r => r.status).catch(() => 0)
  }, { timeout: 10000 }).toBe(200)
}
async function stop(signal: NodeJS.Signals) {
  if (!service || service.exitCode !== null || service.signalCode) return
  const exited = once(service, 'exit')
  service.kill(signal)
  await exited
}
const token = () => randomBytes(32).toString('hex')
function call(path: string, credential: string, method = 'POST', body?: unknown) {
  return fetch(url + '/api/rooms' + path, { method, headers: { Authorization: 'Bearer ' + credential,
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: JSON.stringify(body) })
}
async function state(response: Response): Promise<RoomState> {
  assert.equal(response.status, 200, await response.clone().text())
  return response.json() as Promise<RoomState>
}
async function protocol() {
  const red = token(), black = token()
  const room = await state(await call('', red))
  assert.equal((await state(await call('', red))).code, room.code)
  const path = '/' + room.code
  const move: Submission = { id: randomUUID(), expectedSeq: 0, move: { type: 'play', from: 54, to: 45 } }
  assert.equal((await call(path + '/moves', red, 'POST', move)).status, 409)
  await state(await call(path + '/join', black))
  await state(await call(path + '/join', black))
  assert.equal((await call(path + '/join', token())).status, 409)
  assert.equal((await call(path, token(), 'GET')).status, 403)
  assert.equal((await call(path + '/moves', black, 'POST', move)).status, 403)
  assert.equal((await call(path + '/moves', red, 'POST', { ...move, move: { type: 'play', from: 54, to: 3 } })).status, 422)
  const replies = await Promise.all([1,2].map(() => call(path + '/moves', red, 'POST', move).then(state)))
  assert.deepEqual(replies.map(r => r.seq), [1,1])
  assert.equal((await call(path + '/moves', red, 'POST', { ...move, move: { type: 'resign', side: 0 } })).status, 409)
  const blackMove = { id: randomUUID(), expectedSeq: 1, move: { type: 'play', from: 27, to: 36 } }
  const race = await Promise.all([blackMove, { ...blackMove, id: randomUUID() }].map(a => call(path + '/moves', black, 'POST', a)))
  assert.deepEqual(race.map(r => r.status).sort(), [200,409])
  const end = await state(await call(path + '/moves', red, 'POST', { id: randomUUID(), expectedSeq: 2, move: { type: 'resign', side: 0 } }))
  assert.equal(end.seq, 3)
  assert.deepEqual(replay(configuredRules('xiangqi'), end.moves).at(-1)?.result, end.result)
  assert.equal((await state(await call(path + '/moves', red, 'POST', move))).seq, 3)
  assert.equal((await call(path + '/moves', black, 'POST', { ...blackMove, id: randomUUID(), expectedSeq: 3 })).status, 409)
  console.log('通过：入座、权限、规则校验、并发幂等、陈旧手数和终局复盘')
}
async function play(page: Page, from: number, to: number) {
  await expect(page.getByRole('status')).toHaveText('轮到你走棋')
  await page.locator('[data-cell="' + from + '"]').click()
  await page.locator('[data-cell="' + to + '"]').click()
}
async function browsers() {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE })
  const red = await browser.newPage({ ignoreHTTPSErrors: Boolean(proxy) })
  const black = await browser.newPage({ ignoreHTTPSErrors: Boolean(proxy), viewport: { width: 390, height: 844 }, hasTouch: true })
  await red.goto(webUrl)
  await red.getByRole('navigation').getByRole('button', { name: '好友房' }).click()
  await red.getByRole('button', { name: '创建好友房' }).click()
  await expect(red.getByRole('status')).toHaveText('等待好友加入')
  const code = await red.locator('.page-title p strong').innerText()
  await black.goto(webUrl + '/#rooms')
  await black.getByLabel('好友邀请码').fill(code)
  await black.getByRole('button', { name: '加入房间' }).click()
  // Lose the response after PostgreSQL commits, then reload before the acknowledgement can be used.
  let committed!: () => void
  const lostAck = new Promise<void>(resolve => { committed = resolve })
  await red.route('**/moves', async route => {
    const response = await route.fetch()
    assert.equal(response.status(), 200)
    await route.abort()
    committed()
  }, { times: 1 })
  await play(red, 54, 45)
  await lostAck
  await red.reload()
  await expect(red.getByText('已确认 1 步')).toBeVisible()
  await expect(black.getByText('已确认 1 步')).toBeVisible()
  await red.context().setOffline(true)
  await expect(red.getByRole('status')).toContainText('连接中')
  await play(black, 27, 36)
  await expect(black.getByText('已确认 2 步')).toBeVisible()
  await red.context().setOffline(false)
  await expect(red.getByText('已确认 2 步')).toBeVisible()
  // Crash the service with two connected players, then restart both processes on the same database files.
  if (proxy) assert.ok(red.url().startsWith('https://'))
  await stop('SIGKILL')
  await expect(red.getByRole('status')).toContainText('连接中')
  await db.stop()
  await db.start()
  await start()
  await black.reload()
  await expect(black.getByText('已确认 2 步')).toBeVisible()
  await play(red, 56, 47)
  await expect(black.getByText('已确认 3 步')).toBeVisible()
  await black.getByRole('button', { name: '认输', exact: true }).click()
  await black.getByRole('button', { name: '认输并结算' }).click()
  await expect(red.getByText('已确认 4 步')).toBeVisible()
  await expect(black.getByText('已确认 4 步')).toBeVisible()
  const board = (page: Page) => page.locator('.board .cell').allTextContents()
  const redBoard = await board(red)
  assert.equal(redBoard.length, 90)
  assert.deepEqual(redBoard, (await board(black)).reverse())
  for (const page of [red, black]) {
    await expect(page.getByRole('status')).toContainText('红方获胜')
    await expect(page.getByText('已确认 4 步')).toBeVisible()
    await page.getByRole('button', { name: '第一步' }).click()
    await expect(page.getByLabel('复盘进度')).toHaveValue('0')
    await page.getByRole('button', { name: '最后一步' }).click()
    await expect(page.getByLabel('复盘进度')).toHaveValue('4')
  }
  console.log('通过：桌面与手机视口独立玩家、断网补步、服务与数据库重启、刷新续局、结算与双端回放')
}
async function tlsProxy(binary: string) {
  const proxyPort = await freePort()
  // Use the deployment reverse proxy directive, with a private test CA and unprivileged local port.
  const deployment = await readFile('deploy/Caddyfile', 'utf8')
  const config = '{ admin off\n local_certs\n skip_install_trust\n auto_https disable_redirects\n}\n' + deployment
  const path = join(root, 'Caddyfile')
  await writeFile(path, config)
  proxy = spawn(binary, ['run', '--config', path, '--adapter', 'caddyfile'], {
    env: { ...process.env, XDG_DATA_HOME: root, XDG_CONFIG_HOME: root, ROOM_DOMAIN: 'localhost:' + proxyPort, ROOM_UPSTREAM: '127.0.0.1:' + port },
    stdio: ['ignore','ignore','inherit'],
  })
  webUrl = 'https://localhost:' + proxyPort
  await expect.poll(async () => {
    // TCP readiness only. The browsers exercise the complete TLS and WSS handshakes.
    const { connect } = await import('node:net')
    return new Promise<boolean>(resolve => {
      const socket = connect(proxyPort, '127.0.0.1', () => { socket.end(); resolve(true) })
      socket.on('error', () => resolve(false))
    })
  }).toBe(true)
}

async function concurrentRooms() {
  const samples: number[] = []
  await Promise.all(Array.from({ length: 8 }, async () => {
    const red = token(), black = token()
    const room = await state(await call('', red))
    const path = '/' + room.code
    await state(await call(path + '/join', black))
    for (const [i, [from,to]] of [[54,45],[27,36],[56,47],[29,38]].entries()) {
      const started = performance.now()
      const next = await state(await call(path + '/moves', i % 2 ? black : red, 'POST',
        { expectedSeq: i, id: randomUUID(), move: { type: 'play', from, to } }))
      samples.push(performance.now() - started)
      assert.equal(next.code, room.code)
      assert.equal(next.seq, i + 1)
    }
  }))
  samples.sort((a,b) => a-b)
  console.log('本机回环：8 房间并行，32 次 HTTP 走子，确认延迟 p95', Math.ceil(samples[Math.ceil(samples.length * .95) - 1]), 'ms')
}

try {
  await db.initialise()
  await db.start()
  await start()
  await protocol()
  await concurrentRooms()
  if (process.env.CADDY_BIN) await tlsProxy(process.env.CADDY_BIN)
  await browsers()
} finally {
  await browser?.close()
  if (proxy && proxy.exitCode === null && !proxy.signalCode) {
    const exited = once(proxy, 'exit'); proxy.kill('SIGTERM'); await exited
  }
  await stop('SIGTERM')
  await db.stop()
  await rm(root, { recursive: true, force: true })
}
