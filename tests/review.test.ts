import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// One test per bug found in the 2026-12-22 review; each fails on 1.3.0, but the second, which guards the first.

const HOME = '/home/tester'
const DIR = `${HOME}/.cache/progress-band/5e55-10n`
const MIN = 60000
const SLOW = { timeoutMs: 20000 }
const SUMMARY = [{ role: 'user', text: 'Summary of the conversation so far.', toolUses: [] }]

const props = (isWorking = false) => ({
  hasSurvey: false, isWorking, maxRows: 20, bodyColumns: 120, scroll: { firstRow: 0, bodyRows: 19 }, view: {},
})
const bar = (title: string, label: string, done: number, total: number) => JSON.stringify({ title, items: [{ label, done, total }] })

type Agent = { id: string; name: string; description: string; type: string; status: string }

/** What a test answers in place of the world's own: an engine call may be hooked only once in a test. */
type Over = {
  env?: () => void
  id?: () => string
  exists?: (path: string) => boolean
  stat?: () => { size: number; mtimeMs: number }
  read?: (path: string, range: { offset?: number; length?: number }) => string | undefined
}

function world(on: On, files: Record<string, string> = {}, agents: Agent[] = [], teammate = false, over: Over = {}) {
  const clock = mock.clock(on)
  mock.store(on)
  const writes: string[] = []
  const registered = { done: false } // session.start has its folder; what follows is the first poll
  on('env.get', ($, e) => {
    over.env?.()
    return { value: e.name === 'HOME' ? HOME : e.name === 'CLAUDECODE' && teammate ? '1' : undefined }
  })
  on('session.id', () => ({ value: over.id?.() ?? '5e55-10n' }))
  on('fs.list', ($, e) => ({
    value: e.path === DIR ? Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })) : [],
  }))
  on('fs.read', ($, e) => ({ value: over.read?.(e.path, e as never) ?? files[e.path.slice(DIR.length + 1)] ?? '' }) as never)
  on('fs.exists', ($, e) => ({ value: over.exists?.(e.path) ?? true }))
  on('fs.stat', () => {
    if (over.stat === undefined) throw new Error('no stat')
    return { value: { kind: 'file', isLink: false, ...over.stat() } } as never
  })
  on('fs.write', ($, e) => {
    writes.push(e.path)
    return { value: undefined }
  })
  on('agent.list', () => ({ value: agents as never }))
  on('session.start', ($, e) => e)
  on('command.register', () => {
    registered.done = true
    return { value: undefined } as never
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('session.compact', ($, e) => ({ messages: e.messages }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }) as never)
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'engine band') as never
  })
  return { clock, writes, registered }
}

const begin = ($: Engine) => $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
const mount = ($: Engine, isWorking = false) =>
  $.ui.mount({ plugin: 'progress-band', surface: 'terminal', component: 'AbovePrompt', props: props(isWorking) } as never)
const row = (text: RegExp) => ({ type: 'Text', text }) as const

async function calls($: Engine, n: number, extra: Record<string, unknown> = {}): Promise<string> {
  const told: string[] = []
  for (let i = 0; i < n; i++) told.push(...((await $.tool.call({ tool: 'Read', file_path: '/a', ...extra } as never)).context ?? []))
  return told.join('\n')
}

test('an idle compaction raises the working flag with no turn: the lead row leaves when the flag drops', SLOW, async ($, on) => {
  const { clock } = world(on)
  await begin($)
  const ui = await mount($)
  await ui.redraw(props(true) as never)
  await clock.advance(35000)
  expect(await ui.find(row(/^running · \d+m$/))).toBeDefined()
  await ui.redraw(props(false) as never)
  await clock.advance(5000)
  expect(await ui.find(row(/^running/))).toBeUndefined()
  await ui.unmount()
})

test('the flag dropping late or early does not end a turn that turn.start began', SLOW, async ($, on) => {
  const { clock } = world(on)
  await begin($)
  const ui = await mount($, true)
  await $.turn.start({ text: '', turnId: 't1' }) // a continuation takes over the turn the flag began
  await ui.redraw(props(false) as never)
  await clock.advance(35000)
  expect(await ui.find(row(/^running · \d+m$/))).toBeDefined()
  await ui.unmount()
})

test("a subagent's turn is not the lead's: not its row, its task or its counts", SLOW, async ($, on) => {
  const { clock } = world(on)
  await begin($)
  const ui = await mount($)
  await $.turn.start({ text: 'Lead task', turnId: 't1' })
  await calls($, 8)
  await $.turn.start({ text: 'Agent task', turnId: 's1', agentId: 'a1' })
  expect(await calls($, 4)).toContain('12 tool calls this turn') // the count went on
  await clock.advance(35000)
  expect(await ui.find(row(/^running · 1m · Lead task · 12 calls/))).toBeDefined()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await $.turn.start({ text: 'Woken agent', turnId: 's2', agentId: 'a1' }) // after the lead stopped
  await clock.advance(40000)
  expect(await ui.find(row(/^running/))).toBeUndefined()
  await ui.unmount()
})

test("a teammate keeps its own file when its subagent's turn starts with another", async ($, on) => {
  const { writes } = world(on, {}, [], true)
  await begin($)
  const prompt = (file: string) => `Go.\n\nprogress-band folder: ${DIR}\nprogress-band file: ${file}\n`
  await $.turn.start({ text: prompt('mate.json'), turnId: 't1' })
  await $.turn.start({ text: prompt('helper.json'), turnId: 's1', agentId: 'a1' })
  await calls($, 1)
  expect(writes).toEqual([`${DIR}/.activity/mate.json`])
})

test('a file that is `null`, or has a null row, does not stop the band', async ($, on) => {
  world(on, { 'a.json': 'null', 'b.json': '{"items":[null,{"label":"Kept","note":"here"}]}', 'c.json': bar('C', 'Steps', 1, 4) })
  await begin($)
  const ui = await mount($)
  expect(await ui.find(row(/1\/4/))).toBeDefined()
  expect(await ui.find(row(/^Kept/))).toBeDefined()
  await ui.unmount()
})

for (const [how, command] of [
  ['a variable', `P=${DIR}; echo '{}' > $P/job.json`],
  ['cd', `cd ${DIR} && echo '{}' > job.json`],
  ['~', "echo '{}' > ~/.cache/progress-band/5e55-10n/job.json"],
] as const) {
  test(`a file written through ${how} is the lead's own, and its stale bar is pointed out`, SLOW, async ($, on) => {
    const { clock } = world(on, { 'job.json': bar('Job', 'Steps', 1, 4) })
    await begin($)
    await $.turn.start({ text: 'Go', turnId: 't1' })
    await calls($, 1, { tool: 'Bash', command })
    await calls($, 10)
    await clock.advance(2 * MIN)
    expect(await calls($, 1)).toContain('"Job: Steps 1/4"')
  })
}

test('a finished file left from an earlier job does not hide that this turn has none', async ($, on) => {
  const files: Record<string, string> = { 'old.json': bar('Old', 'Steps', 4, 4) }
  const { clock } = world(on, files)
  await begin($)
  await $.turn.start({ text: 'Go', turnId: 't1' })
  expect(await calls($, 12)).toContain(`12 tool calls this turn and no unfinished progress file of yours in ${DIR}/.`)
  // One finished during this turn is this turn's.
  await $.turn.start({ text: 'Go', turnId: 't2' })
  files['new.json'] = bar('New', 'Steps', 3, 3)
  await clock.advance(5000)
  expect(await calls($, 12)).not.toContain('progress file')
})

test('a compaction in the middle of a turn: the next call teaches again, once; an idle one waits for the prompt', async ($, on) => {
  world(on)
  await begin($)
  const submit = async (kind: string) =>
    (((await $.prompt.submit({ text: 'go', wait: false, origin: { kind } } as never)) as { context?: string[] }).context ?? []).join('\n')
  expect(await submit('bridge')).toContain('Format:') // a prompt from the person's phone is a person's prompt
  await $.turn.start({ text: 'Go', turnId: 't1' })
  await $.session.compact({ trigger: 'auto', messages: SUMMARY } as never)
  expect(await calls($, 1)).toContain('Format:')
  expect(await calls($, 5)).not.toContain('Format:')
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await $.session.compact({ trigger: 'auto', messages: SUMMARY } as never)
  expect(await calls($, 1)).not.toContain('Format:')
  expect(await submit('composer')).toContain('Format:')
})

test('two agents with one long task get two files', async ($, on) => {
  world(on)
  const files: string[] = []
  on('agent.spawn', ($, e) => {
    files.push(/progress-band file: (.*)/.exec(e.prompt)![1]!)
    return { model: 'haiku', agentId: 'a' } as never
  })
  await begin($)
  for (const id of ['toolu_aaaa', 'toolu_bbbb']) {
    await $.agent.spawn({
      tool_use_id: id, prompt: 'p', description: 'Verify the progress band changes in headless sessions', subagentType: 'general-purpose',
      provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: true, fork: false,
    } as never)
  }
  expect(files.map(f => f.slice(-10))).toEqual(['-aaaa.json', '-bbbb.json'])
})

test('a line break in a note, label or title stays on its row', async ($, on) => {
  world(on, { 'a.json': JSON.stringify({ title: 'One\ntwo', items: [{ label: 'La\nbel', note: 'first\nsecond' }] }), 'b.json': bar('B', 'S', 1, 2) })
  await begin($)
  const ui = await mount($)
  expect(await ui.find(row(/^One two$/))).toBeDefined()
  expect(await ui.find(row(/^La bel +first second$/))).toBeDefined()
  await ui.unmount()
})

test('two rows with one title and label keep their own clocks: each finished one leaves', SLOW, async ($, on) => {
  const { clock } = world(on, { 'a.json': bar('Job', 'Steps', 2, 2), 'b.json': bar('Job', 'Steps', 5, 5), 'c.json': bar('Job', 'Other', 1, 9) })
  await begin($)
  const ui = await mount($)
  await clock.advance(130000)
  expect(await ui.find(row(/2\/2|5\/5/))).toBeUndefined()
  expect(await ui.find(row(/1\/9/))).toBeDefined()
  await ui.unmount()
})

test("a finished agent's run time stops, and goes on if it is resumed", SLOW, async ($, on) => {
  const agents = [{ id: 'a1', name: 'dev-x', description: 'Parser', type: 'general-purpose', status: 'running' }]
  const { clock } = world(on, {}, agents)
  await begin($)
  const ui = await mount($)
  await clock.advance(2 * MIN)
  agents[0]!.status = 'completed'
  await clock.advance(3 * MIN)
  expect(await ui.find(row(/^completed · 2m · Parser$/))).toBeDefined()
  agents[0]!.status = 'running'
  await clock.advance(5000)
  expect(await ui.find(row(/^running · 5m · Parser$/))).toBeDefined()
  await ui.unmount()
})

test('a counted path the engine refuses is an error row; the other files and the polls go on', SLOW, async ($, on) => {
  const files: Record<string, string> = {
    'a.json': JSON.stringify({ title: 'A', items: [{ label: 'Rows', total: 9, countLines: '/net/share/f' }] }),
    'b.json': bar('B', 'Steps', 1, 4),
  }
  const exists = (path: string) => {
    if (path.startsWith('/net/')) throw new Error('a network location')
    return true
  }
  const { clock } = world(on, files, [], false, { exists })
  await begin($)
  const ui = await mount($)
  expect(await ui.find(row(/^Rows: cannot read \/net\/share\/f$/))).toBeDefined()
  expect(await ui.find(row(/1\/4/))).toBeDefined()
  files['b.json'] = bar('B', 'Steps', 2, 4)
  await clock.advance(5000)
  expect(await ui.find(row(/2\/4/))).toBeDefined()
  await ui.unmount()
})

test('a first poll that fails outright leaves the polls running', SLOW, async ($, on) => {
  let isBroken = true
  const env = () => {
    if (isBroken && w.registered.done) throw new Error('not now')
  }
  const w = world(on, { 'b.json': bar('B', 'Steps', 1, 4) }, [], false, { env })
  await begin($)
  isBroken = false
  const ui = await mount($)
  await w.clock.advance(5000)
  expect(await ui.find(row(/1\/4/))).toBeDefined()
  await ui.unmount()
})

test('a reload after /clear changed the session id keeps the folder, and a still frame', SLOW, async ($, on) => {
  let id = '5e55-10n'
  const files = { 'a.json': bar('A', 'Steps', 1, 4) }
  const { clock } = world(on, files, [], false, { id: () => id })
  await begin($)
  const ui = await mount($)
  // A reload loses the rainbow's timer while its step stays in $.state: a corner drawn alone is a rainbow's.
  files['a.json'] = bar('A', 'Steps', 2, 4)
  await clock.advance(5300)
  expect(await ui.find(row(/^┏$/))).toBeDefined()
  id = 'another-id'
  await begin($)
  expect(await ui.find(row(/2\/4/))).toBeDefined()
  expect(await ui.find(row(/^┏$/))).toBeUndefined()
  await ui.unmount()
})

test('a second agent under a name in use gets the file its row is listed under; a resumed one is left alone', async ($, on) => {
  const agents: Agent[] = [{ id: 'a1', name: 'scout', description: '', type: 'teammate', status: 'idle' }]
  world(on, {}, agents)
  const prompts: string[] = []
  on('agent.spawn', ($, e) => {
    prompts.push(e.prompt)
    return { model: 'haiku', agentId: 'a' } as never
  })
  await begin($)
  const spawn = (over: object) =>
    $.agent.spawn({
      tool_use_id: 'toolu_aaaa', prompt: 'p', description: 'd', subagentType: 'general-purpose', name: 'scout',
      provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: true, fork: false, ...over,
    } as never)
  await spawn({ isTeammate: true })
  expect(prompts[0]).toContain('progress-band file: scout-2.json')
  await spawn({ resume: { agentId: 'a1' } })
  expect(prompts[1]).toBe('p')
  agents[0]!.status = 'killed' // the name is free again
  await spawn({ isTeammate: true })
  expect(prompts[2]).toContain('progress-band file: scout.json')
})

for (const [how, extra] of [
  ['Read', { tool: 'Read', file_path: `${DIR}/shots.json` }],
  ['cat', { tool: 'Bash', command: `cat ${DIR}/shots.json 2>/dev/null` }],
] as const) {
  test(`reading another's file with ${how} does not make it the lead's`, SLOW, async ($, on) => {
    const { clock } = world(on, { 'shots.json': bar('Shots', 'Steps', 1, 4) })
    await begin($)
    await $.turn.start({ text: 'Go', turnId: 't1' })
    await calls($, 1, extra)
    await calls($, 10)
    await clock.advance(2 * MIN)
    expect(await calls($, 1)).not.toContain('unchanged')
  })
}

test('a counted file over one read is counted in ranges, and read again only when it changed', SLOW, async ($, on) => {
  const MB4 = 4 * 1024 * 1024
  // Three lines: the second runs across the end of the first range.
  const ranges = ['one\ntw', 'o\n\nthree\n']
  let reads = 0
  let mtimeMs = 1
  const files = { 'a.json': JSON.stringify({ title: 'A', items: [{ label: 'Rows', total: 9, countLines: '/data/rows' }] }) }
  const { clock } = world(on, files, [], false, {
    stat: () => ({ size: MB4 + 10, mtimeMs }),
    read: (path, { offset, length }) => {
      if (path !== '/data/rows') return undefined
      reads += 1
      if (length === undefined || length > MB4) throw new Error('over 4 MiB')
      return ranges[(offset ?? 0) / MB4]!
    },
  })
  await begin($)
  const ui = await mount($)
  expect(await ui.find(row(/3\/9/))).toBeDefined()
  await clock.advance(20000)
  expect(reads).toBe(2)
  mtimeMs = 2
  await clock.advance(5000)
  expect(reads).toBe(4)
  await ui.unmount()
})

test('a file caught half-written does not bring its finished rows back', SLOW, async ($, on) => {
  const files: Record<string, string> = { 'a.json': bar('A', 'Steps', 4, 4), 'b.json': bar('B', 'Other', 1, 9) }
  const { clock } = world(on, files)
  await begin($)
  const ui = await mount($)
  await clock.advance(130000)
  expect(await ui.find(row(/4\/4/))).toBeUndefined()
  files['a.json'] = '{"title":"A","it'
  await clock.advance(5000)
  files['a.json'] = bar('A', 'Steps', 4, 4)
  await clock.advance(5000)
  expect(await ui.find(row(/4\/4/))).toBeUndefined()
  await ui.unmount()
})

test("a turn begun by a background task's end shows the notice's summary, not its markup", SLOW, async ($, on) => {
  const { clock } = world(on)
  await begin($)
  const ui = await mount($)
  const text = '<task-notification>\n<task-id>a6</task-id>\n<summary>Agent "Docs" finished</summary>\n</task-notification>'
  await $.turn.start({ text, turnId: 't1' })
  await clock.advance(35000)
  expect(await ui.find(row(/^running · \d+m · Agent "Docs" finished$/))).toBeDefined()
  await ui.unmount()
})
