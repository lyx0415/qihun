import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { configuredRules, play } from '../src/rules'
import type { Position } from '../src/rules/types'
import type { RoomState, Submission } from '../src/rooms/protocol'

export class RoomError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message) }
}

export async function initialise(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS qihun_rooms (
      code text PRIMARY KEY, red_key text UNIQUE NOT NULL, black_key text,
      rule_version integer NOT NULL, seq integer NOT NULL DEFAULT 0,
      position jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS qihun_room_events (
      room text REFERENCES qihun_rooms(code), seq integer NOT NULL, seat integer NOT NULL,
      action_id uuid NOT NULL, move jsonb NOT NULL, PRIMARY KEY(room, seq), UNIQUE(room, seat, action_id)
    )
  `)
}

export function seatKey(token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw new RoomError(401, '需要有效的座位凭证')
  return createHash('sha256').update(token).digest('hex')
}

type Row = { red_key: string; black_key: string | null; position: Position; rule_version: number; seq: number }

async function locked(client: PoolClient, code: string): Promise<Row> {
  const { rows } = await client.query('SELECT * FROM qihun_rooms WHERE code=$1 FOR UPDATE', [code])
  if (!rows.length) throw new RoomError(404, '未找到房间，请核对邀请码')
  return rows[0]
}

function player(row: Row, key: string): 0 | 1 {
  if (key === row.red_key) return 0
  if (key === row.black_key) return 1
  throw new RoomError(403, '座位凭证与房间不符')
}

export async function roomState(db: Pool | PoolClient, code: string, key: string): Promise<RoomState> {
  const { rows } = await db.query(`
    SELECT code, black_key IS NOT NULL AS ready, rule_version AS "ruleVersion", seq,
      position->'result' AS result, COALESCE((SELECT jsonb_agg(move ORDER BY seq)
        FROM qihun_room_events WHERE room=r.code), '[]') AS moves
    FROM qihun_rooms r WHERE code=$1 AND ($2=red_key OR $2=black_key)`, [code, key])
  if (!rows.length) throw new RoomError(403, '无法访问这个座位')
  return rows[0]
}

async function transaction<T>(pool: Pool, operation: (db: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await operation(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export function createRoom(pool: Pool, key: string) {
  return transaction(pool, async client => {
    // The caller generates its credential before sending. Retrying a lost response returns the same room.
    const code = randomBytes(6).toString('hex').toUpperCase()
    const { rows } = await client.query(`INSERT INTO qihun_rooms(code,red_key,rule_version,position) VALUES ($1,$2,1,$3)
      ON CONFLICT(red_key) DO UPDATE SET red_key=EXCLUDED.red_key RETURNING code`,
    [code, key, configuredRules('xiangqi', undefined, 1).initial()])
    return roomState(client, rows[0].code, key)
  })
}

export function joinRoom(pool: Pool, code: string, key: string) {
  return transaction(pool, async client => {
    const row = await locked(client, code)
    if (key === row.red_key) throw new RoomError(409, '房主已占红方座位')
    if (row.black_key && row.black_key !== key) throw new RoomError(409, '两个座位均已有人')
    if (!row.black_key) await client.query('UPDATE qihun_rooms SET black_key=$1 WHERE code=$2', [key, code])
    return roomState(client, code, key)
  })
}

export function submitMove(pool: Pool, code: string, key: string, action: Submission) {
  return transaction(pool, async client => {
    const row = await locked(client, code)
    const side = player(row, key)
    const prior = await client.query(`SELECT seq, move=$4::jsonb AS identical FROM qihun_room_events
      WHERE room=$1 AND seat=$2 AND action_id=$3`, [code, side, action.id, action.move])
    if (prior.rows.length) {
      if (!prior.rows[0].identical || prior.rows[0].seq !== action.expectedSeq + 1) throw new RoomError(409, '动作编号重复')
      return roomState(client, code, key)
    }
    if (!row.black_key || row.position.result) throw new RoomError(409, '房间尚未开局或已经结算')
    if (row.seq !== action.expectedSeq) throw new RoomError(409, '手数已更新，请同步棋盘')
    const { move } = action
    if ((move.type === 'resign' ? move.side : row.position.turn) !== side) throw new RoomError(403, '该动作不属于你的座位')
    const next = play(configuredRules('xiangqi', undefined, row.rule_version), row.position, move)
    if (row.position === next) throw new RoomError(422, '该着法不符合象棋规则')
    const seq = row.seq + 1
    await client.query('INSERT INTO qihun_room_events(room,seq,seat,action_id,move) VALUES ($1,$2,$3,$4,$5)',
      [code, seq, side, action.id, move])
    await client.query('UPDATE qihun_rooms SET position=$1, seq=$2 WHERE code=$3', [next, seq, code])
    return roomState(client, code, key)
  })
}
