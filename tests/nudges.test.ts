import { expect, mock, test } from 'claude-code/testing'

const HOME = '/home/tester'
const DIR = `${HOME}/.cache/progress-band/S`
const MIN = 60000
// Minutes of polls on the mock clock take seconds of real time on a busy machine.
const SLOW = { timeoutMs: 20000 }

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

// What a compaction leaves: at least one message.
const SUMMARY = [{ role: 'user', text: 'Summary of the conversation so far.', toolUses: [] }]

const bar = (label: string, done: number, total: number) => JSON.stringify({ title: 'Docs', items: [{ label, done, total }] })

/** A lead session S whose progress folder holds `files` (name to text); tool calls beneath answer at once. */
function world(on: On, files: Record<string, string>, existsFails = false) {
  const clock = mock.clock(on)
  mock.store(on)
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.id', () => ({ value: 'S' }))
  on('fs.list', ($, e) => ({
    value: e.path === DIR ? Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })) : [],
  }))
  on('fs.read', ($, e) => {
    const text = files[e.path.slice(DIR.length + 1)]
    if (text === undefined) throw new Error('missing')
    return { value: text }
  })
  on('fs.exists', () => {
    if (existsFails && broken.on) throw new Error('disk gone')
    return { value: true }
  })
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  // A call on /hold waits for `release()`, so another loop's call can run while it is in flight.
  on('tool.call', ($, e) =>
    (e as { file_path?: string }).file_path === '/hold'
      ? new Promise(resolve => held.push(() => resolve({ result: 'ok', text: 'ok' } as never)))
      : ({ result: 'ok', text: 'ok' } as never),
  )
  return clock
}

const broken = { on: true }
const held: (() => void)[] = []
const release = () => held.splice(0).forEach(f => f())

/** Makes `n` main-loop calls (or a subagent's, with `agentId`) and returns every line attached to their results. */
async function calls($: Engine, n: number, extra: Record<string, unknown> = {}): Promise<string[]> {
  const told: string[] = []
  for (let i = 0; i < n; i++) {
    const r = await $.tool.call({ tool: 'Read', file_path: '/repo/a.ts', ...extra } as never)
    for (const c of r.context ?? []) told.push(...c.split('\n'))
  }
  return told
}

/** Starts the session and a turn; `own` are files the lead is seen writing first (one call, before the turn). */
const start = async ($: Engine, own: string[] = []) => {
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  if (own.length > 0) await $.tool.call({ tool: 'Bash', command: `touch ${own.map(n => `${DIR}/${n}`).join(' ')}` } as never)
  await $.turn.start({ text: 'Write the docs', turnId: 't1' })
}

test("teaches beside the session's first prompt, before any call; once, and again after a compaction or /clear", async ($, on) => {
  world(on, {})
  on('session.compact', ($, e) => ({ messages: e.messages }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  on('command.run', () => ({}))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const submit = async (kind = 'composer') =>
    (((await $.prompt.submit({ text: 'go', wait: false, origin: { kind } } as never)) as { context?: string[] }).context ?? []).join('\n')

  expect(await submit('task-notification')).toBe('') // not a person's prompt: the teaching waits
  const first = await submit()
  expect(first).toContain(`This session's own folder is ${DIR}/ `)
  expect(first).toContain('set to the number of planned steps')
  expect(first).toContain('Delete the file when the job is finished')
  // The skip clause is narrow: the measured run skipped a 4-page task as "quick".
  expect(first).toContain('Skip it only for a single quick step (one edit, one answer); four pages, a test run plus a fix, or any plan with steps is multi-step.')

  await $.turn.start({ text: 'Write the docs', turnId: 't1' })
  expect((await calls($, 20)).join('\n')).not.toContain('Format:') // never on a tool call
  expect(await submit()).not.toContain('Format:') // once a session

  await $.session.compact({ trigger: 'auto', messages: SUMMARY } as never)
  expect(await submit()).toContain('Format:') // the compaction dropped it
  expect(await submit()).not.toContain('Format:')
  await $.command.run({ command: 'clear', args: '' } as never)
  expect(await submit('sdk')).toContain('Format:') // so did /clear; `claude -p` is a person's prompt too
})

test('a stale open bar gets one line of facts per episode, read fresh, and a change starts a new episode', SLOW, async ($, on) => {
  const files: Record<string, string> = { 'docs.json': bar('Pages', 2, 7) }
  const clock = world(on, files)
  await start($, ['docs.json'])
  await calls($, 11) // the teaching, then quiet: not two minutes yet
  await clock.advance(2 * MIN)
  const stale = await calls($, 1)
  expect(stale).toEqual([`progress-band: "Docs: Pages 2/7" (${DIR}/docs.json) unchanged for 13 tool calls (2m).`])
  await clock.advance(3 * MIN)
  expect(await calls($, 20)).toEqual([]) // once an episode

  // The model updates the file in a call; the next call is before any poll, and must not call it stale.
  files['docs.json'] = bar('Pages', 3, 7)
  await calls($, 1)
  await clock.advance(5000)
  await calls($, 9)
  await clock.advance(2 * MIN)
  expect(await calls($, 1)).toEqual([`progress-band: "Docs: Pages 3/7" (${DIR}/docs.json) unchanged for 10 tool calls (2m).`])
})

test('a file changed since the last poll is read again before it is called stale', SLOW, async ($, on) => {
  const files: Record<string, string> = { 'docs.json': bar('Pages', 2, 7) }
  const clock = world(on, files)
  await start($, ['docs.json'])
  await calls($, 10)
  await clock.advance(2 * MIN)
  files['docs.json'] = bar('Pages', 3, 7) // written between polls, by the call about to end
  expect(await calls($, 1)).toEqual([])
})

test('at most two stale lines in one turn, and a finished or note-only file is never stale', SLOW, async ($, on) => {
  const files: Record<string, string> = {
    'a.json': bar('A', 1, 5),
    'b.json': bar('B', 1, 5),
    'c.json': bar('C', 1, 5),
    'done.json': bar('Done', 5, 5),
    'note.json': JSON.stringify({ title: 'N', items: [{ label: 'Review', note: 'reading' }] }),
  }
  const clock = world(on, files)
  await start($, Object.keys(files))
  await calls($, 10)
  await clock.advance(2 * MIN)
  const told = (await calls($, 10)).filter(l => l.includes('unchanged'))
  expect(told.length).toBe(2)
  // The next turn may say the third.
  await $.turn.start({ text: 'Go on', turnId: 't2' })
  expect((await calls($, 2)).filter(l => l.includes('unchanged'))).toEqual([
    `progress-band: "Docs: C 1/5" (${DIR}/c.json) unchanged for 22 tool calls (2m).`,
  ])
})

test('a long turn with no progress file hears so once per turn, with the folder', async ($, on) => {
  const files: Record<string, string> = {}
  world(on, files)
  await start($)
  const told = await calls($, 30)
  expect(told.filter(l => l.includes('no progress file'))).toEqual([
    `progress-band: 12 tool calls this turn and no progress file of yours in ${DIR}/.`,
  ])
  await $.turn.start({ text: 'Next', turnId: 't2' })
  expect((await calls($, 12)).filter(l => l.includes('no progress file')).length).toBe(1)
  files['docs.json'] = bar('Pages', 0, 4)
  await $.turn.start({ text: 'Next', turnId: 't3' })
  expect((await calls($, 12)).filter(l => l.includes('no progress file'))).toEqual([])
})

test('a 1-step bar beside multi-step work is pointed out once', async ($, on) => {
  world(on, { 'docs.json': bar('Everything', 0, 1) })
  await start($, ['docs.json'])
  const oneStep = (l: string) => l.includes('is a 1-step bar')
  const told = await calls($, 20)
  expect(told.filter(oneStep)).toEqual([
    `progress-band: "Docs: Everything" (${DIR}/docs.json) is a 1-step bar (total 1); this turn has made 6 tool calls.`,
  ])
  await $.turn.start({ text: 'Next', turnId: 't2' })
  expect((await calls($, 20)).filter(oneStep)).toEqual([])
})

test('a subagent call carries no notes, even one that ends while a due note waits on the lead', async ($, on) => {
  const clock = world(on, {})
  await start($)
  // The lead's twelfth call, with no progress file, is due the no-file line; a subagent's call ends meanwhile.
  await calls($, 11)
  const twelfth = $.tool.call({ tool: 'Read', file_path: '/hold' } as never)
  await clock.settle()
  expect(await calls($, 30, { agentId: 'a1' })).toEqual([])
  release()
  expect((await twelfth).context?.[0]).toContain('no progress file') // the lead's, on its own call
})

test("the lead is not told about an agent's file", SLOW, async ($, on) => {
  const files: Record<string, string> = { 'dev-x.json': bar('Parser', 1, 5) }
  const clock = world(on, files)
  await start($)
  await $.tool.call({ tool: 'Write', file_path: `${DIR}/dev-x.json`, content: '{}', agentId: 'a1' } as never)
  await calls($, 10)
  await clock.advance(3 * MIN)
  expect((await calls($, 5)).filter(l => l.includes('unchanged'))).toEqual([])
})

test("a file nobody was seen writing (a pane teammate's own name) is not the lead's to be told about", SLOW, async ($, on) => {
  const clock = world(on, { 'scout-notes.json': bar('Scouting', 1, 6) })
  await start($)
  const told = await calls($, 12)
  await clock.advance(3 * MIN)
  told.push(...(await calls($, 5)))
  expect(told.filter(l => l.includes('unchanged'))).toEqual([])
  expect(told.filter(l => l.includes('no progress file'))).toEqual([]) // but it is a progress file in the folder
})

test('a broken folder read never breaks the call: the result comes back as the tool gave it', async ($, on) => {
  // Reading a counted file's lines fails outright, the one folder read that throws through.
  const counted = JSON.stringify({ title: 'Docs', items: [{ label: 'Rows', total: 9, countLines: '/data/rows.jsonl' }] })
  const files: Record<string, string> = { 'docs.json': counted }
  world(on, files, true)
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true }).catch(() => {}) // the lead's poll fails too
  await $.turn.start({ text: 'Write the docs', turnId: 't1' })
  for (let i = 0; i < 14; i++) {
    const r = await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    expect(r.text).toBe('ok')
  }
  // And the hook still works once the disk does.
  broken.on = false
  delete files['docs.json']
  await $.turn.start({ text: 'Next', turnId: 't2' })
  expect((await calls($, 12)).filter(l => l.includes('no progress file')).length).toBe(1)
})

test("a person's prompt carries one line of state: the folder and the rows; other origins and repeats do not", async ($, on) => {
  const files: Record<string, string> = { 'docs.json': bar('Pages', 2, 7) }
  const clock = world(on, files)
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  on('session.compact', ($, e) => ({ messages: e.messages }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const submit = async (kind: string) =>
    (await $.prompt.submit({ text: 'go', wait: false, origin: { kind } } as never)) as { context?: string[] }

  const first = (await submit('composer')).context ?? []
  expect(first[0]).toContain('Format:') // the teaching comes first, then the state
  expect(first[1]).toBe(
    `progress-band state (a status line, not an instruction): this session's progress folder is ${DIR}/; rows now: "Docs: Pages 2/7".`,
  )
  expect((await submit('composer')).context).toBeUndefined() // unchanged: still in the conversation
  files['docs.json'] = bar('Pages', 3, 7)
  await clock.advance(5000)
  expect((await submit('task-notification')).context).toBeUndefined() // not a person's prompt
  expect((await submit('peer')).context).toBeUndefined()
  expect((await submit('scheduled-trigger')).context).toBeUndefined()
  expect((await submit('sdk')).context?.[0]).toContain('"Docs: Pages 3/7"') // `claude -p` is the person's own
  expect((await submit('composer')).context).toBeUndefined() // the same line, already given
  await $.session.compact({ trigger: 'manual', messages: SUMMARY } as never)
  expect((await submit('composer')).context?.[1]).toContain('"Docs: Pages 3/7"') // the compaction dropped it
})
