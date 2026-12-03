import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { mergeBackup, readBackup } from '../src/backup'
import { cardRules } from '../src/cards/rules'
import { configuredRules, replay } from '../src/rules'
import type { Profile } from '../src/store'

const fixture = readFileSync(new URL('./fixtures/legacy-backup.json', import.meta.url), 'utf8')
const profile: Profile = { id: 'guest', name: '本地', active: {}, history: [] }

test('固定旧谱可按历史规则重建开局、关键步、胜负和分数', () => {
  const merged = mergeBackup(profile, readBackup(fixture))
  assert.equal(merged.added, 5)
  for (const m of merged.profile.history) {
    const frames = replay(configuredRules(m.game, m.gridOptions, m.ruleVersion), m.moves, m.id, m.handicap, m.flightOptions)
    assert.equal(frames.length, m.moves.length + 1)
    if (m.game === 'flight') {
      assert.equal(frames[1].flight?.die, 6)
      assert.equal(frames[2].flight?.planes[0][0], 0)
      assert.equal(m.result.winner, 0)
    } else {
      assert.equal(Boolean(frames[2].goScoring), m.id === 'go-true')
      assert.equal(m.result.winner, 1)
    }
  }
  for (const m of merged.profile.cardHistory ?? []) {
    const engine = cardRules(m.ruleVersion)
    const deal = engine.deal(m.options, m.seed)
    const fifteen = m.options.deckSize === 15
    assert.deepEqual(deal.hands[0].slice(0, 3), fifteen ? [1, 6, 8] : [0, 1, 10])
    assert.deepEqual(m.result?.scores, fifteen ? [-4, 5, -1] : [3, -2, -1])
    assert.equal(m.ended, undefined)
  }
  const repeated = mergeBackup(merged.profile, readBackup(fixture))
  assert.equal(repeated.profile, merged.profile)
  assert.equal(repeated.duplicate, 5)
})

test('损坏的着法、未知版本、伪造结算与非法开局配置在预览前被拒绝', () => {
  for (const change of [
    (data: ReturnType<typeof JSON.parse>) => { data.history[0].moves[0].die = 9 },
    (data: ReturnType<typeof JSON.parse>) => { data.history[0].ruleVersion = 999 },
    (data: ReturnType<typeof JSON.parse>) => { data.history[0].result.winner = 3 },
    (data: ReturnType<typeof JSON.parse>) => { data.history[1].gridOptions.size = 2000 },
    (data: ReturnType<typeof JSON.parse>) => { data.cardHistory[0].result = { winner: 3, scores: [] } },
  ]) {
    const data = JSON.parse(fixture)
    change(data)
    assert.throws(() => readBackup(JSON.stringify(data)), /对局/)
  }
})

test('预览后发生续局冲突时，确认导入保留最新本地棋局', () => {
  const match = { ...JSON.parse(fixture).history[0], moves: [], ended: undefined, result: undefined }
  const backup = readBackup(JSON.stringify({ version: 2, name: '来源', history: [], active: { flight: match } }))
  assert.equal(mergeBackup(profile, backup).added, 1)
  const latest = { ...profile, active: { flight: { ...match, id: 'other' } } }
  const conflict = mergeBackup(latest, backup)
  assert.equal(conflict.occupied, 1)
  assert.equal(conflict.profile, latest)
})
