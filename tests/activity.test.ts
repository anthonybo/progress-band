import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const HOME = '/home/tester'
// Minutes of polls and ticks on the mock clock take seconds of real time on a busy machine.
const SLOW = { timeoutMs: 20000 }

const band = (bodyColumns: number) => ({
  component: 'AbovePrompt' as const,
  props: { hasSurvey: false, isWorking: false, maxRows: 20, bodyColumns, scroll: { firstRow: 0, bodyRows: 19 }, view: {} },
})

type Agent = { id: string; name: string; description: string; type: string; status: string }

/** A session with no progress files and these agents; tool calls beneath answer when `release` is called. */
function world(on: On, agents: Agent[]) {
  const clock = mock.clock(on)
  mock.store(on)
  const waiting: (() => void)[] = []
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('fs.list', () => ({ value: [] }))
  on('agent.list', () => ({ value: agents }))
  on('session.start', ($, e) => e)
  on('command.register', () => ({ value: undefined }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('tool.call', () => new Promise(resolve => waiting.push(() => resolve({ result: 'ok', text: 'ok' } as never))))
  return { clock, release: () => waiting.splice(0).forEach(f => f()) }
}

test('a subagent row shows its last call, its subject and a seconds clock, from tool.call alone', SLOW, async ($, on) => {
  const agents = [{ id: 'a1', name: 'dev-x', description: 'Build the parser', type: 'general-purpose', status: 'running' }]
  const { clock, release } = world(on, agents)
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(120) } as never)

  const call = $.tool.call({ tool: 'Bash', command: 'cd /x && npm test', description: 'Run the tests', agentId: 'a1' } as never)
  await clock.advance(5000) // a poll picks it up; the clock then ticks each second
  expect(await ui.find({ type: 'Text', text: /running · 0m · Build the parser · 1 call · Bash: Run the tests \(5s\)$/ })).toBeDefined()
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /Bash: Run the tests \(8s\)$/ })).toBeDefined()

  release()
  await call
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: /1 call · Bash: Run the tests · 2s ago$/ })).toBeDefined()

  // A Read names its file, an MCP call its server and tool; parallel calls keep the row in flight until the last ends.
  const read = $.tool.call({ tool: 'Read', file_path: '/repo/src/parser.ts', agentId: 'a1' } as never)
  const mcp = $.tool.call({ tool: 'mcp__github__create_issue', title: 't', agentId: 'a1' } as never)
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /3 calls · github: create_issue \(1s\)$/ })).toBeDefined()
  release()
  await Promise.all([read, mcp])
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /3 calls · github: create_issue · 1s ago$/ })).toBeDefined()
  await ui.unmount()
})

test("the lead row shows the lead's own calls, and a new prompt starts its count again", SLOW, async ($, on) => {
  const { clock, release } = world(on, [])
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'engine band')
  })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(120) } as never)
  await $.turn.start({ text: 'Fix the parser', turnId: 't1' })
  const edit = $.tool.call({ tool: 'Edit', file_path: '/repo/src/parser.ts', old_string: 'a', new_string: 'b' } as never)
  await clock.advance(35000) // past the 30 s before the lead's row shows
  expect(await ui.find({ type: 'Text', text: /running · 1m · Fix the parser · 1 call · Edit: parser\.ts \(35s\)$/ })).toBeDefined()
  release()
  await edit

  // A subagent's calls are not the lead's.
  const sub = $.tool.call({ tool: 'Read', file_path: '/repo/README.md', agentId: 'zz' } as never)
  await clock.settle()
  release()
  await sub
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /1 call · Edit: parser\.ts · 1s ago$/ })).toBeDefined()

  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  await $.turn.start({ text: 'Now the lexer', turnId: 't2' })
  const grep = $.tool.call({ tool: 'Grep', pattern: 'lex\\w+' } as never)
  await clock.advance(35000)
  expect(await ui.find({ type: 'Text', text: /Now the lexer · 1 call · Grep: lex\\w\+ \(35s\)$/ })).toBeDefined()
  release()
  await grep
  await ui.unmount()
})

test('the main turn ending clears a call left in flight, and a gone agent is forgotten', SLOW, async ($, on) => {
  const agents = [{ id: 'a1', name: 'dev-x', description: '', type: 'general-purpose', status: 'running' }]
  const { clock, release } = world(on, agents)
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(120) } as never)
  await $.turn.start({ text: 'Go', turnId: 't1' })
  void $.tool.call({ tool: 'WebFetch', url: 'https://example.com/a?b', prompt: 'p' } as never)
  void $.tool.call({ tool: 'WebSearch', query: 'bun test runner', agentId: 'a1' } as never)
  await clock.advance(5000)
  expect(await ui.find({ type: 'Text', text: /1 call · WebFetch: example\.com \(5s\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 call · WebSearch: bun test runner \(5s\)$/ })).toBeDefined()

  // The agent's turn is cut off with its call unanswered: the row stops counting it as running.
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 's1', agentId: 'a1', reason: 'aborted' } as never)
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /1 call · WebSearch: bun test runner · 3s ago$/ })).toBeDefined()
  // The main turn ending takes the lead's row, and a new prompt starts the lead's count afresh.
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't1', reason: 'aborted' } as never)
  await clock.advance(5000)
  expect(await ui.find({ type: 'Text', text: /WebFetch/ })).toBeUndefined()

  agents.splice(0) // the agent leaves the list, and comes back under the same id
  await clock.advance(5000)
  agents.push({ id: 'a1', name: 'dev-x', description: '', type: 'general-purpose', status: 'running' })
  await clock.advance(5000)
  expect(await ui.find({ type: 'Text', text: /WebSearch/ })).toBeUndefined()
  release()
  await ui.unmount()
})

test('a call running past a minute reads in minutes, and the band stops ticking for it', SLOW, async ($, on) => {
  const agents = [{ id: 'a1', name: 'dev-x', description: '', type: 'general-purpose', status: 'running' }]
  const { clock, release } = world(on, agents)
  let writes = 0
  let last = ''
  on('state.set', ($, e, next) => {
    const value = JSON.stringify((e as { value?: unknown }).value)
    if ((e as { key?: string }).key === 'snapshot' && value !== last) {
      writes += 1
      last = value
    }
    return next(e)
  })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(120) } as never)
  void $.tool.call({ tool: 'Bash', command: 'npm run build', agentId: 'a1' } as never)
  await clock.advance(70000)
  expect(await ui.find({ type: 'Text', text: /Bash: npm run build \(1m\)$/ })).toBeDefined()
  const before = writes
  await clock.advance(50000)
  expect(writes - before).toBeLessThanOrEqual(1) // the minute clock, not fifty seconds
  release()
  await ui.unmount()
})

test('with no row running the band does not tick: an idle band stays at minute resolution', SLOW, async ($, on) => {
  const agents = [{ id: 'a1', name: 'dev-x', description: '', type: 'general-purpose', status: 'running' }]
  const { clock, release } = world(on, agents)
  // A redraw is a snapshot that changed; a poll that finds nothing new writes the same value.
  let writes = 0
  let last = ''
  on('state.set', ($, e, next) => {
    const value = JSON.stringify((e as { value?: unknown }).value)
    if ((e as { key?: string }).key === 'snapshot' && value !== last) {
      writes += 1
      last = value
    }
    return next(e)
  })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-band', surface: 'terminal', ...band(120) } as never)
  const call = $.tool.call({ tool: 'Read', file_path: '/a/b.md', agentId: 'a1' } as never)
  await clock.advance(5000)
  release()
  await call
  agents[0]!.status = 'idle'
  await clock.advance(5000) // the poll sees it idle: the clock drops to minutes
  await clock.advance(16000) // past the rainbow that the status change started
  expect(await ui.find({ type: 'Text', text: /idle · \dm · 1 call · Read: b\.md · <1m ago$/ })).toBeDefined()
  // At most the minute clock moving once; a ticking band would change 50 times.
  const before = writes
  await clock.advance(50000)
  expect(writes - before).toBeLessThanOrEqual(1)
  await ui.unmount()
})
