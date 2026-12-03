import { Capacitor } from '@capacitor/core'
import { openWebArchive, editWebArchive, type WebArchive } from './web-archive'
import { Preferences } from '@capacitor/preferences'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Difficulty } from './rules/ai'
import type { FlightOptions, GameId, GridOptions, Move, Result, Side } from './rules/types'
import type { MusicChoice, SoundStyle } from './audio'
import type { CardGame, CardMatch } from './cards/rules'

export type Mode = 'local' | 'ai'
export type Settings = {
  sound: boolean
  voice: boolean
  voiceDetail: 'full' | 'key'
  voiceVolume: number
  music: boolean
  musicChoice: MusicChoice
  volume: number
  musicVolume: number
  soundStyle: SoundStyle
  jungleStyle: 'illustrated' | 'text'
  boardTheme: 'wood' | 'jade'
  animation: boolean
  hints: boolean
  undo: boolean
  coordinates: boolean
  moveTrail: boolean
  cardSkin: 'ivory' | 'midnight'
}
export type Match = {
  ruleVersion?: number
  id: string
  game: GameId
  variant: string
  mode: Mode
  level: Difficulty
  human: Side
  handicap?: Side
  flightOptions?: FlightOptions
  gridOptions?: GridOptions
  started: string
  moves: Move[]
}
export type Completed = Match & { ended: string; result: Result }
export type Profile = {
  id: string
  name: string
  active: Partial<Record<GameId, Match>>
  history: Completed[]
  cards?: Partial<Record<CardGame, CardMatch>>
  cardHistory?: CardMatch[]
}
export type AppData = {
  version: 1
  current: string
  profiles: Profile[]
  settings: Settings
}

const key = 'qihun.local.v1'
const native = Capacitor.isNativePlatform()
const defaults: Settings = {
  sound: true, voice: true, voiceDetail: 'full', voiceVolume: 86, music: false, musicChoice: 'auto', volume: 69, musicVolume: 42, soundStyle: 'crisp',
  jungleStyle: 'illustrated', boardTheme: 'wood', animation: true, hints: true, undo: true, coordinates: false, moveTrail: true, cardSkin: 'ivory',
}
const initial: AppData = {
  version: 1,
  current: 'guest',
  profiles: [{ id: 'guest', name: '访客棋手', active: {}, history: [] }],
  settings: defaults,
}

export function activeProfile(data: AppData) {
  return data.profiles.find(profile => profile.id === data.current) ?? data.profiles[0]
}

export function updateProfile(data: AppData, edit: (profile: Profile) => Profile): AppData {
  const prior = activeProfile(data)
  const profile = edit(prior)
  if (profile === prior) return data
  return { ...data, profiles: data.profiles.map(item => item.id === profile.id ? profile : item) }
}

export function saveMatch(data: AppData, match: Match, result?: Result): AppData {
  return updateProfile(data, profile => {
    const active = { ...profile.active, [match.game]: match }
    if (!result) return { ...profile, active }
    delete active[match.game]
    const record = { ...match, result, ended: new Date().toISOString() }
    return { ...profile, active, history: [record, ...profile.history.filter(item => item.id !== record.id)] }
  })
}

export function addProfile(data: AppData, name: string): AppData {
  const id = makeId()
  return { ...data, current: id, profiles: [...data.profiles, { id, name, active: {}, history: [] }] }
}

export function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2)
}

function decode(raw: string): AppData {
  const data: AppData = JSON.parse(raw)
  if (data.version !== 1 || !Array.isArray(data.profiles) || !data.profiles.length ||
    !data.profiles.every(profile => profile.id && profile.name && profile.active && Array.isArray(profile.history))) {
    throw new Error('无法识别本地档案')
  }
  return { ...data, current: activeProfile(data).id, settings: { ...defaults, ...data.settings } }
}

function readLegacy(): AppData {
  const raw = localStorage.getItem(key)
  return raw ? decode(raw) : initial
}

// IndexedDB returns structured clones. Compare the recorded position across tabs as well as within one render.
export function sameRecord<T extends Match | CardMatch>(saved: T | undefined, displayed: T | undefined) {
  return saved === displayed || (saved?.id === displayed?.id && JSON.stringify(saved) === JSON.stringify(displayed))
}

const settingPrefix = 'qihun.setting.v1.'

function readWebSettings(): Partial<Settings> {
  const settings: Partial<Settings> = {}
  for (const [field, fallback] of Object.entries(defaults)) {
    const raw = localStorage.getItem(settingPrefix + field)
    if (raw === null) continue
    try {
      const value: unknown = JSON.parse(raw)
      if (typeof value === typeof fallback) Object.assign(settings, { [field]: value })
    } catch { /* An unreadable preference falls back to its migrated value. */ }
  }
  return settings
}

export function useStore() {
  const [webSettings, setWebSettings] = useState<Partial<Settings>>({})
  const [data, setData] = useState(initial)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const current = useRef(initial)
  const writes = useRef(Promise.resolve())
  const writable = useRef(true)

  const database = useRef<WebArchive | undefined>(undefined)

  useEffect(() => {
    let closed = false
    async function load() {
      try {
        if (native) {
          const raw = (await Preferences.get({ key })).value
          if (raw) current.current = decode(raw)
        } else {
          const archive = await openWebArchive()
          if (closed) { archive.db.close(); return }
          database.current = archive
          current.current = await editWebArchive(archive, readLegacy, data => data)
          syncSettings()
        }
        setData(current.current)
      } catch {
        writable.current = false
        if (!native) {
          try { current.current = readLegacy() } catch { /* Keep the original archive for recovery. */ }
          setData(current.current)
        }
        setError('无法读取本地档案，本次对局只在当前会话保留。')
      } finally {
        if (!closed) setReady(true)
      }
    }
    function syncSettings(event?: StorageEvent) {
      if (event?.key && !event.key.startsWith(settingPrefix)) return
      try {
        setWebSettings(readWebSettings())
      } catch {
        setError('无法读取浏览器偏好设置，已使用档案中的设置。')
      }
    }
    void load()
    if (!native) window.addEventListener('storage', syncSettings)
    return () => {
      closed = true
      window.removeEventListener('storage', syncSettings)
      database.current?.db.close()
    }
  }, [])

  const update = useCallback((edit: (old: AppData) => AppData, requireSave = false) => {
    if (requireSave && !writable.current) return Promise.resolve(false)
    const apply = (latest: AppData) => latest.current === data.current ? edit(latest) : latest
    if (native || !writable.current) {
      const prior = current.current
      const next = apply(prior)
      if (next === prior) return Promise.resolve(false)
      current.current = next
      setData(next)
      if (writable.current) {
        const saved = writes.current.then(async () => {
          try {
            await Preferences.set({ key, value: JSON.stringify(next) })
            setError('')
            return true
          } catch {
            setError('本地保存失败，请检查设备空间。')
            return false
          }
        })
        writes.current = saved.then(() => {})
        if (requireSave) return saved
      }
      return Promise.resolve(true)
    }

    const run = async () => {
      let accepted = false
      try {
        const next = await editWebArchive(database.current!, readLegacy, latest => {
          const updated = apply(latest)
          accepted = updated !== latest
          return updated
        })
        current.current = next
        setData(next)
        setError(accepted ? '' : '档案已更新，本次操作未保存。请查看最新局面。')
        return accepted
      } catch {
        setError('本次操作未保存，请检查浏览器存储空间后重试。')
        return false
      }
    }
    const pending = writes.current.then(run)
    writes.current = pending.then(() => {})
    return pending
  }, [data.current])

  function updateSettings(patch: Partial<Settings>) {
    if (native || !writable.current) {
      void update(state => ({ ...state, settings: { ...state.settings, ...patch } }))
      return
    }
    // A preference is durable before the input handler returns, including on immediate reload.
    try {
      for (const [field, value] of Object.entries(patch)) {
        localStorage.setItem(settingPrefix + field, JSON.stringify(value))
      }
      setWebSettings(previous => ({ ...previous, ...patch }))
      setError('')
    } catch {
      setError('设置未能完整保存，请检查浏览器存储空间后重试。')
    }
  }

  const visible = native ? data : { ...data, settings: { ...data.settings, ...webSettings } }
  return { data: visible, ready, error, update, updateSettings }
}

export function exportHistory(data: AppData) {
  const { name, active, history, cards, cardHistory } = activeProfile(data)
  const versioned = <T extends Match | CardMatch>(match: T) => ({ ...match, ruleVersion: match.ruleVersion ?? 1 })
  return JSON.stringify({
    version: 2, name, exported: new Date().toISOString(),
    active: Object.fromEntries(Object.entries(active).map(([game, match]) => [game, versioned(match)])),
    history: history.map(versioned),
    cards: Object.fromEntries(Object.entries(cards ?? {}).map(([game, match]) => [game, versioned(match)])),
    cardHistory: (cardHistory ?? []).map(versioned),
  }, null, 2)
}
