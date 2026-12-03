import type { Result } from '../rules/types'

export type RoomMove = { type: 'play'; from: number; to: number } | { type: 'resign'; side: 0 | 1 }
export type RoomState = {
  code: string
  ready: boolean
  ruleVersion: number
  seq: number
  moves: RoomMove[]
  result: Result | null
}
export type SeatSession = { code: string; token: string; seat: 0 | 1 }
export type Submission = { id: string; expectedSeq: number; move: RoomMove }

export function revision(room: RoomState) {
  return room.seq + Number(room.ready)
}
