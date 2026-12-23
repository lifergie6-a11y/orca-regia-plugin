import type { Dipendenze } from './fonti'
import type { QueueAction, QueueReceipt, Quadro, VoceCoda } from './protocol'

type Receipts = Record<string, QueueReceipt>
const THREE_DAYS = 3 * 86_400_000
export const rows = (q: Quadro) => [...q.coda.voci, ...(q.coda.altre ?? [])]
export const host = (v: VoceCoda) => v.server ? v.server.via : ''
export const version = (v: VoceCoda) => v.stato === 'needs_you' ? v.domanda?.evento || '' : String(v.updatedAt ?? '')
export const rowKey = (v: VoceCoda) => JSON.stringify([host(v), v.uid])

// One outbox per worker, not per panel. A hidden or closed panel cannot cancel a timer.
// An interrupted worker never replays an uncertain send: surface it on the row instead.
export function outbox(dip: Pick<Dipendenze, 'adesso' | 'dopo'>, io: {
  read: () => Promise<unknown>
  write: (value: Receipts) => Promise<void>
  publish: (value: Receipts) => void
  deliver: (action: QueueAction) => Promise<string | null>
}) {
  let receipts: Receipts = {}
  let loaded = false
  let sequence = 0
  let tail: Promise<unknown> = Promise.resolve()
  const timers = new Map<string, { timer: ReturnType<Dipendenze['dopo']>; previous?: QueueReceipt }>()
  const serial = <T>(op: () => Promise<T>) => {
    const result = tail.then(op)
    tail = result.catch(() => {})
    return result
  }
  async function save(key: string, entry?: QueueReceipt) {
    const next = Object.fromEntries(Object.entries(receipts).filter(([, r]) => r.until > dip.adesso()))
    if (entry) next[key] = entry
    else delete next[key]
    await io.write(next)
    receipts = next
    io.publish(receipts)
  }
  async function load() {
    if (loaded) return receipts
    const saved = await io.read()
    for (const [key, r] of Object.entries((saved ?? {}) as Receipts)) {
      if (!r || typeof r.id !== 'string' || !Number.isFinite(r.until) || r.until <= dip.adesso()) continue
      receipts[key] = ['undo', 'sending'].includes(r.state) ? { ...r, state: 'failed', error: 'interrupted' } : r
    }
    loaded = true
    return receipts
  }
  async function commit(key: string, entry: QueueReceipt, action: QueueAction) {
    const ready = await serial(async () => {
      if (!timers.delete(entry.id) || receipts[key]?.id !== entry.id) return false
      const mute = action.kind === 'mute'
      await save(key, { ...entry, state: mute ? 'muted' : 'sending', until: dip.adesso() + THREE_DAYS })
      return !mute
    })
    if (!ready) return
    const error = await io.deliver(action)
    await serial(() => action.kind === 'choice' && !error ? save(key)
      : save(key, { ...entry, state: error ? 'failed' : 'sent', ...(error ? { error } : {}) }))
  }
  return {
    load: () => loaded ? Promise.resolve(receipts) : serial(load),
    add: (v: VoceCoda, action: QueueAction, bot: string) => serial(async () => {
      await load()
      const key = rowKey(v), old = receipts[key], now = dip.adesso()
      if (old && (old.state === 'undo' || old.state === 'sending'
        || (old.state === 'sent' && old.version === version(v) && old.until > now))) return false
      const id = now + ':' + ++sequence
      const entry: QueueReceipt = { id, state: 'undo', kind: action.kind, bot, version: version(v), until: now + THREE_DAYS }
      await save(key, entry)
      const timer = dip.dopo(3000, () => commit(key, entry, action).catch(() => {
        receipts = { ...receipts, [key]: { ...entry, state: 'failed', error: 'interrupted' } }
        io.publish(receipts)
      }))
      timers.set(id, { timer, previous: old })
      return true
    }),
    undo: (id: string) => serial(async () => {
      const key = Object.keys(receipts).find((k) => receipts[k].id === id)
      if (!key || !timers.has(id)) return false
      const { timer, previous } = timers.get(id)!
      timer.annulla()
      timers.delete(id)
      receipts = { ...receipts }
      if (previous) receipts[key] = previous
      else delete receipts[key]
      io.publish(receipts)
      await io.write(receipts)
      return true
    }),
    close: () => { for (const { timer } of timers.values()) timer.annulla(); timers.clear() }
  }
}
