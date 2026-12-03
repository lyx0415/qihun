import { cardRules, names } from './cards/rules'
import type { CardAction, CardMatch } from './cards/rules'
import { configuredRules, play, rules } from './rules'
import type { GameId, Move } from './rules/types'
import type { Completed, Match, Profile } from './store'

type Entry = { kind: 'board'; match: Match } | { kind: 'finishedBoard'; match: Completed }
  | { kind: 'cards' | 'finishedCards'; match: CardMatch }

export type Backup = { name: string; entries: Entry[] }

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const oneOf = (value: unknown, ...choices: unknown[]) => choices.includes(value)
const seat = (value: unknown, count: number) => Number.isInteger(value) && Number(value) >= 0 && Number(value) < count
const point = (value: unknown) => Number.isInteger(value) && Number(value) >= 0

function validateBoardOptions(raw: Record<string, unknown>) {
  const grid = raw.gridOptions
  if (grid !== undefined) {
    check(object(grid), '棋盘配置无效')
    const valid = raw.game === 'go' && oneOf(grid.size, 9, 13, 19) && oneOf(grid.komi, 0.5, 5.5, 7.5)
      && oneOf(grid.handicap, 0, 2, 3, 4) && typeof grid.review === 'boolean'
      || raw.game === 'gomoku' && oneOf(grid.size, 11, 15, 19) && typeof grid.exactFive === 'boolean'
      || raw.game === 'xiangqi' && oneOf(grid.handicapPiece, 'horse', 'cannon', 'rook', 'twoHorses')
    check(valid, '棋盘配置与玩法不符')
  }
  const flight = raw.flightOptions
  if (flight !== undefined) {
    check(raw.game === 'flight' && object(flight) && oneOf(flight.players, 2, 3, 4) && oneOf(flight.fleet, 2, 4)
      && oneOf(flight.takeoff, 'six', 'one-or-six') && oneOf(flight.overshoot, 'bounce', 'exact')
      && typeof flight.colorJump === 'boolean', '飞行棋配置无效')
  }
  return object(flight) ? Number(flight.players) : 2
}

function validMove(move: unknown, seats: number): move is Move {
  if (!object(move)) return false
  switch (move.type) {
    case 'play': return point(move.to) && (move.from === undefined || point(move.from))
      && (move.promotion === undefined || oneOf(move.promotion, 'q', 'r', 'b', 'n'))
    case 'draw': case 'resign': return seat(move.side, seats)
    case 'roll': return oneOf(move.die, 1, 2, 3, 4, 5, 6)
    case 'markDead': return point(move.to)
    default: return oneOf(move.type, 'pass', 'resumePlay', 'confirmScore')
  }
}

function boardEntry(raw: Record<string, unknown>, finished: boolean): Entry {
  check(typeof raw.game === 'string' && Object.hasOwn(rules, raw.game), '未知棋种')
  const seats = validateBoardOptions(raw)
  check(typeof raw.variant === 'string' && date(raw.started) && oneOf(raw.mode, 'ai', 'local')
    && oneOf(raw.level, 'novice', 'medium', 'advanced') && seat(raw.human, seats)
    && (raw.handicap === undefined || seat(raw.handicap, 2)) && Array.isArray(raw.moves), '棋局信息不完整')
  const match = raw as unknown as Match
  const game = configuredRules(raw.game as GameId, match.gridOptions, match.ruleVersion)
  let state = game.initial(match.id, match.handicap, match.flightOptions)
  for (const [index, move] of raw.moves.entries()) {
    check(validMove(move, seats), '第 ' + (index + 1) + ' 步格式错误')
    const next = play(game, state, move)
    check(next !== state, '第 ' + (index + 1) + ' 步无法重放')
    state = next
  }
  if (finished) {
    check(state.result && date(raw.ended) && object(raw.result) && raw.result.winner === state.result.winner
      && raw.result.reason === state.result.reason, '棋局结算与回放不符')
    return { kind: 'finishedBoard', match: { ...match, ruleVersion: match.ruleVersion ?? 1, ended: raw.ended as string, result: state.result } }
  }
  check(!state.result && raw.result === undefined && raw.ended === undefined, '已结束棋局出现在续局中')
  return { kind: 'board', match: { ...match, ruleVersion: match.ruleVersion ?? 1 } }
}

function validCardAction(value: unknown): value is CardAction {
  return object(value) && (value.type === 'pass' || value.type === 'bid' && oneOf(value.value, 0, 1, 2, 3)
    || value.type === 'play' && Array.isArray(value.cards) && value.cards.every(point))
}

function cardEntry(raw: Record<string, unknown>, finished: boolean): Entry {
  const options = raw.options
  check(object(options) && typeof options.game === 'string' && Object.hasOwn(names, options.game)
    && typeof options.mustBeat === 'boolean' && oneOf(options.deckSize, undefined, 15, 16)
    && oneOf(options.level, undefined, 'beginner', 'standard', 'challenge'), '牌桌配置无效')
  check(typeof raw.seed === 'string' && typeof raw.rules === 'string' && oneOf(raw.mode, 'solo', 'local')
    && (raw.started === undefined || date(raw.started)) && (raw.ended === undefined || date(raw.ended))
    && Array.isArray(raw.actions), '牌局信息不完整')
  const match = raw as unknown as CardMatch
  const engine = cardRules(match.ruleVersion)
  let table = engine.deal(match.options, match.seed)
  for (const [index, action] of raw.actions.entries()) {
    check(validCardAction(action), '第 ' + (index + 1) + ' 步格式错误')
    const next = engine.advance(table, action)
    check(next !== table, '第 ' + (index + 1) + ' 步无法重放')
    table = next
  }
  check(Boolean(table.result) === finished, '牌局状态与回放不符')
  if (raw.result !== undefined) {
    const result = table.result
    check(result && object(raw.result) && raw.result.winner === result.winner && raw.result.label === result.label
      && JSON.stringify(raw.result.scores) === JSON.stringify(result.scores), '牌局计分与回放不符')
  }
  check(finished || raw.ended === undefined, '续局带有结束时间')
  return { kind: finished ? 'finishedCards' : 'cards', match: { ...match, ruleVersion: match.ruleVersion ?? 1, result: table.result } }
}

export function readBackup(text: string): Backup {
  const data: unknown = JSON.parse(text)
  check(object(data) && oneOf(data.version, 1, 2) && typeof data.name === 'string'
    && object(data.active) && Array.isArray(data.history), '无法识别棋魂对局备份格式')
  const entries: Entry[] = []
  function add(raw: unknown, cards: boolean, finished: boolean, slot?: string) {
    check(object(raw) && typeof raw.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(raw.id), '对局编号无效')
    try {
      check(raw.ruleVersion === undefined || Number.isInteger(raw.ruleVersion), '规则版本无效')
      const entry = cards ? cardEntry(raw, finished) : boardEntry(raw, finished)
      const game = entry.kind === 'board' || entry.kind === 'finishedBoard' ? entry.match.game : entry.match.options.game
      check(slot === undefined || slot === game, '续局位置与玩法不一致')
      entries.push(entry)
    } catch (error) {
      throw new Error('对局 ' + raw.id + '：' + (error instanceof Error ? error.message : '记录无效'))
    }
  }
  for (const [game, match] of Object.entries(data.active)) add(match, false, false, game)
  for (const match of data.history) add(match, false, true)
  check(data.cards === undefined || object(data.cards), '牌局列表无效')
  for (const [game, match] of Object.entries(data.cards ?? {})) add(match, true, false, game)
  check(data.cardHistory === undefined || Array.isArray(data.cardHistory), '牌局历史无效')
  for (const match of data.cardHistory ?? []) add(match, true, true)
  return { name: data.name, entries }
}

// Re-run this merge against the transaction's current profile when the player confirms.
export function mergeBackup(profile: Profile, backup: Backup) {
  const ids = new Set([...Object.values(profile.active), ...profile.history,
    ...Object.values(profile.cards ?? {}), ...(profile.cardHistory ?? [])].map(match => match.id))
  const active = { ...profile.active }, cards = { ...profile.cards }
  const history: Completed[] = [], cardHistory: CardMatch[] = []
  let added = 0, duplicate = 0, occupied = 0
  for (const entry of backup.entries) {
    if (ids.has(entry.match.id)) { duplicate++; continue }
    if (entry.kind === 'board') {
      if (active[entry.match.game]) { occupied++; continue }
      active[entry.match.game] = entry.match
    } else if (entry.kind === 'cards') {
      if (cards[entry.match.options.game]) { occupied++; continue }
      cards[entry.match.options.game] = entry.match
    } else if (entry.kind === 'finishedBoard') history.push(entry.match)
    else cardHistory.push(entry.match)
    added++
    ids.add(entry.match.id)
  }
  const merged = added ? { ...profile, active, cards, history: [...history, ...profile.history],
    cardHistory: [...cardHistory, ...(profile.cardHistory ?? [])] } : profile
  return { profile: merged, added, duplicate, occupied }
}
