import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Spade, Trophy } from 'lucide-react'
import { mergeBackup } from './backup'
import type { Backup } from './backup'
import { framesFor, names } from './cards/rules'
import type { CardGame, CardMatch } from './cards/rules'
import type { GameId } from './rules/types'
import { games, rules } from './rules'
import type { AppData, Match, Profile } from './store'
import { updateProfile } from './store'
import { Dialog, GameIcon } from './ui'

type Props = {
  profile: Profile
  update: (edit: (data: AppData) => AppData, requireSave?: boolean) => Promise<boolean>
  download: () => void
  board: (match: Match, review: boolean) => void
  card: (match: CardMatch, review: boolean) => void
  library: () => void
}

function ImportRecords({ profile, update }: Pick<Props, 'profile' | 'update'>) {
  const [open, setOpen] = useState(false)
  const [backup, setBackup] = useState<Backup>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const worker = useRef<Worker | undefined>(undefined)
  useEffect(() => () => worker.current?.terminate(), [])
  const preview = useMemo(() => backup && mergeBackup(profile, backup), [profile, backup])

  function close() {
    if (saving) return
    worker.current?.terminate()
    setOpen(false)
    setBackup(undefined)
    setLoading(false)
    setError('')
  }

  function read(file: File) {
    worker.current?.terminate()
    setBackup(undefined)
    setError('')
    setLoading(true)
    try {
      const task = new Worker(new URL('./backup.worker.ts', import.meta.url), { type: 'module' })
      worker.current = task
      task.onmessage = (event: MessageEvent<{ backup?: Backup; error?: string }>) => {
        setBackup(event.data.backup)
        setError(event.data.error ?? '')
        setLoading(false)
        task.terminate()
      }
      task.onerror = () => { setError('读取失败，请重新选择文件。'); setLoading(false); task.terminate() }
      task.postMessage(file)
    } catch { setError('当前环境无法读取备份。'); setLoading(false) }
  }

  async function confirm() {
    if (!backup || saving) return
    setSaving(true)
    let added = 0
    const accepted = await update(data => updateProfile(data, latest => {
      if (latest.id !== profile.id) return latest
      const merged = mergeBackup(latest, backup)
      added = merged.added
      return merged.profile
    }), true)
    setSaving(false)
    if (accepted) {
      setNotice('已导入 ' + added + ' 局。')
      close()
    } else setError('未确认写入：请检查档案与存储状态，保留原备份。')
  }

  return <>
    <button className="button secondary" onClick={() => { setNotice(''); setOpen(true) }}>导入记录</button>
    {notice && <span role="status">{notice}</span>}
    {open && <Dialog title="导入本地对局" onClose={close}>
      <label>选择棋魂导出的 JSON 文件<input type="file" accept=".json,application/json" disabled={saving}
        onChange={event => { const file = event.target.files?.[0]; if (file) read(file) }} /></label>
      {loading && <p role="status">正在逐步校验对局…</p>}
      {error && <p role="alert">{error}</p>}
      {preview && backup && <>
        <p>从「{backup.name}」导入到「{profile.name}」</p>
        <p>可导入 {preview.added} 局 · 相同局号跳过 {preview.duplicate} 局 · 已有续局跳过 {preview.occupied} 局</p>
        <button className="button primary" disabled={!preview.added || saving} onClick={confirm}>确认导入</button>
      </>}
    </Dialog>}
  </>
}

type Row = { id: string; game: GameId | CardGame; time?: string; steps: number; result: string; win: boolean; draw: boolean; open: () => void }

export function HistoryPage({ profile, update, download, board, card, library }: Props) {
  const [filter, setFilter] = useState('all')
  const cardResults = useMemo(() => (profile.cardHistory ?? []).map(match => {
    if (match.result) return match.result
    try { return framesFor(match).at(-1)?.result } catch { return undefined }
  }), [profile.cardHistory])
  const ongoing: Row[] = [], ended: Row[] = []
  for (const match of Object.values(profile.active)) ongoing.push({ id: match.id, game: match.game, time: match.started,
    steps: match.moves.length, result: '继续下棋', win: false, draw: false, open: () => board(match, false) })
  for (const match of Object.values(profile.cards ?? {})) ongoing.push({ id: match.id, game: match.options.game, time: match.started,
    steps: match.actions.length, result: '继续牌局', win: false, draw: false, open: () => card(match, false) })
  for (const match of profile.history) ended.push({ id: match.id, game: match.game, time: match.ended, steps: match.moves.length,
    result: match.result.winner === null ? '和棋' : rules[match.game].sides[match.result.winner] + '获胜',
    win: match.result.winner === (match.mode === 'ai' ? match.human : 0), draw: match.result.winner === null, open: () => board(match, true) })
  for (const [i, match] of (profile.cardHistory ?? []).entries()) {
    const result = cardResults[i]
    ended.push({ id: match.id, game: match.options.game, time: match.ended, steps: match.actions.length,
      result: result?.label ?? '查看牌谱', win: (result?.scores[0] ?? 0) > 0, draw: false, open: () => card(match, true) })
  }
  const render = (rows: Row[]) => rows.filter(row => filter === 'all' || row.game === filter)
    .sort((a, b) => (b.time ? Date.parse(b.time) : -Infinity) - (a.time ? Date.parse(a.time) : -Infinity))
    .map(row => <button key={row.id} className="history-row" onClick={row.open}>
      {Object.hasOwn(names, row.game) ? <Spade size={20} /> : <GameIcon game={row.game as GameId} size="small" />}
      <span><strong>{Object.hasOwn(names, row.game) ? names[row.game as CardGame] : rules[row.game as GameId].name}</strong>
        <small>{row.time ? new Date(row.time).toLocaleString('zh-CN') : '时间未知'} · {row.steps} 步</small></span>
      <span className="record-status">{row.result}</span>
    </button>)
  const history = render(ended), active = render(ongoing)
  return <section className="inner-page">
    <div className="page-title page-title-with-action"><div><h1>我的棋谱</h1><p>{profile.name}的本地对局</p></div>
      <div className="card-actions"><ImportRecords profile={profile} update={update} />
        <button className="button secondary" disabled={!ended.length && !ongoing.length} onClick={download}>导出记录</button></div></div>
    <div className="stats-strip"><div><span>已结束</span><strong>{ended.length}</strong></div>
      <div><span>获胜</span><strong>{ended.filter(row => row.win).length}</strong></div>
      <div><span>和棋</span><strong>{ended.filter(row => row.draw).length}</strong></div></div>
    <label>筛选玩法 <select value={filter} onChange={event => setFilter(event.target.value)}>
      <option value="all">全部玩法</option>{games.map(game => <option key={game.id} value={game.id}>{game.name}</option>)}
      {Object.entries(names).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    {!!active.length && <section className="panel history-panel"><h2>进行中</h2>{active}</section>}
    <section className="panel history-panel"><div className="panel-title"><h2>历史对局</h2><BookOpen size={18} /></div>
      {history.length ? history : <div className="empty-state"><Trophy size={28} /><p>这里还没有已结束的对局。</p>
        <button className="button secondary" onClick={library}>去下棋</button></div>}
    </section>
  </section>
}
