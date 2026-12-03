import { useCallback, useEffect, useState } from 'react'
import type { RoomState } from './protocol'
import { revision } from './protocol'

const endpoint: string = import.meta.env.VITE_ROOM_SERVER_URL || window.location.origin
export const api = new URL('/api/rooms', endpoint).href
export const seatToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')

export function actionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export async function request(path: string, token: string, method: 'GET' | 'POST', body?: unknown): Promise<RoomState> {
  const headers: Record<string, string> = { Authorization: 'Bearer ' + token }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(api + path, { method, headers, body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new HttpError(response.status, error.error ?? '好友房服务不可用')
  }
  return response.json()
}

export function useLiveRoom(code: string, token: string) {
  const [room, setRoom] = useState<RoomState>()
  const [connected, setConnected] = useState(false)
  const [denied, setDenied] = useState(false)
  const receive = useCallback((next: RoomState) => {
    setRoom(prior => !prior || revision(next) >= revision(prior) ? next : prior)
  }, [])
  useEffect(() => {
    let stopped = false
    let socket: WebSocket | undefined
    let retry: number | undefined
    let delay = 300
    function connect() {
      window.clearTimeout(retry)
      if (stopped || !navigator.onLine || socket && socket.readyState < WebSocket.CLOSING) return
      const url = new URL(api + '/' + code + '/live')
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(url)
      socket = ws
      let watchdog: number
      const refreshTimeout = () => {
        window.clearTimeout(watchdog)
        watchdog = window.setTimeout(() => ws.close(), 55000)
      }
      ws.onopen = () => { refreshTimeout(); ws.send(token) }
      ws.onmessage = event => {
        if (stopped || ws !== socket) return
        refreshTimeout()
        if (event.data === 'heartbeat') return
        const next: RoomState = JSON.parse(event.data)
        receive(next)
        setConnected(true)
        delay = 300
      }
      ws.onclose = event => {
        window.clearTimeout(watchdog)
        if (stopped || ws !== socket) return
        setConnected(false)
        if (event.code === 1008) { setDenied(true); return }
        retry = window.setTimeout(connect, delay)
        delay = Math.min(delay * 2, 5000)
      }
    }
    function disconnect() { setConnected(false); socket?.close() }
    connect()
    window.addEventListener('online', connect)
    window.addEventListener('offline', disconnect)
    return () => {
      stopped = true
      window.clearTimeout(retry)
      window.removeEventListener('online', connect)
      window.removeEventListener('offline', disconnect)
      socket?.close()
    }
  }, [code, token, receive])
  return { room, connected, denied, receive }
}
