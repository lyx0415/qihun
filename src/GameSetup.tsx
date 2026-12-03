import { defaultGo } from './rules/go'
import type { FlightOptions, GoOptions } from './rules/types'
import { playerCounts } from './rules/flight'

export function GoSetup({ options, update }: { options: GoOptions; update: (value: GoOptions) => void }) {
  return <>
    <label className="settings-line"><strong>棋盘路数</strong><select aria-label="棋盘路数" value={options.size} onChange={event => {
      const size = Number(event.target.value) as GoOptions['size']
      update({ ...options, size, review: size > 9 || options.review })
    }}><option value="9">9 路快局</option><option value="13">13 路</option><option value="19">19 路</option></select></label>
    <details className="flight-config" open={options.size > 9 || undefined}>
      <summary>围棋规则设置</summary>
      <label>白方贴目<select aria-label="白方贴目" value={options.komi}
        onChange={event => update({ ...options, komi: Number(event.target.value) as GoOptions['komi'] })}>
        <option value="0.5">半目</option><option value="5.5">5.5 目</option><option value="7.5">7.5 目</option></select></label>
      <label>固定让子<select aria-label="固定让子" value={options.handicap} onChange={event => {
        const handicap = Number(event.target.value) as GoOptions['handicap']
        update({ ...options, handicap, komi: handicap ? 0.5 : defaultGo.komi })
      }}><option value="0">分先</option><option value="2">让 2 子</option><option value="3">让 3 子</option><option value="4">让 4 子</option></select></label>
      <label>终局双方确认<input type="checkbox" className="toggle" checked={options.review}
        onChange={event => update({ ...options, review: event.target.checked })} /></label>
    </details>
  </>
}

export function FlightSetup({ options, update }: { options: FlightOptions; update: (value: FlightOptions) => void }) {
  return <>
    <div className="field-title">机队人数</div>
    <div className="choice-grid three">{([2, 3, 4] as const).map(players =>
      <button className={`choice ${players === options.players ? 'choice-active' : ''}`} aria-pressed={players === options.players}
        key={players} onClick={() => update({ ...options, players })}>{playerCounts[players]}</button>)}</div>
    <details className="flight-config">
      <summary>飞行规则设置</summary>
      <label>每队飞机<select aria-label="每队飞机" value={options.fleet} onChange={event => update({ ...options, fleet: event.target.value === '2' ? 2 : 4 })}>
        <option value="4">四架</option><option value="2">两架快局</option></select></label>
      <label>起飞点数<select aria-label="起飞点数" value={options.takeoff} onChange={event => update({ ...options, takeoff: event.target.value === 'one-or-six' ? 'one-or-six' : 'six' })}>
        <option value="six">仅 6 点</option><option value="one-or-six">1 或 6 点</option></select></label>
      <label>超过终点<select aria-label="超过终点" value={options.overshoot} onChange={event => update({ ...options, overshoot: event.target.value === 'exact' ? 'exact' : 'bounce' })}>
        <option value="bounce">按多出点数反弹</option><option value="exact">该飞机不能走</option></select></label>
      <label>同色格跳四格<input aria-label="同色格跳四格" className="toggle" type="checkbox" checked={options.colorJump}
        onChange={event => update({ ...options, colorJump: event.target.checked })} /></label>
    </details>
  </>
}
