// Shared by the panel and the status bar. Keep the headline derived from the same rows.
/** Le domande di una voce: `domande` dal worker. */
const quesitiDi = (v) => (v.domanda && Array.isArray(v.domanda.domande) ? v.domanda.domande : [])

/**
 * Dove si ricorda una scelta: la voce, l'evento della domanda (una domanda nuova è un evento nuovo) e quale
 * domanda; per una domanda a più scelte anche l'opzione. La stessa chiave del worker (`chiaveScelta` in norma.ts).
 */
export const chiaveScelta = (uid, evento, q, o) => `${uid}:${evento}:${q}${o === undefined ? '' : ':' + o}`

/**
 * Gli esiti delle scelte per il disegno: quelle che il worker sa già inviate (`q.scelte`) e quelle di questo
 * pannello (in invio, non riuscite, cambiate, copiate). Un'inviata del worker vince su tutto: è partita davvero.
 */
export function esitiDi(q, locali = {}) {
  const fuori = { ...locali }
  for (const [chiave, s] of Object.entries(q.scelte || {})) fuori[chiave] = { o: s.o, quando: s.quando, stato: 'inviata' }
  return fuori
}

/** Le scelte di una domanda che hanno un esito: una sola per una domanda normale, una per opzione se se ne possono scegliere più d'una. */
const esitiDomanda = (v, q, x, esiti) =>
  (x.multi ? x.opzioni.map((_, i) => esiti[chiaveScelta(v.uid, v.domanda.evento, q, i)]) : [esiti[chiaveScelta(v.uid, v.domanda.evento, q)]]).filter((es) => es && x.opzioni[es.o])

export const directSession = (a, project) => !a.bot && a.ruolo !== 'worker' && project !== 'Bots'

/** Una riga per spazio, non per scheda. La sessione in attesa o al lavoro vince su una più recente ma ferma. */
export function spaziAttivi(q, ora) {
  const righe = []
  for (const p of q.progetti) for (const a of p.agenti) {
    if (!directSession(a, p.nome)) continue
    const peso = a.stato === 'aspetta te' ? 0 : a.stato === 'al lavoro' ? 1 : 2
    const da = a.attivita ?? a.da ?? (a.daSecondi != null ? q.quando - a.daSecondi * 1000 : null)
    if (peso === 2 && (!da || ora - da > 48 * 3600_000)) continue
    const id = JSON.stringify([a.server, a.cartella || a.terminale || [p.nome, a.nome]])
    righe.push({ id, a, progetto: p.nome, peso, da })
  }
  righe.sort((x, y) => x.peso - y.peso || (y.da || 0) - (x.da || 0))
  const visti = new Set()
  return righe.filter(({ id }) => !visti.has(id) && visti.add(id))
}

const queueRows = (q) => [...q.coda.voci, ...(q.coda.altre || [])]
const receipt = (q, v, ora) => {
  const key = JSON.stringify([v.server ? v.server.via : '', v.uid])
  const r = q.receipts?.[key]
  const version = v.stato === 'needs_you' ? v.domanda?.evento : String(v.updatedAt)
  if (r?.until > ora && (r.version === version || r.state === 'failed' || (r.state === 'muted' && v.stato === 'waiting'))) return r
}
const pending = (r) => r?.state === 'undo' || r?.state === 'sending'

function queueGroups(q, ora, vista = {}) {
  const esiti = esitiDi(q, vista.esiti)
  const mine = [], check = [], today = [], running = [], others = [], scheduled = []
  const direct = spaziAttivi(q, ora).filter(({ peso }) => peso === 0)
  for (const v of queueRows(q)) {
    const r = receipt(q, v, ora)
    if (v.stato === 'needs_you') {
      const questions = quesitiDi(v)
      // Keep outstanding subquestions and remaining options of a multi-select.
      const answered = questions.length && questions.every((x, i) => x.opzioni.length &&
        esitiDomanda(v, i, x, esiti).filter(s => s.stato === 'inviata').length === (x.multi ? x.opzioni.length : 1))
      if (!answered || pending(r)) mine.push(v)
    } else if (r?.state !== 'sent') {
      if (v.oggi && v.stato !== 'waiting') today.push(v)
      else if (v.stato === 'in_progress' || (v.inBackground && !v.review)) running.push(v)
      else if (v.stato === 'waiting') {
        if (v.review?.verdict === 'check' && r?.state !== 'muted') check.push(v)
        else if (v.review?.verdict === 'scheduled') scheduled.push(v)
        else others.push(v)
      } else if (v.stato === 'planned' || v.stato === 'snoozed') scheduled.push(v)
      else others.push(v)
    }
  }
  const actionable = mine.filter(v => !pending(receipt(q, v, ora)))
  return { count: actionable.length + direct.length, actionable, mine, direct, check, today, running, others, scheduled, esiti }
}

export { quesitiDi, esitiDomanda, queueRows, receipt, pending, queueGroups }
