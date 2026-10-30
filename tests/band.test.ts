import { expect, mock, test } from 'claude-code/testing'

const HOME = '/home/tester'
// Minutes of rainbow steps on the mock clock took over 5 s of real time on a busy machine (3 runs in 5 at 1.2.0).
const SLOW = { timeoutMs: 20000 }
const PROGRESS = JSON.stringify({
  title: 'Docs',
  items: [
    { label: 'Pages', total: 4, countLines: '/data/pages.jsonl' },
    { label: 'Review', note: 'reviewer: reading chapter 2' },
  ],
})

const band = (bodyColumns: number) => ({
  component: 'AbovePrompt' as const,
  props: { hasSurvey: false, isWorking: false, maxRows: 20, bodyColumns, scroll: { firstRow: 0, bodyRows: 19 }, view: {} },
})

test('counts lines into a bar, shows notes and each agent', async ($, on) => {
  // The plugin's reads are answered beneath it: one progress file, a data file of 3 non-empty lines, one agent.
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', ($, e) => ({
    value: e.path === `${HOME}/.cache/progress-band` ? [{ name: 'docs.json', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] : [],
  }))
  on('fs.read', ($, e) => ({ value: e.path.endsWith('docs.json') ? PROGRESS : 'a\nb\n\nc\n' }))
  on('fs.exists', () => ({ value: true }))
  on('clock.now', () => ({ value: 5 * 60000 }))
  on('agent.list', () => ({
    value: [{ id: 'a1', name: 'writer', description: 'Write chapter 8', type: 'teammate', status: 'running' }],
  }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'progress-band', surface, ...band(60) } as never)
    expect(await ui.find({ type: 'Text', text: /3\/4/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /75%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /reviewer: reading chapter 2/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /writer/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /┏━+┓/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▆/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /┌|└/ })).toBeUndefined() // no extra rows of box rules
    await ui.unmount()
  }
})

test('a bar that moved shows sliding stripes while the rainbow runs, then goes still', SLOW, async ($, on) => {
  const clock = mock.clock(on)
  let data = 'a\nb\n\nc\n'
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', ($, e) => ({
    value: e.path === `${HOME}/.cache/progress-band` ? [{ name: 'docs.json', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] : [],
  }))
  on('fs.read', ($, e) => ({ value: e.path.endsWith('docs.json') ? PROGRESS : data }))
  on('fs.exists', () => ({ value: true }))
  let agentStatus = 'idle'
  on('agent.list', () => ({
    value: [{ id: 'a1', name: 'scout', description: 'a job', type: 'teammate', status: agentStatus }],
  }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  // A striped bar is drawn one cell per Text; a still bar is one Text of several cells.
  const stripe = { type: 'Text', text: /^▆$/ } as const
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(60) } as never)
  expect(await ui.find(stripe)).toBeUndefined()

  // A one-letter Text is how a shimmering agent name is drawn; still, the name is plain text.
  const shimmer = { type: 'Text', text: /^s$/ } as const
  expect(await ui.find(shimmer)).toBeUndefined()

  data = 'a\nb\nc\nd\n'
  agentStatus = 'running'
  await clock.advance(5000) // the next poll sees 4/4 and the agent start
  await clock.advance(300) // a few rainbow steps
  expect(await ui.find({ type: 'Text', text: /4\/4/ })).toBeDefined()
  expect(await ui.find(stripe)).toBeDefined()
  expect(await ui.find(shimmer)).toBeDefined()

  await clock.advance(16000) // past the rainbow
  expect(await ui.find(stripe)).toBeUndefined()
  expect(await ui.find(shimmer)).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /4\/4/ })).toBeDefined() // finished, but still shown for a while

  await clock.advance(125000) // past two minutes finished
  expect(await ui.find({ type: 'Text', text: /4\/4/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /reviewer: reading chapter 2/ })).toBeDefined() // a note row never ages out
  await ui.unmount()
})

test('a reopened session does not bring back rows that finished in an earlier one', async ($, on) => {
  // What an earlier session saved: Pages reached 4/4 long ago and its two minutes ran out there.
  const saved: Record<string, unknown> = { 'doneSince:sess-R': { 'Docs/Pages': { at: 0, value: '4|' } } }
  on('session.id', () => ({ value: 'sess-R' }))
  on('store.keys', () => ({ value: Object.keys(saved) }))
  on('store.get', ($, e) => ({ value: saved[e.key] }))
  on('store.set', ($, e) => {
    saved[e.key] = e.value
    return { value: undefined }
  })
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', ($, e) => ({
    value: e.path === `${HOME}/.cache/progress-band/sess-R` ? [{ name: 'docs.json', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] : [],
  }))
  on('fs.read', ($, e) => ({ value: e.path.endsWith('docs.json') ? PROGRESS : 'a\nb\nc\nd\n' }))
  on('fs.exists', () => ({ value: true }))
  on('clock.now', () => ({ value: 60 * 60000 }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(60) } as never)
  expect(await ui.find({ type: 'Text', text: /4\/4/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /reviewer: reading chapter 2/ })).toBeDefined()
  // And it is still on record for the next reopen.
  expect(saved['doneSince:sess-R']).toEqual({ 'Docs/Pages': { at: 0, value: '4|' } })
  await ui.unmount()
})

test('tells Claude how to write progress files, in the folder of whatever computer it runs on', async ($, on) => {
  const cases: [Record<string, string>, string][] = [
    [{ HOME }, `${HOME}/.cache/progress-band/`],
    [{ USERPROFILE: 'C:\\Users\\demo' }, 'C:\\Users\\demo/.cache/progress-band/'], // Windows has no HOME
    // Claude Code's own folder is not where the files go: writes under it are refused as sensitive.
    [{ HOME, CLAUDE_CONFIG_DIR: '/srv/claude-config/' }, `${HOME}/.cache/progress-band/`],
    [{ HOME, PROGRESS_BAND_DIR: '/srv/bands/' }, '/srv/bands/'], // a script's or a test's own folder
  ]
  let env: Record<string, string> = {}
  on('env.get', ($, e) => ({ value: env[e.name] }))
  on('fs.list', () => ({ value: [] }))
  on('agent.list', () => ({ value: [] }))
  on('clock.now', () => ({ value: 0 }))
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  on('command.register', () => ({ value: undefined }))
  on('session.start', ($, e) => e)
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  for (const [vars, dir] of cases) {
    env = vars
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    // The teaching comes beside the session's first prompt, before any work.
    const { context } = (await $.prompt.submit({ text: 'Build it', wait: false, origin: { kind: 'composer' } })) as { context?: string[] }
    expect(context?.[0]).toContain(`This session's own folder is ${dir} `)
    expect(context?.[0]).toContain('countLines')
  }
})

test('the lead gets a row while it works: after 30 s alone, and gone when its turn ends', SLOW, async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('fs.list', () => ({ value: [] }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  // Stands in for the engine's own (empty) band beneath the plugin.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'engine band')
  })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(80) } as never)
  // The row's status text; its name is drawn a letter at a time while the rainbow runs.
  const lead = { type: 'Text', text: /running · \d+m · Add a lead row to the band$/ } as const

  await $.turn.start({ text: '[Image #3] Add a lead row to the band\nand test it', turnId: 't1' })
  await clock.advance(10000) // a quick answer never brings the band up
  expect(await ui.find(lead)).toBeUndefined()

  await clock.advance(25000) // past 30 s of work
  expect(await ui.find(lead)).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Image #3|and test it/ })).toBeUndefined() // first line, no image tags

  // A subagent's turn ending is not the lead's.
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 's1', agentId: 'a9', reason: 'answer' } as never)
  await clock.advance(5000)
  expect(await ui.find(lead)).toBeDefined()

  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await clock.advance(5000)
  expect(await ui.find(lead)).toBeUndefined()
  await ui.unmount()
})

test('a turn already running when the plugin loads still gets a lead row, from the working flag', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('fs.list', () => ({ value: [] }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'engine band')
  })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const working = band(80)
  working.props.isWorking = true
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...working } as never)
  await clock.advance(35000)
  expect(await ui.find({ type: 'Text', text: /^running · \d+m$/ })).toBeDefined() // no prompt known, no " · "
  await ui.unmount()
})

test('a teammate session (launched inside another Claude session) draws no band', async ($, on) => {
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : e.name === 'CLAUDECODE' ? '1' : undefined }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [{ name: 'docs.json', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] }))
  on('fs.read', ($, e) => ({ value: e.path.endsWith('docs.json') ? PROGRESS : 'a\nb\n' }))
  on('fs.exists', () => ({ value: true }))
  on('clock.now', () => ({ value: 0 }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  // Stands in for the engine's own (empty) band beneath the plugin.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'engine band')
  })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(60) } as never)
  expect(await ui.find({ type: 'Text', text: /engine band/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Pages/ })).toBeUndefined()
  await ui.unmount()
})

test("each lead's band shows only its own session's folder, not another session's or the shared top level", async ($, on) => {
  const file = (name: string) => [{ name, kind: 'file', size: 0, mtimeMs: 0, isLink: false }]
  const listings: Record<string, ReturnType<typeof file>> = {
    [`${HOME}/.cache/progress-band`]: file('devrig.json'),
    [`${HOME}/.cache/progress-band/sess-A`]: file('mine.json'),
    [`${HOME}/.cache/progress-band/sess-B`]: file('theirs.json'),
  }
  const doc = (title: string, label: string) => JSON.stringify({ title, items: [{ label, done: 1, total: 2 }] })
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.id', () => ({ value: 'sess-A' }))
  on('fs.list', ($, e) => ({ value: listings[e.path] ?? [] }))
  on('fs.read', ($, e) => ({
    value: e.path.endsWith('mine.json') ? doc('Mine', 'My step') : e.path.endsWith('theirs.json') ? doc('Theirs', 'Their step') : doc('DevRig', 'Drag fix'),
  }))
  on('fs.exists', () => ({ value: true }))
  on('clock.now', () => ({ value: 0 }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(60) } as never)
  expect(await ui.find({ type: 'Text', text: /My step/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Their step/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Drag fix/ })).toBeUndefined()
  await ui.unmount()

  const { context } = (await $.prompt.submit({ text: 'Build it', wait: false, origin: { kind: 'composer' } })) as { context?: string[] }
  expect(context?.join('\n')).toContain(`This session's own folder is ${HOME}/.cache/progress-band/sess-A/ `)
})

test('a teammate that was handed no folder is told nothing and writes nothing', async ($, on) => {
  const writes: string[] = []
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : e.name === 'CLAUDECODE' ? '1' : undefined }))
  on('session.id', () => ({ value: 'sess-T' }))
  on('session.start', ($, e) => e)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('fs.write', ($, e) => {
    writes.push(e.path)
    return { value: undefined }
  })
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const submitted = (await $.prompt.submit({ text: 'Review the parser', wait: false, origin: { kind: 'peer' } } as never)) as { context?: string[] }
  expect(submitted.context).toBeUndefined()
  await $.turn.start({ text: 'Review the parser', turnId: 't1' })
  const told: string[] = []
  for (let i = 0; i < 15; i++) told.push(...((await $.tool.call({ tool: 'Read', file_path: '/a' } as never)).context ?? []))
  expect(told).toEqual([])
  expect(writes).toEqual([])
})

test("one session's band leaves other sessions' finished-row clocks alone", async ($, on) => {
  // Session A finished "My step" earlier; its clock is in the plugin store, which every session shares.
  const saved: Record<string, unknown> = {}
  on('store.get', ($, e) => ({ value: saved[e.key] }))
  on('store.set', ($, e) => {
    saved[e.key] = e.value
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(saved) }))
  on('store.delete', ($, e) => {
    delete saved[e.key]
    return { value: undefined }
  })
  const doneA = { 'Mine/My step': { at: 0, value: '2|' } }
  saved['doneSince'] = doneA // what 1.1.0 stored in one shared key
  saved['doneSince:sess-A'] = doneA // session A's own
  const file = (name: string) => [{ name, kind: 'file', size: 0, mtimeMs: 0, isLink: false }]
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.id', () => ({ value: 'sess-B' }))
  on('fs.list', ($, e) => ({ value: e.path === `${HOME}/.cache/progress-band/sess-B` ? file('b.json') : [] }))
  on('fs.read', () => ({ value: JSON.stringify({ title: 'Theirs', items: [{ label: 'Their step', done: 2, total: 2 }] }) }))
  on('fs.exists', () => ({ value: true }))
  on('clock.now', () => ({ value: 60 * 60000 }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  // Session A's clocks are untouched, B keeps its own, and 1.1.0's shared key is gone.
  expect(saved['doneSince:sess-A']).toEqual(doneA)
  expect(Object.keys(saved['doneSince:sess-B'] as object)).toEqual(['Theirs/Their step'])
  expect(saved['doneSince']).toBeUndefined()
})

test("a session's finished-row clocks are kept while its folder is in the new place, and dropped when only the old one is", async ($, on) => {
  const saved: Record<string, unknown> = { 'doneSince:live': { 'X/Y': { at: 0, value: '1|' } }, 'doneSince:moved': { 'X/Y': { at: 0, value: '1|' } } }
  on('store.get', ($, e) => ({ value: saved[e.key] }))
  on('store.set', ($, e) => {
    saved[e.key] = e.value
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(saved) }))
  on('store.delete', ($, e) => {
    delete saved[e.key]
    return { value: undefined }
  })
  // `live` has a folder under ~/.cache/progress-band; `moved` only under 1.2's ~/.claude/progress, no longer read.
  const folders = new Set([`${HOME}/.cache/progress-band/live`, `${HOME}/.claude/progress/moved`])
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.id', () => ({ value: 'sess-C' }))
  on('fs.list', () => ({ value: [] }))
  on('fs.exists', ($, e) => ({ value: folders.has(e.path) }))
  on('clock.now', () => ({ value: 0 }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('clock.every', () => ({ value: { cancel: () => {} } }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  expect(saved['doneSince:live']).toBeDefined()
  expect(saved['doneSince:moved']).toBeUndefined()
})
