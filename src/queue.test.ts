import { assert, test } from 'orca/testing'
import { componi, componiCoda, normaCli, scelteVive } from './norma'
import { NEUTRE } from './opzioni'
import { coda, queueGroups, schede, spaziAttivi } from '../panel/viste.js'
import { impostaLingua } from '../panel/testi.js'

const now = new Date(2026, 11, 22, 11).getTime()
const item = (number: number, status: string, title: string, extra = {}) => ({ number, status, title, lastActivityAt: now, ...extra })
function snapshot(one: unknown[], two: unknown[] = [], remote: unknown[] = [], spaces: any[] = []) {
  const bots = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }, { id: 'c', name: 'Cara', server: { name: 'hub', on: 'hub' } }]
  const perBot = Object.fromEntries(bots.map(({ id }, n) => [id, { item: { items: [one, two, remote][n] } }]))
  const schede = bots.map(({ name, id }) => ({ repo: 'Bots', displayName: name, path: '/demo/.orca/bots/' + id, bot: name, agents: [{ state: 'working' }] }))
  const parte = normaCli({ bots, perBot, schede: [...schede, ...spaces], automazioni: [], posta: [] }, '/demo')
  return componi({ adesso: now, cli: { parte, quando: now, errore: null }, motore: { parte: null, errore: null }, motoreSpento: true, api: { workspaces: null }, botInArrivo: [], casa: '/demo' })
}

test('Queue: a meeting alone stays on the agenda without a headline count or an amber tab badge', () => {
  const q = snapshot([item(3, 'planned', '🔴 Meeting · Review · ⏰ 22/12 14:00')])
  const html = coda(q, now)
  assert.ok(html.includes('14:00') && html.includes('<h2>Nothing needs you</h2>'))
  assert.equal(queueGroups(q, now).count, 0)
  assert.deepEqual(schede(q).find(([id]) => id === 'coda'), ['coda', 'Queue', null, ''])
})

test('Queue: action wins over automatic work, only an active dispatch or an explicit prefix counts', () => {
  const q = snapshot([
    item(1, 'needs_you', 'Pick'), item(2, 'blocked', 'Blocked'), item(3, 'planned', '🔴 Meeting · Review · ⏰ 22/12 14:00'),
    item(4, 'waiting', 'Late · ⏰ 21/12 10:00', { wait: { text: '进行中（后台自动跑）' } }),
    item(5, 'in_progress', 'Live'), item(6, 'waiting', 'Relay', { wait: { text: ' 进行中 (后台自动跑)\n' + '查'.repeat(200) } }),
    item(7, 'waiting', 'Build', { waitingNote: '后台正在跑（非干等）' }),
    item(8, 'waiting', 'Run', { links: [{ kind: 'dispatch', state: 'working', title: 'Build worker' }] }),
    item(9, 'waiting', 'Wait', { note: '等外部，进行中（后台自动跑）', links: [{ kind: 'issue', state: 'working' }] }),
    item(10, 'snoozed', 'Later'), item(11, 'planned', 'Plan'), item(12, 'waiting', 'Stopped', { links: [{ kind: 'dispatch', state: 'completed' }] }),
    item(13, 'done', 'Done'), item(14, 'cancelled', 'Cancelled')
  ])
  const { voci } = q.coda
  const ids = (f: string) => voci.filter((v) => v.fascia === f).map((v) => v.numero).sort((a, b) => a - b)
  assert.deepEqual(ids('azione'), [1, 2, 3, 4])
  assert.deepEqual(ids('corso'), [5, 6, 7, 8])
  assert.deepEqual(ids('esterna'), [9, 10, 11, 12])
  assert.deepEqual(voci.filter((v) => v.inBackground && v.fascia === 'corso').map((v) => v.numero), [6, 7, 8])
  const note = voci.find((v) => v.numero === 6)!.attesa
  assert.ok(note.length <= 140 && !note.includes('\n'))
  assert.equal(q.coda.inCorso, 4)
  const html = coda(q, now, { rest: true, aperte: ['a:8', 'a:9'] })
  for (const s of ['Build worker', 'Auto-running', '等外部', 'Later', 'Plan', '14:00']) assert.ok(html.includes(s), s)
})

test('Queue: transitive links, repository aliases, hosted issue and MR URLs, and isolated server namespaces', () => {
  const url = 'https://git.example.org/group/repo/-/merge_requests/5'
  const shared = { links: [{ kind: 'url', url }] }
  const q = snapshot([
    item(10, 'in_progress', 'sample-server!754'), item(11, 'waiting', 'item:12'),
    item(13, 'waiting', 'MR', shared), item(14, 'in_progress', 'Design', { description: 'item:10 / server!754' }),
    item(15, 'waiting', 'Other project', { links: [{ url: url.replace('/repo/', '/other/') }] }),
    item(16, 'planned', 'Plain !754 #10'), item(17, 'waiting', 'https://example.org/ops/abc!12'),
    item(18, 'waiting', 'No URL match', { links: [{ url: url + '/diffs' }] })
  ], [
    item(12, 'blocked', 'server!754'), item(20, 'needs_you', 'item#11', { ...shared, lastActivityAt: now - 5000, question: { eventId: 'ask', text: 'Choose', ask: { questions: [{ prompt: 'Choose', options: [{ label: 'Go' }] }] } } }),
    item(21, 'waiting', 'abc!12'), item(22, 'waiting', 'server#754')
  ], [item(10, 'waiting', 'server!754 item:12', shared)])
  assert.equal(q.coda.voci.length, 9)
  const lead = q.coda.voci.find((v) => v.numero === 20)!
  assert.equal(lead.bot, 'Bob')
  assert.deepEqual(lead.collegate?.map((v) => v.numero), [12, 10, 11, 13])
  assert.equal(lead.collegate?.[1].chat?.percorso, '~/.orca/bots/a')
  assert.ok(q.coda.voci.some((v) => v.bot === 'Cara' && !v.collegate))
  const html = coda(q, now, { aperte: [lead.uid] })
  assert.ok(html.includes('data-scelta="b:20"') && html.includes('+4 linked') && html.includes('class="collega collegata" data-apri='))
  assert.ok(!JSON.stringify(q).includes(url))
})

test('Queue: exact PR and issue URLs, aliases and single-bot queues; most active then lowest number wins', () => {
  for (const url of ['https://github.com/a/b/pull/12', 'https://github.com/a/b/issues/12', 'https://git.example.net/a/b/-/issues/12']) {
    const q = snapshot([item(2, 'waiting', 'One', { links: [{ ref: url }] }), item(1, 'waiting', 'Two', { links: [{ url }] })])
    const c = componiCoda(q.bot, [], { ...NEUTRE, codaBot: 'Alice' }, now)
    assert.deepEqual(c.voci.map((v) => v.numero), [1])
    assert.equal(c.voci[0].collegate?.[0].numero, 2)
  }
  for (const [full, short] of [['sample-runtime', 'runtime'], ['sample-cli', 'cli'], ['sample-ios', 'ios'], ['sample-agent-app', 'agent-app'], ['sample-admin-platform', 'admin']]) {
    const q = snapshot([item(1, 'in_progress', full + '!9', { lastActivityAt: now - 1 })], [item(2, 'in_progress', short + '!9')])
    assert.deepEqual(q.coda.voci.map((v) => v.numero), [2])
  }
})

test('Queue: ambiguous short names do not link two distinct repositories', () => {
  const q = snapshot([item(1, 'waiting', 'alpha-server!8'), item(2, 'waiting', 'beta-server!8'), item(3, 'waiting', 'server!8')])
  assert.equal(q.coda.voci.length, 3)
})

test('Queue: merging two open questions does not discard an already sent answer on the secondary card', () => {
  const question = { eventId: 'evt', text: 'Choose' }
  const q = snapshot([item(1, 'needs_you', 'Check', { question })], [item(2, 'needs_you', 'item:1', { question })])
  const saved = { 'b:2:evt:0': { o: 0, quando: now } }
  assert.equal(q.coda.voci.length, 1)
  assert.deepEqual(scelteVive(saved, q), saved)
})

test('Queue: only waiting direct workspaces, one per workspace with no cap', () => {
  const space = (name: string, state: string, hours: number) => ({ repo: 'Projects', path: '/demo/' + name, displayName: name, agents: [{ state, address: 'term_' + name, conversationName: 'chat', stateStartedAt: now - hours * 3600000 }] })
  const q = snapshot([], [], [], [space('gone', 'done', 49), space('live', 'working', 72), space('ask', 'waiting', 70), space('ask', 'done', 1), space('edge', 'done', 48), ...Array.from({ length: 7 }, (_, i) => space('s' + i, 'done', i))])
  assert.deepEqual(spaziAttivi(q, now).map(({ a }: any) => a.spazio), ['ask', 'live', 's0', 's1', 's2', 's3', 's4', 's5', 's6', 'edge'])
  const html = coda(q, now)
  assert.ok(html.includes('1 item needs you') && html.includes('ask is waiting for your reply'))
  assert.ok(html.includes('term_ask') && !html.includes('term_gone') && !html.includes('term_live'))
  const many = snapshot([], [], [], Array.from({length: 11}, (_, i) => space('ask' + i, 'waiting', i)))
  assert.equal(queueGroups(many, now).count, 11)
  assert.deepEqual(schede(many).find(([id]) => id === 'coda'), ['coda', 'Queue', 11, 'aspetta'])
  assert.equal(coda(many, now).match(/data-k="spazio:/g)?.length, 11)
})

test('Queue: waiting rows start closed, preserve escaped notes and switch language', () => {
  const q = snapshot([item(1, 'waiting', 'Outside', { note: '<img onerror=bad>' })], [item(2, 'planned', 'Plan B')])
  const html = coda(q, now)
  assert.ok(html.includes('0 running in the background · 2 waiting') && !html.includes('Outside'))
  const open = coda(q, now, { rest: true, aperte: ['a:1'] })
  assert.ok(open.includes('Waiting on others 1') && open.includes('Check later 1') && open.includes('Plan B'))
  assert.ok(open.includes('&lt;img onerror=bad&gt;') && !open.includes('<img onerror=bad>'))
  try {
    impostaLingua('zh-CN')
    const zh = coda(q, now, { rest: true, aperte: ['a:1'] })
    assert.ok(zh.includes('后台 0 项在跑 · 2 件挂着等') && zh.includes('轮到我了') && zh.includes('看卡片原文'))
  } finally { impostaLingua('en') }
})

const title = '等待卡片检查结果（给 Regia 队列页读）'
const report = (items: unknown) => 'info\n```json\n' + JSON.stringify({version:1, reviewedAt:new Date(now - 13 * 60_000).toISOString(), items}) + '\n```'
const review = { updatedAt: now, verdict: 'check', reason: 'No news' }
function reviewed(description?: string) {
  const bots = [{id:'a',name:'Alice'}, {id:'c',name:'章鱼',server:{name:'hub', on:'hub'}}, {id:'b',name:'Bob',server:{name:'hub', on:'hub'}}]
  const wait = (n: number) => item(n, 'waiting', 'Wait ' + n, {updatedAt:now, wait:{text:'Original note'}})
  const meta = item(731, 'waiting', title, {description,owner:{name:'章鱼',botId:'c'}})
  const perBot = {
    a:{item:{items:[wait(1),item(732, 'waiting', title)]}},
    b:{item:{items:[wait(1),wait(2),wait(3),item(4, 'needs_you', 'Choose'),item(5,'planned','🔴 Review · ⏰ 22/12 14:00'),item(6,'in_progress','Build')]}},
    c:{item:{items:description === undefined ? [] : [meta]}}
  }
  const parte = normaCli({ bots, perBot, schede:[], automazioni:[], posta:[] }, '/demo')
  return componi({ adesso:now, cli:{parte, quando:now, errore:null}, motore:{parte:null, errore:null}, motoreSpento:true, api:{workspaces:null}, botInArrivo:[], casa:'/demo' })
}

test('Queue: missing, broken, wrong shape or stale review stays visible under others', () => {
  for (const source of [undefined, '', '```json\n{\n```', report(null), report({1:{...review, updatedAt:now-1}}), report({1:{...review,reason:[]}})]) {
    const q = reviewed(source)
    const g = queueGroups(q, now)
    assert.equal(g.check.length, 0)
    assert.equal(g.others.length, 5)
    assert.ok(!coda(q, now).includes('items to check'))
    assert.ok(coda(q, now, {rest:true}).includes('Original note'))
    assert.equal(q.bot.find(b => b.id === 'c')!.item.length, 0)
  }
})

test('Queue: one decision auto-opens; carrier hidden, same host only, only unchecked waits in footer', () => {
  const q = reviewed(report({1:review, 2:{...review, verdict:'scheduled', next:'14:30'}, 3:{...review, verdict:'external', who:'Sam'}}))
  const g = queueGroups(q, now)
  assert.equal(g.count, 1)
  assert.equal(g.today.length, 1)
  assert.equal(g.running.length, 1)
  assert.deepEqual(g.check.map((v:any)=>v.bot), ['Bob'])
  assert.equal(g.scheduled.length, 1)
  assert.equal(g.others.length, 3)
  const html = coda(q, now)
  assert.ok(html.includes('aria-expanded="true"') && html.includes('1 item to check') && html.includes('No news'))
  assert.ok(html.includes('Flagged by the 10:47 review'))
  try {
    impostaLingua('zh-CN')
    assert.ok(coda(q, now).includes('巡检 10:47 标出'))
  } finally { impostaLingua('en') }
  assert.ok(html.includes('1 running in the background · 4 waiting') && html.includes('14:00'))
  assert.ok(!html.includes('data-bot-scelte') && !html.includes('data-action'))
  assert.ok(!coda(q,now,{closed:'b:4'}).includes('aria-expanded="true"'))
  const open = coda(q,now,{aperte:['b:1'],rest:true})
  assert.equal(open.match(/data-action=/g)?.length, 3)
  assert.ok(open.includes('14:30') && open.includes('Sam'))
})
