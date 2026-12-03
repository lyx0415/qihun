import { useEffect, useMemo, useState } from 'react'
import { Board } from '../Board'
import { ReplayControls } from '../ReplayControls'
import { Dialog } from '../ui'
import { configuredRules, replay } from '../rules'
import type { Settings } from '../store'
import { actionId, api, HttpError, request, seatToken, useLiveRoom } from './client'
import type { RoomMove, SeatSession, Submission } from './protocol'

type Ticket = SeatSession & { admitted: boolean }
const game = configuredRules('xiangqi', undefined, 1)
const empty = new Set<number>()

function saved<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : undefined
  } catch { return undefined }
}

function RoomBoard({ session, settings, prefix, back }: { session: Ticket; settings: Settings; prefix: string; back: () => void }) {
  const { code, token, seat } = session
  const { room, connected, denied, receive } = useLiveRoom(code, token)
  const [selected, select] = useState<number>()
  const [step, setStep] = useState<number>()
  const [resign, setResign] = useState(false)
  const [error, setError] = useState('')
  const pendingKey = prefix + 'move.' + code
  const [pending, setPending] = useState(() => saved<Submission>(pendingKey))
  const frames = useMemo(() => replay(game, room?.moves ?? []), [room])
  const index = Math.min(step ?? frames.length - 1, frames.length - 1)
  const position = frames[index]
  const playable = connected && room?.ready && !room.result && !pending && position.turn === seat
  const moves = useMemo(() => playable ? game.legal(position) : [], [playable, position])
  const selectable = new Set(moves.flatMap(m => m.type === 'play' && m.from !== undefined ? [m.from] : []))
  const targets = new Set(moves.flatMap(m => m.type === 'play' && m.from === selected ? [m.to] : []))

  // A lost HTTP acknowledgement is retried with the same ID, including after a reload.
  useEffect(() => {
    if (!pending || !connected) return
    let stopped = false
    let timer: number | undefined
    async function send() {
      try {
        const confirmed = await request('/' + code + '/moves', token, 'POST', pending)
        if (stopped) return
        receive(confirmed)
        setError('')
      } catch (e) {
        if (stopped) return
        if (!(e instanceof HttpError) || e.status >= 500 || e.status === 429) {
          setError('正在重试提交…')
          timer = window.setTimeout(send, 2000)
          return
        }
        setError(e.message)
      }
      if (!stopped) {
        if (saved<Submission>(pendingKey)?.id === pending?.id) localStorage.removeItem(pendingKey)
        setPending(undefined)
      }
    }
    void send()
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [pending, connected, code, token, pendingKey, receive])

  function submit(move: RoomMove) {
    if (!room || pending || !connected) return
    const action = { id: actionId(), expectedSeq: room.seq, move }
    try {
      localStorage.setItem(pendingKey, JSON.stringify(action))
      setError('')
      setPending(action)
      select(undefined)
    } catch { setError('无法保存待提交动作，请检查设备存储。') }
  }
  const result = room?.result
  const status = denied ? '座位凭证无效' : !connected ? '连接中，恢复后自动同步' : !room?.ready ? '等待好友加入'
    : result ? (result.winner === null ? '和棋' : game.sides[result.winner] + '获胜') + ' · ' + result.reason
    : pending ? '正在确认走子' : position.turn === seat ? '轮到你走棋' : '等待对方走棋'
  return <section className="inner-page">
    <div className="page-title page-title-with-action"><div><h1>象棋好友房</h1><p>邀请码 <strong>{code}</strong> · 你执{game.sides[seat]}</p></div>
      <button className="button secondary" onClick={back}>返回房间列表</button></div>
    <div className="desk-columns"><section className="board-area">
      <p className="play-status" role="status">{status}</p>
      <Board game={game} position={position} selected={selected} selectable={selectable} targets={targets}
        latest={room?.moves[index - 1]} step={index} flipped={seat === 1} coordinates={settings.coordinates}
        animation={settings.animation} theme={settings.boardTheme} jungleStyle={settings.jungleStyle} marked={empty} changed={empty}
        winning={[]} trail={settings.moveTrail} readOnly={!playable} onCell={to => {
          if (selected !== undefined && targets.has(to)) submit({ type: 'play', from: selected, to })
          else select(selectable.has(to) && selected !== to ? to : undefined)
        }} />
      {result && <ReplayControls cursor={index} last={frames.length - 1} onStep={setStep} />}
      <div className="desk-actions"><span>已确认 {room?.seq ?? 0} 步</span>
        {connected && room?.ready && !result && <button className="action-button" disabled={!!pending} onClick={() => setResign(true)}>认输</button>}
      </div>{error && <p role="alert">{error}</p>}
    </section></div>
    {resign && <Dialog title="确认认输" onClose={() => setResign(false)}>
      <button className="button primary" onClick={() => { setResign(false); submit({ type: 'resign', side: seat }) }}>认输并结算</button></Dialog>}
  </section>
}

export function RoomPage({ profileId, settings }: { profileId: string; settings: Settings }) {
  const prefix = 'qihun.rooms.' + encodeURIComponent(api) + '.' + profileId + '.'
  const [current, setCurrent] = useState(() => saved<Ticket>(prefix + 'current'))
  const [invite, setInvite] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  function remember(ticket: Ticket) {
    if (ticket.admitted) localStorage.setItem(prefix + 'seat.' + ticket.code, JSON.stringify(ticket))
    localStorage.setItem(prefix + 'current', JSON.stringify(ticket))
    setCurrent(ticket)
  }
  async function enter(ticket: Ticket) {
    setBusy(true)
    setError('')
    try {
      remember(ticket)
      const room = await request(ticket.seat ? '/' + ticket.code + '/join' : '', ticket.token, 'POST')
      remember({ ...ticket, code: room.code, admitted: true })
    } catch (e) { setError(e instanceof HttpError ? e.message : '无法连接好友房，请检查网络和服务地址。') }
    finally { setBusy(false) }
  }
  function back() {
    localStorage.removeItem(prefix + 'current')
    setCurrent(undefined)
    setError('')
  }
  if (current?.admitted) return <RoomBoard key={current.code} session={current} prefix={prefix} settings={settings} back={back} />
  let seats: Ticket[] = []
  try {
    seats = Object.keys(localStorage).filter(key => key.startsWith(prefix + 'seat.'))
      .map(key => saved<Ticket>(key)).filter((ticket): ticket is Ticket => Boolean(ticket))
  } catch { return <p role="alert">好友房需要本机存储来保留座位。请允许浏览器存储后重试。</p> }
  return <section className="inner-page"><div className="page-title"><h1>象棋好友房</h1><p>房主执红，好友输入邀请码执黑。</p></div>
    <section className="panel room-entry">{current ? <>
      <p>{current.seat ? '加入房间 ' + current.code : '创建象棋房间'}</p>
      <button className="button primary" disabled={busy} onClick={() => void enter(current)}>{busy ? '连接中…' : '重试连接'}</button>
      <button className="button secondary" disabled={busy} onClick={back}>返回房间列表</button>
    </> : <>
      <button className="button primary" onClick={() => void enter({ seat: 0, code: '', token: seatToken(), admitted: false })}>创建好友房</button>
      <form onSubmit={e => { e.preventDefault()
        const existing = saved<Ticket>(prefix + 'seat.' + invite)
        if (existing) remember(existing)
        else void enter({ code: invite, token: seatToken(), seat: 1, admitted: false })
      }}><label>好友邀请码<input autoComplete="off" value={invite} maxLength={12} onChange={e => setInvite(e.target.value.trim().toUpperCase())} /></label>
        <button className="button secondary" disabled={!/^[A-F0-9]{12}$/.test(invite)}>加入房间</button></form>
    </>}{error && <p role="alert">{error}</p>}</section>
    {!current && seats.length > 0 && <section className="panel history-panel"><h2>我的房间</h2>{seats.map(t =>
      <button key={t.code} className="history-row" onClick={() => remember(t)}>{t.code} · {game.sides[t.seat]}</button>)}</section>}
  </section>
}
