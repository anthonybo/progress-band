import { expect, mock, test } from 'claude-code/testing'

const HOME = '/home/tester'
const LEAD_DIR = `${HOME}/.cache/progress-band/LEAD`
const MIN = 60000
const SLOW = { timeoutMs: 20000 }

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

const band = (bodyColumns: number) => ({
  component: 'AbovePrompt' as const,
  props: { hasSurvey: false, isWorking: false, maxRows: 20, bodyColumns, scroll: { firstRow: 0, bodyRows: 19 }, view: {} },
})

const spawn = (over: Record<string, unknown>) =>
  ({
    tool_use_id: 'toolu_01AbCd',
    prompt: 'Build the parser.',
    description: 'Build the parser',
    subagentType: 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    ...over,
  }) as never

/** A session (the lead, or with `teammate` a pane teammate's own process) over an in-memory disk. */
function world(on: On, files: Record<string, string>, teammate = false) {
  const clock = mock.clock(on)
  mock.store(on)
  const writes: { path: string; text: string }[] = []
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : e.name === 'CLAUDECODE' && teammate ? '1' : undefined }))
  on('session.id', () => ({ value: teammate ? 'MATE' : 'LEAD' }))
  on('fs.list', ($, e) => {
    const prefix = `${e.path}/`
    const names = new Map<string, 'file' | 'dir'>()
    for (const path of Object.keys(files)) {
      if (!path.startsWith(prefix)) continue
      const rest = path.slice(prefix.length).split('/')
      names.set(rest[0]!, rest.length > 1 ? 'dir' : 'file')
    }
    return { value: [...names].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })) }
  })
  on('fs.read', ($, e) => {
    if (files[e.path] === undefined) throw new Error('missing')
    return { value: files[e.path]! }
  })
  on('fs.write', ($, e) => {
    writes.push({ path: e.path, text: e.text })
    files[e.path] = e.text
    return { value: undefined }
  })
  on('fs.exists', ($, e) => ({ value: files[e.path] !== undefined }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  return { clock, writes }
}

async function calls($: Engine, n: number, extra: Record<string, unknown> = {}): Promise<string[]> {
  const told: string[] = []
  for (let i = 0; i < n; i++) {
    const r = await $.tool.call({ tool: 'Bash', command: 'npm test', description: 'Run the tests', ...extra } as never)
    for (const c of r.context ?? []) told.push(...c.split('\n'))
  }
  return told
}

const block = (file: string) => `Build the parser.\n\nprogress-band folder: ${LEAD_DIR}\nprogress-band file: ${file}\n`

test("each agent's prompt names the lead's folder and its own file; a workflow agent's is left alone", async ($, on) => {
  world(on, {})
  on('agent.list', () => ({ value: [] }))
  const prompts: string[] = []
  on('agent.spawn', ($, e) => {
    prompts.push(e.prompt)
    return { model: 'haiku', agentId: 'a1' }
  })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn({ name: 'Dev X', isTeammate: true }))
  await $.agent.spawn(spawn({}))
  await $.agent.spawn(spawn({ workflow: { runId: 'wf_1', agentIndex: 1 } }))

  expect(prompts[0]).toStartWith(block('dev-x.json'))
  expect(prompts[0]).toContain(`write ${LEAD_DIR}/dev-x.json before step 1 as {"title":"Dev X","items":[{"label":"Steps","done":0,"total":<planned steps>}]}`)
  expect(prompts[0]).toContain('delete the file when you finish')
  expect(prompts[1]).toContain('progress-band file: build-the-parser-abcd.json') // unnamed: the task, made unique
  expect(prompts[2]).toBe('Build the parser.')
})

test("the lead is not told its agent's bar went stale: the agent keeps it", SLOW, async ($, on) => {
  const files: Record<string, string> = {
    [`${LEAD_DIR}/dev-x.json`]: JSON.stringify({ title: 'Dev X', items: [{ label: 'Steps', done: 1, total: 5 }] }),
  }
  const { clock } = world(on, files)
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'a1' }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  await $.agent.spawn(spawn({ name: 'dev-x', isTeammate: true }))
  await $.turn.start({ text: 'Run the team', turnId: 't1' })
  await calls($, 12)
  await clock.advance(3 * MIN)
  expect((await calls($, 5)).filter(l => l.includes('unchanged'))).toEqual([])
})

test('a pane teammate learns its folder from its first prompt and is taught and nudged about its own file only', SLOW, async ($, on) => {
  const files: Record<string, string> = {
    [`${LEAD_DIR}/lead-plan.json`]: JSON.stringify({ title: 'Plan', items: [{ label: 'Steps', done: 1, total: 9 }] }),
  }
  const { clock } = world(on, files, true)
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: block('dev-x.json'), turnId: 't1' })
  const taught = await calls($, 3)
  expect(taught[0]).toContain(`Your file there is ${LEAD_DIR}/dev-x.json`)

  // Its own bar, written by its own call: stale after ten calls and two minutes. The lead's never is.
  // (A teammate has no poll: it reads the folder at most every 5 s, so it first sees the file a call later.)
  files[`${LEAD_DIR}/dev-x.json`] = JSON.stringify({ title: 'dev-x', items: [{ label: 'Steps', done: 1, total: 4 }] })
  await calls($, 1, { command: `echo '{}' > ${LEAD_DIR}/dev-x.json` })
  await clock.advance(5000)
  await calls($, 10)
  await clock.advance(2 * MIN)
  expect((await calls($, 3)).filter(l => l.includes('unchanged'))).toEqual([
    `progress-band: "dev-x: Steps 1/4" (${LEAD_DIR}/dev-x.json) unchanged for 10 tool calls (2m).`,
  ])
})

test('a pane teammate is taught in the prompt that names its folder, before its first call', async ($, on) => {
  world(on, {}, true)
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  // Its first prompt comes from its lead, whatever origin the engine stamps on it.
  const r = (await $.prompt.submit({ text: block('dev-x.json'), wait: false, origin: { kind: 'peer' } } as never)) as { context?: string[] }
  expect(r.context?.[0]).toContain(`Your file there is ${LEAD_DIR}/dev-x.json`)
  expect(r.context?.[0]).toContain('Skip it only for a single quick step')
  await $.turn.start({ text: block('dev-x.json'), turnId: 't1' })
  expect((await calls($, 5)).join('\n')).not.toContain('Format:') // not again on its calls
})

test('a pane teammate writes its activity for the lead, at most every 3 s, the last state always landing', SLOW, async ($, on) => {
  const { clock, writes } = world(on, {}, true)
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  await calls($, 3) // no folder learned yet: nothing written
  expect(writes).toEqual([])

  await $.turn.start({ text: block('dev-x.json'), turnId: 't1' })
  await calls($, 20) // twenty quick calls: one write now, one trailing
  expect(writes.length).toBe(1)
  await clock.advance(3000)
  expect(writes.length).toBe(2)
  const last = JSON.parse(writes[1]!.text)
  expect(writes[1]!.path).toBe(`${LEAD_DIR}/.activity/dev-x.json`)
  expect(last).toEqual({ tool: 'Bash', subject: 'Run the tests', at: expect.any(Number), inFlight: false, calls: 23 })
  await clock.advance(30000)
  expect(writes.length).toBe(2) // idle: nothing more
})

test('a marker naming a folder outside the progress folder is not learned', async ($, on) => {
  const { writes } = world(on, {}, true)
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  for (const dir of ['/etc', `${HOME}/.cache/progress-band/../../.ssh`, `${HOME}/.cache/progress-band`]) {
    await $.turn.start({ text: `Go.\n\nprogress-band folder: ${dir}\nprogress-band file: dev-x.json\n`, turnId: 't1' })
    expect(await calls($, 3)).toEqual([])
  }
  expect(writes).toEqual([])
})

test("a stale activity file is not shown: an earlier agent's under the same name, or in flight on a row that stopped", SLOW, async ($, on) => {
  const files: Record<string, string> = {
    [`${LEAD_DIR}/.activity/old.json`]: JSON.stringify({ tool: 'Read', subject: 'from before', at: 0, inFlight: false, calls: 9 }),
  }
  const { clock } = world(on, files)
  const agents = [
    { id: 'a1', name: 'old', description: 'A fresh agent', type: 'teammate', status: 'running' },
    { id: 'a2', name: 'dev-x', description: 'Was killed', type: 'teammate', status: 'running' },
    { id: 'a3', name: 'early', description: 'Quick starter', type: 'teammate', status: 'running' },
  ]
  on('agent.list', () => ({ value: agents }))
  await clock.advance(10 * MIN)
  // Written 3 s before the poll that first lists this teammate: within one poll, so it is this agent's.
  files[`${LEAD_DIR}/.activity/early.json`] = JSON.stringify({ tool: 'Read', subject: 'spec.md', at: clock.now() - 3000, inFlight: false, calls: 1 })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(120) } as never)
  files[`${LEAD_DIR}/.activity/dev-x.json`] = JSON.stringify({ tool: 'Bash', subject: 'npm test', at: clock.now(), inFlight: true, calls: 3 })
  await clock.advance(5000)
  expect(await ui.find({ type: 'Text', text: /from before/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Quick starter · 1 call · Read: spec\.md · 8s ago$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Bash: npm test \(\d+s\)$/ })).toBeDefined()
  agents[1]!.status = 'idle' // its process ended mid-call and never wrote that the call ended
  await clock.advance(5000)
  // (The early teammate still running keeps the band's clock in seconds.)
  expect(await ui.find({ type: 'Text', text: /idle · \d+m · Was killed · 3 calls · Bash: npm test · 10s ago$/ })).toBeDefined()
  await ui.unmount()
})

test("the lead's band shows a pane teammate's activity on its row, and its .activity folder is no bar", SLOW, async ($, on) => {
  const files: Record<string, string> = {
    [`${LEAD_DIR}/plan.json`]: JSON.stringify({ title: 'Plan', items: [{ label: 'Steps', done: 1, total: 4 }] }),
  }
  const { clock } = world(on, files)
  on('agent.list', () => ({ value: [{ id: 'a7', name: 'dev-x', description: 'Build the parser', type: 'teammate', status: 'running' }] }))
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(120) } as never)
  files[`${LEAD_DIR}/.activity/dev-x.json`] = JSON.stringify({ tool: 'Bash', subject: 'npm test', at: clock.now(), inFlight: true, calls: 41 })
  files[`${LEAD_DIR}/.activity/gone.json`] = JSON.stringify({ tool: 'Read', subject: 'x', at: 0, inFlight: false, calls: 1 })
  await clock.advance(5000)
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /running · 0m · Build the parser · 41 calls · Bash: npm test \(8s\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /not valid JSON|\.activity/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /1\/4/ })).toBeDefined()
  await ui.unmount()
})
