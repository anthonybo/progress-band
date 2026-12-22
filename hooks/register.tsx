import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Activity, AgentRow, Clocks, DoneSince, ProgressItem, Snapshot } from '../types'
import { activityText, parseActivity, slugOf, subjectOf } from './activity'
import { Nudger, promptNote, teachText } from './nudges'
import type { FileRead } from './nudges'

// Any task can show here: drop a JSON file in ~/.cache/progress-band/<session id>/ (format in README.md beside this mod).
const snapshot = atom({ plugin: 'progress-band', key: 'snapshot' } as const, null)
const isHidden = atom({ plugin: 'progress-band', key: 'isHidden' } as const, false)

const POLL_MS = 5000
// Agents that are gone stop taking rows.
const HIDDEN_STATUS = new Set(['killed'])

type FileItem = { label?: unknown; done?: unknown; total?: unknown; countLines?: unknown; note?: unknown }
type FileShape = { title?: unknown; items?: unknown }

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
// Text drawn in a row: a line break in it would add a line with no frame beside it.
const oneLine = (v: unknown) => str(v)?.replace(/\s+/g, ' ').trim()

// One read takes at most 4 MiB; a longer file is counted a range at a time, up to a size worth reading at all.
const READ_MAX = 4 * 1024 * 1024
const COUNT_MAX = 16 * READ_MAX
// Each counted file's last count, so a poll reads it again only once it changed.
const counted = new Map<string, { size: number; mtimeMs: number; lines: number }>()

/** The non-empty lines of a file; a missing one has none. Rejects where it cannot be read, or is too long. */
async function countLines($: EngineInterface, path: string): Promise<number> {
  if (!(await $.fs.exists(path))) return 0
  const stat = await $.fs.stat(path).catch(() => undefined)
  const last = counted.get(path)
  if (stat !== undefined && last?.size === stat.size && last.mtimeMs === stat.mtimeMs) return last.lines
  const size = stat?.size ?? 0
  if (size > COUNT_MAX) throw new Error('too long to count')
  let lines = 0
  let isCounted = false // the line being read has text, so a range that ends inside it does not count it twice
  for (let offset = 0; offset === 0 || offset < size; offset += READ_MAX) {
    const text = size > READ_MAX ? await $.fs.read(path, { offset, length: READ_MAX }) : await $.fs.read(path)
    text.split('\n').forEach((part, i) => {
      if (i > 0) isCounted = false
      if (isCounted || part.trim() === '') return
      isCounted = true
      lines += 1
    })
  }
  if (stat !== undefined) counted.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, lines })
  return lines
}

/**
 * Where progress files live: `.cache/progress-band` in the home folder (HOME on macOS and Linux, USERPROFILE
 * on Windows), or PROGRESS_BAND_DIR when set. Not under ~/.claude: Claude Code refuses writes there as "a
 * sensitive file" outside auto mode, and no allow rule lifts it (MISTAKES.md).
 */
async function progressDir($: EngineInterface): Promise<string> {
  const own = await $.env.get('PROGRESS_BAND_DIR')
  if (own !== undefined && own !== '') return own.replace(/[\\/]+$/, '')
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || ''
  return `${home}/.cache/progress-band`
}

// Each lead session reads and writes only its own subfolder, keyed by the id it started with, so two sessions
// (two projects, or two leads in one) never show each other's bars; a later /clear keeps the same folder.
// It is kept in $.state because `/clear` changes the id: a reload after one would otherwise move to a new folder,
// away from the bars and from the agents still writing to the old one.
let sessionDir = ''
const sessionFolder = atom({ plugin: 'progress-band', key: 'sessionFolder' } as const, '')
async function sessionProgressDir($: EngineInterface): Promise<string> {
  const base = await progressDir($)
  const kept = await read($, sessionFolder)
  if (kept.startsWith(`${base}/`)) return kept
  const id = await $.session.id().catch(() => '')
  if (!id) return base
  await update($, sessionFolder, () => `${base}/${id}`)
  return `${base}/${id}`
}

// `byFile`, when given, gets each file's rows and a signature that changes with its text or a counted total.
async function readItems($: EngineInterface, dir: string, errors: string[], byFile?: Map<string, FileRead>): Promise<ProgressItem[]> {
  const entries = await $.fs.list(dir).catch(() => [])
  // Only files: a pane teammate's activity is in the .activity/ folder beside them.
  const files = entries.filter(f => f.kind === 'file' && f.name.endsWith('.json')).map(f => f.name).sort()
  const items: ProgressItem[] = []
  const repeats = new Map<string, number>()
  for (const name of files) {
    let parsed: FileShape
    let text = ''
    try {
      text = await $.fs.read(`${dir}/${name}`)
      // `null` is JSON too: read as a file with no rows, it cannot stop the poll for every other file.
      parsed = (JSON.parse(text) ?? {}) as FileShape
    } catch {
      errors.push(`${name}: not valid JSON`)
      byFile?.set(name, { sig: text, items: [] })
      continue
    }
    const first = items.length
    const group = oneLine(parsed.title) || name.replace(/\.json$/, '')
    const list = Array.isArray(parsed.items) ? (parsed.items as (FileItem | null)[]) : []
    for (const it of list) {
      const label = oneLine(it?.label)
      if (it === null || label === undefined) continue
      const pair = `${group}/${label}`
      const nth = (repeats.get(pair) ?? 0) + 1
      repeats.set(pair, nth)
      const item: ProgressItem = { id: nth === 1 ? pair : `${pair}#${nth}`, group, label, total: num(it.total), note: oneLine(it.note) }
      // One file or a list of files, their non-empty lines summed; a missing file counts 0.
      const paths = Array.isArray(it.countLines)
        ? it.countLines.filter((p): p is string => typeof p === 'string')
        : str(it.countLines) !== undefined ? [it.countLines as string] : []
      if (paths.length > 0) {
        let sum = 0
        for (const path of paths) {
          sum += await countLines($, path).catch(() => {
            errors.push(`${label}: cannot read ${path}`)
            return 0
          })
        }
        item.done = sum
      } else {
        item.done = num(it.done)
      }
      items.push(item)
    }
    const mine = items.slice(first)
    byFile?.set(name, { sig: `${text}|${mine.map(i => i.done ?? '').join(',')}`, items: mine })
  }
  return items
}

// When the band first saw each agent. Loaded from and saved to $.state, so a reload of the mod keeps it
// (agents end with the session, so this need not outlive it).
const firstSeen = new Map<string, number>()
// When each agent was first seen completed or failed: its run time stops there. Saved with `firstSeen`.
const endedAt = new Map<string, number>()
const ENDED_STATUS = new Set(['completed', 'failed'])
const clocks = atom({ plugin: 'progress-band', key: 'agentClocks' } as const, { firstSeen: {} })
let clocksLoad: Promise<void> | undefined
// Finished rows' clocks are in $.store instead: $.state lasts only as long as the session process, so a
// reopened session saw every finished row as newly finished and showed it again for two minutes.
// The store is shared by every session, so each keeps its own key (`doneSince:<session id>`): with one key,
// a band that sees other rows pruned and overwrote the other sessions' clocks.
const DONE_PREFIX = 'doneSince:'
let doneKey = ''
let savedDone = ''
// The last rows drawn; a change runs a rainbow round the frame for RAINBOW_MS, then it stops (no idle cost).
let lastKey = ''
let rainbowUntil = 0
let stopRainbow: (() => void) | undefined
const RAINBOW_MS = 15000
const RAINBOW_STEP_MS = 100

const phase = atom({ plugin: 'progress-band', key: 'phase' } as const, -1)
// Each row's last count and note, and the rows that moved since the rainbow started.
const lastRow = new Map<string, string>()
const movedRows = new Set<string>()
// Each agent's last status, and the agents whose status changed since the rainbow started.
const lastStatus = new Map<string, string>()
const movedAgents = new Set<string>()
let hasPolled = false
const rowKey = (it: ProgressItem) => it.id
// A finished row stays this long so its completion is seen, then leaves; it returns if its count changes.
// Kept in $.store, so neither a reload nor a reopened session restarts the two minutes.
const DONE_LINGER_MS = 120000
const doneSince = new Map<string, { at: number; value: string }>()

// One load, awaited by every poll: a second poll that ran ahead of it would save empty clocks over the stored ones.
// One that failed is tried again at the next poll.
const loadClocks = ($: EngineInterface) =>
  (clocksLoad ??= readClocks($).catch(error => {
    clocksLoad = undefined
    throw error
  }))

async function readClocks($: EngineInterface) {
  const saved = await read($, clocks)
  for (const [k, v] of Object.entries(saved.firstSeen)) firstSeen.set(k, v)
  for (const [k, v] of Object.entries(saved.endedAt ?? {})) endedAt.set(k, v)
  const base = await progressDir($)
  const id = sessionDir.startsWith(`${base}/`) ? sessionDir.slice(base.length + 1) : ''
  doneKey = DONE_PREFIX + id
  // Drop what no session can use: 1.1.0's one shared key, and the keys of sessions whose folder is gone.
  for (const key of await $.store.keys().catch(() => [] as string[])) {
    const stale =
      key === 'doneSince' ||
      (key.startsWith(DONE_PREFIX) && key !== doneKey && !(await $.fs.exists(`${base}/${key.slice(DONE_PREFIX.length)}`)))
    if (stale) await $.store.delete(key).catch(() => {})
  }
  const done = (await $.store.get(doneKey).catch(() => undefined)) as DoneSince | undefined
  if (done !== null && typeof done === 'object') {
    for (const [k, v] of Object.entries(done)) {
      if (typeof v?.at === 'number' && typeof v.value === 'string') doneSince.set(k, v)
    }
  }
  savedDone = JSON.stringify(Object.fromEntries(doneSince))
}

async function saveClocks($: EngineInterface, rowKeys: Set<string>, isWhole: boolean) {
  const next: Clocks = { firstSeen: Object.fromEntries(firstSeen), endedAt: Object.fromEntries(endedAt) }
  await update($, clocks, prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  // A row no longer in any file is forgotten, so the store holds only what is on screen or waiting. Not on a poll
  // that could not read a file (one caught half-written): its finished rows would come back for two minutes.
  if (isWhole) for (const k of [...doneSince.keys()]) if (!rowKeys.has(k)) doneSince.delete(k)
  const done = JSON.stringify(Object.fromEntries(doneSince))
  if (done !== savedDone) {
    savedDone = done
    await $.store.set(doneKey, Object.fromEntries(doneSince)).catch(() => {})
  }
}

function isFinishedLongAgo(it: ProgressItem, now: number): boolean {
  const k = rowKey(it)
  const value = `${it.done ?? ''}|${it.note ?? ''}`
  if (it.total === undefined || it.done === undefined || it.done < it.total) {
    doneSince.delete(k)
    return false
  }
  const seen = doneSince.get(k)
  if (seen === undefined || seen.value !== value) {
    doneSince.set(k, { at: now, value })
    return false
  }
  return now - seen.at > DONE_LINGER_MS
}

/** The colour mixed toward white, for the light stripes of a bar that just moved. */
function lighten(hex: string, by: number): string {
  const v = (i: number) => parseInt(hex.slice(i, i + 2), 16)
  const mix = (c: number) => Math.round(c + (255 - c) * by).toString(16).padStart(2, '0')
  return `#${mix(v(1))}${mix(v(3))}${mix(v(5))}`
}

/** A bright, readable colour for a hue in degrees. */
function hueHex(deg: number): string {
  const h = (((deg % 360) + 360) % 360) / 60
  const c = 0.8
  const x = c * (1 - Math.abs((h % 2) - 1))
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]
  const to = (v: number) => Math.round((v + 0.2) * 255).toString(16).padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

// Status colours made for dark backgrounds (GitHub's dark theme): vivid without glaring.
const PROGRESS_STOPS: [number, number, number][] = [
  [0xe5, 0x53, 0x4b],
  [0xf0, 0x88, 0x3e],
  [0xd4, 0xa7, 0x2c],
  [0x3f, 0xb9, 0x50],
]

// The empty part of a bar: dark enough to read as track, light enough to see on a dark background.
const TRACK = '#3d434b'

/** A bar's colour for a fraction done: red, orange, gold, then green. */
function progressColor(frac: number): string {
  const t = Math.max(0, Math.min(1, frac)) * (PROGRESS_STOPS.length - 1)
  const i = Math.min(PROGRESS_STOPS.length - 2, Math.floor(t))
  const [a, b] = [PROGRESS_STOPS[i]!, PROGRESS_STOPS[i + 1]!]
  const f = t - i
  return '#' + a.map((v, k) => Math.round(v + (b[k]! - v) * f).toString(16).padStart(2, '0')).join('')
}

async function tickRainbow($: EngineInterface) {
  if ((await $.clock.now()) > rainbowUntil) {
    stopRainbow?.()
    stopRainbow = undefined
    movedRows.clear()
    movedAgents.clear()
    await update($, snapshot, prev =>
      prev === null
        ? prev
        : {
            ...prev,
            items: prev.items.map(i => ({ ...i, moved: false })),
            agents: prev.agents.map(a => ({ ...a, moved: false })),
          },
    )
    await update($, phase, () => -1)
    return
  }
  await update($, phase, p => (p < 0 ? 0 : p + 1))
}

function startRainbow($: EngineInterface, now: number) {
  rainbowUntil = now + RAINBOW_MS
  if (stopRainbow !== undefined) return
  const timer = $.clock.every(RAINBOW_STEP_MS, () => {
    void tickRainbow($)
  })
  stopRainbow = () => timer.cancel()
}

// The lead (the main agent) is in no agent list, so the band follows its turns itself: `turn.start` and
// `turn.complete` without an agentId are the main loop's (both fire for subagents too). Its row shows once a turn
// has run LEAD_SHOW_MS, or at once when the band has other rows, so a quick answer never brings the band up.
const LEAD_ID = 'lead'
const LEAD_SHOW_MS = 30000
// `byFlag`: known only from the band's own "working" flag, not a `turn.start`. The flag is also up while an idle
// session compacts, and no `turn.complete` follows that, so such a turn ends when the flag drops.
let leadTurn: { since: number; task: string; byFlag?: boolean } | undefined

// Each loop's last tool call, keyed by its agentId (LEAD_ID for the main loop), with the ids of its calls still
// running. Filled by `tool.call`, which sees every loop in this process, so it needs nothing from the model.
const activity = new Map<string, Activity & { running: Set<string> }>()
// While a row is running the band redraws once a second so "8s ago" counts; it stops when none is (no idle cost).
const TICK_MS = 1000
let stopTicker: (() => void) | undefined

function noteCallStart(loop: string, id: string, tool: string, subject: string, now: number) {
  const prev = activity.get(loop)
  const running = prev?.running ?? new Set<string>()
  running.add(id)
  activity.set(loop, { tool, subject, at: now, inFlight: true, calls: (prev?.calls ?? 0) + 1, running })
}

function noteCallEnd(loop: string, id: string, now: number) {
  const a = activity.get(loop)
  if (a === undefined || !a.running.delete(id)) return
  // A parallel call still running keeps the row "in flight"; the last one to end stamps when it ended.
  if (a.running.size === 0) activity.set(loop, { ...a, inFlight: false, at: now })
}

const activityOf = (id: string): Activity | undefined => {
  const a = activity.get(id)
  return a && { tool: a.tool, subject: a.subject, at: a.at, inFlight: a.inFlight, calls: a.calls }
}

/** The clock as the band shows it: to the second while a row runs, else to the minute. */
const shownNow = (now: number, live: boolean) => (live ? Math.floor(now / 1000) * 1000 : Math.floor(now / 60000) * 60000)

// Seconds only show on a running row whose call started or ended under a minute ago; past that it reads in minutes.
const needsSeconds = (agents: AgentRow[], now: number) =>
  agents.some(a => a.status === 'running' && a.activity !== undefined && now - a.activity.at < 60000)

async function tickActivity($: EngineInterface) {
  const now = await $.clock.now()
  const snap = await read($, snapshot)
  if (snap === null || !snap.live || (await read($, isHidden))) {
    stopTicker?.()
    stopTicker = undefined
    return
  }
  // Once no row needs seconds the clock drops to minutes and the ticker stops; the next poll restarts it.
  await update($, snapshot, prev => {
    if (prev === null) return prev
    const agents = prev.agents.map(a => ({ ...a, activity: activityOf(a.id) ?? a.activity }))
    const live = needsSeconds(agents, now)
    const next = { ...prev, agents, now: shownNow(now, live), live }
    return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
  })
}

function syncTicker($: EngineInterface, live: boolean) {
  if (!live || stopTicker !== undefined) return
  const timer = $.clock.every(TICK_MS, () => {
    void tickActivity($)
  })
  stopTicker = () => timer.cancel()
}

/**
 * What the lead is working on: the prompt's first line, without pasted-image tags. A turn that a background
 * task's end began has that notice's markup for its text: its summary says what it is.
 */
function summarize(prompt: string): string {
  const text = prompt.startsWith('<task-notification>') ? (/<summary>([^<]*)/.exec(prompt)?.[1] ?? '') : prompt
  const line = text.replace(/\[Image #\d+\]/g, '').trim().split('\n')[0]!.replace(/\s+/g, ' ').trim()
  return line.length > 72 ? line.slice(0, 71) + '…' : line
}

// With activity on the row the task is cut short, so the live part, last, still fits a narrow pane.
const TASK_WITH_ACTIVITY = 28

/** An agent row's text after its name: `running · 3m · task · 41 calls · Bash: npm test · 8s ago`. */
function rowStatus(a: AgentRow, snap: Snapshot): string {
  const mins = Math.max(0, Math.round(((a.until ?? snap.now) - a.since) / 60000))
  const task =
    a.activity !== undefined && a.description.length > TASK_WITH_ACTIVITY
      ? a.description.slice(0, TASK_WITH_ACTIVITY - 1) + '…'
      : a.description
  const parts = [a.status, `${mins}m`]
  if (task !== '') parts.push(task)
  if (a.activity !== undefined) parts.push(activityText(a.activity, snap.now, snap.live))
  return parts.join(' · ')
}

async function refresh($: EngineInterface) {
  const errors: string[] = []
  const now = await $.clock.now()
  await loadClocks($)
  const byFile = new Map<string, FileRead>()
  const allItems = await readItems($, sessionDir, errors, byFile)
  nudger.observe(byFile, now)
  lastScan = now
  const items = allItems.filter(it => !isFinishedLongAgo(it, now))
  const agents: AgentRow[] = (await $.agent.list().catch(() => []))
    .filter(a => !HIDDEN_STATUS.has(a.status))
    .map(a => {
      if (!firstSeen.has(a.id)) firstSeen.set(a.id, now)
      // A message can resume a finished agent, under the same id: its run time then counts on.
      if (!ENDED_STATUS.has(a.status)) endedAt.delete(a.id)
      else if (!endedAt.has(a.id)) endedAt.set(a.id, now)
      const row: AgentRow = {
        id: a.id,
        name: oneLine(a.name) || a.type,
        description: oneLine(a.description) ?? '',
        status: a.status,
        since: firstSeen.get(a.id) ?? now,
      }
      const until = endedAt.get(a.id)
      if (until !== undefined) row.until = until
      const act = activityOf(a.id)
      if (act !== undefined) row.activity = act
      return row
    })
  if (leadTurn !== undefined && (now - leadTurn.since >= LEAD_SHOW_MS || items.length > 0 || agents.length > 0)) {
    const lead: AgentRow = { id: LEAD_ID, name: 'lead', description: leadTurn.task, status: 'running', since: leadTurn.since }
    const act = activityOf(LEAD_ID)
    if (act !== undefined) lead.activity = act
    agents.unshift(lead)
  }
  // A pane teammate's calls are in another process: its row takes the activity that process wrote.
  const unseen = agents.filter(a => a.id !== LEAD_ID && a.activity === undefined)
  const paneActivity = await readTeamActivity($, new Set(unseen.map(a => slugOf(a.name))))
  for (const a of unseen) {
    const act = paneActivity.get(slugOf(a.name))
    // There is no delete: a file older than the row is an earlier agent's under the same name, and a call can
    // only be in flight on a running row (a teammate killed mid-call never wrote that it ended). A row's `since`
    // is when a poll first saw it, up to one poll after the teammate's first write: that much earlier still counts.
    if (act !== undefined && act.at >= a.since - POLL_MS) a.activity = { ...act, inFlight: act.inFlight && a.status === 'running' }
  }
  // An agent gone from the list is forgotten, so one restarted under the same name counts from its new start.
  const present = new Set(agents.map(a => a.id))
  for (const id of [...firstSeen.keys()]) if (!present.has(id)) firstSeen.delete(id)
  for (const id of [...endedAt.keys()]) if (!present.has(id)) endedAt.delete(id)
  // Its activity too; the lead's lasts while its turn does, whether or not its row is shown yet.
  for (const id of [...activity.keys()]) if (!present.has(id) && !(id === LEAD_ID && leadTurn !== undefined)) activity.delete(id)
  await saveClocks($, new Set(allItems.map(rowKey)), errors.length === 0)
  const key = JSON.stringify({ items, agents: agents.map(a => [a.id, a.status, a.description]), errors })
  if (key !== lastKey) {
    if (lastKey !== '') startRainbow($, now)
    lastKey = key
  }
  for (const it of items) {
    const k = rowKey(it)
    const value = `${it.done ?? ''}|${it.note ?? ''}`
    const before = lastRow.get(k)
    if (before !== undefined && before !== value) movedRows.add(k)
    lastRow.set(k, value)
    it.moved = movedRows.has(k)
  }
  for (const a of agents) {
    // After the first poll, a new agent or a status change (started, went idle, finished) counts as moved.
    if (hasPolled && lastStatus.get(a.id) !== a.status) movedAgents.add(a.id)
    lastStatus.set(a.id, a.status)
    a.moved = movedAgents.has(a.id)
  }
  hasPolled = true
  // Minute resolution while nothing runs: elapsed times tick once a minute, everything else redraws only on change.
  const live = needsSeconds(agents, now)
  const next: Snapshot = { items, agents, errors, now: shownNow(now, live), live }
  await update($, snapshot, prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  syncTicker($, live && !(await read($, isHidden)))
}

// A session launched from inside another Claude session (a teammate's pane) inherits CLAUDECODE; the lead's
// own process does not have it. Only the lead shows the band.
let isTeammate = false

// The main loop's nudges (MISTAKES.md: the system prompt is closed to a user plugin, so they ride tool results).
// In a teammate's process its own loop is the main loop, nudged against its lead's folder once it learned it.
const nudger = new Nudger()
let lastScan = 0
// Who last wrote each progress file, by loop, seen in Write/Edit/Bash calls; and the files handed to agents at
// spawn. The lead is only told about its own files, never an agent's.
const writers = new Map<string, string>()
const handedOut = new Set<string>()
// The last note beside a typed prompt: an unchanged one is not repeated (it is still in the conversation).
let lastPromptNote = ''
// A person's prompt: typed at the terminal, sent from their phone or browser over Remote Control (`bridge`), or an
// SDK host's own (`claude -p`, measured to reach the model too).
// Not notifications, peers or scheduled prompts.
const PROMPT_NOTE_ORIGINS = new Set(['composer', 'bridge', 'sdk'])
// A compaction in the middle of a turn dropped the teaching, and the next prompt may be hundreds of calls away:
// the next call carries it too. The prompt still does (a note on a tool result is followed less, MISTAKES.md).
let teachOnCall = false

// A teammate's lead folder and its file there, from the marker lines its first prompt carries (agent.spawn).
const teammateFolder = atom({ plugin: 'progress-band', key: 'teammateFolder' } as const, null)
const FOLDER_MARK = 'progress-band folder: '
const FILE_MARK = 'progress-band file: '
let team: { dir: string; slug: string } | null = null

/** The folder this process's nudges are about: the lead's own, or the one a teammate was handed ('' unknown). */
const nudgeDir = () => (isTeammate ? (team?.dir ?? '') : sessionDir)

/** Whether a file in the nudge folder is this main loop's to keep: one it was seen writing (or a teammate's own). */
function isOwn(name: string): boolean {
  if (isTeammate) return team !== null && (name === `${team.slug}.json` || writers.get(name) === LEAD_ID)
  // A file nobody was seen writing may be a pane teammate's under a name of its own: it is not nagged about.
  return !handedOut.has(name) && writers.get(name) === LEAD_ID
}

/** Whether a file counts as "a progress file" for the lead's no-file line: any, for the lead; its own, for a teammate. */
const countsAsRecorded = (name: string) => !isTeammate || isOwn(name)

const WRITE_TOOLS = new Set(['Write', 'Edit'])
// A shell command that may write a file: a redirect (not one that only drops output), or a program that can.
const DROPPED_OUTPUT = /\d?>&\d|[\d&]?>\s*(?:\/dev\/null|\$null)/g
const SHELL_WRITE = />|\b(?:tee|touch|mv|cp|sed\s+-i|jq|python3?|node|bun|perl|ruby|Set-Content|Out-File|Add-Content)\b/

/** Notes which progress files a call writes (never one it only reads), so each file is credited to the loop that keeps it. */
function noteWrites(loop: string, tool: string, args: Readonly<Record<string, unknown>>) {
  const dir = nudgeDir()
  if (dir === '') return
  const path = WRITE_TOOLS.has(tool) && typeof args.file_path === 'string' ? args.file_path : ''
  if (path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/')) writers.set(path.slice(dir.length + 1), loop)
  // A shell command often names the folder once and the file apart from it (`P=<folder>; echo … > $P/job.json`,
  // `cd <folder> && …`, `~/.cache/…`: 1 in 5 measured), so one that names the folder (by its last part, the
  // session id) is credited with every .json name in it. Only names in the folder are ever looked up.
  if (typeof args.command !== 'string' || !args.command.includes(dir.split(/[\\/]/).pop()!)) return
  if (!SHELL_WRITE.test(args.command.replace(DROPPED_OUTPUT, ''))) return
  for (const m of args.command.matchAll(/[\w.-]+\.json\b/g)) writers.set(m[0], loop)
}

/** Reads the nudge folder now, so a note is never about a file the model just changed. */
async function scanFolder($: EngineInterface, now: number) {
  const byFile = new Map<string, FileRead>()
  await readItems($, nudgeDir(), [], byFile)
  nudger.observe(byFile, now)
  lastScan = now
}

/** The teaching for this process: the lead's own folder, or a teammate's folder and file ('' when unknown). */
function teaching(): string {
  if (!isTeammate) return sessionDir === '' ? '' : teachText(sessionDir)
  return team === null ? '' : teachText(team.dir, `${team.slug}.json`)
}

/** What to attach to a main-loop call's result: facts about its own bars. */
async function mainLoopNotes($: EngineInterface): Promise<string[]> {
  const dir = nudgeDir()
  if (dir === '') return []
  const now = await $.clock.now()
  // A teammate's first prompt may not pass through prompt.submit (not measured for pane teammates): if it was
  // not taught there, it is taught on its first call, still before most of its work.
  const out = (isTeammate && nudger.takeTeach()) || teachOnCall ? [teaching()] : []
  teachOnCall = false
  // The lead's poll keeps the folder current; a teammate has none, so it reads at most once a poll interval.
  // Either reads again before a note about the folder, which must not be about a file just written.
  if ((isTeammate && now - lastScan >= POLL_MS) || nudger.wantsFolder(now, isOwn)) await scanFolder($, now)
  return [...out, ...nudger.notes(now, dir, isOwn, countsAsRecorded)]
}

/**
 * The file name for an agent called `slug`: with the suffix (`scout-2`) the engine lists it under while another
 * of that name is there, so the two do not share a file and each activity file still matches its row.
 */
async function freeSlug($: EngineInterface, slug: string): Promise<string> {
  const listed = await $.agent.list().catch(() => [])
  const taken = new Set(listed.filter(a => !HIDDEN_STATUS.has(a.status) && a.name !== undefined).map(a => slugOf(a.name!)))
  let free = slug
  for (let n = 2; taken.has(free); n += 1) free = `${slug}-${n}`
  return free
}

/** The lines appended to an agent's prompt: where its bar goes, as markers its own mod (a pane teammate's) can read. */
function spawnBlock(dir: string, slug: string, title: string): string {
  const example = JSON.stringify({ title, items: [{ label: 'Steps', done: 0, total: 0 }] }).replace('"total":0', '"total":<planned steps>')
  return `

${FOLDER_MARK}${dir}
${FILE_MARK}${slug}.json
The user's progress band shows your work from that file. If your task has more than one step, write ${dir}/${slug}.json before step 1 as ${example}, update "done" after each step, and delete the file when you finish.`
}

// A pane teammate writes its own activity to <lead folder>/.activity/<its file>.json, where the lead's band
// reads it: the lead's tool.call never sees another process's calls. At most once per ACTIVITY_WRITE_MS, with
// one trailing write so the last state (a call that ended) always lands.
const ACTIVITY_DIR = '.activity'
const ACTIVITY_WRITE_MS = 3000
let lastActivityWrite = -Infinity
let activityWrite: { cancel: () => void } | undefined

function writeActivity($: EngineInterface, now: number) {
  activityWrite = undefined
  const a = activityOf(LEAD_ID)
  if (team === null || a === undefined) return
  lastActivityWrite = now
  void $.fs.write(`${team.dir}/${ACTIVITY_DIR}/${team.slug}.json`, JSON.stringify(a)).catch(() => {})
}

function scheduleActivity($: EngineInterface, now: number) {
  if (!isTeammate || team === null || activityWrite !== undefined) return
  const wait = lastActivityWrite + ACTIVITY_WRITE_MS - now
  if (wait <= 0) return writeActivity($, now)
  activityWrite = $.clock.after(wait, () => writeActivity($, now + wait))
}

/** Pane teammates' activity files, by file name without `.json`, for the agent rows with those names. */
async function readTeamActivity($: EngineInterface, names: Set<string>): Promise<Map<string, Activity>> {
  const out = new Map<string, Activity>()
  if (names.size === 0) return out
  const dir = `${sessionDir}/${ACTIVITY_DIR}`
  for (const f of await $.fs.list(dir).catch(() => [])) {
    const slug = f.name.replace(/\.json$/, '')
    if (f.kind !== 'file' || !names.has(slug)) continue
    const a = parseActivity(await $.fs.read(`${dir}/${f.name}`).catch(() => ''))
    if (a !== undefined) out.set(slug, a)
  }
  return out
}

/** Learns a teammate's folder from the marker lines of a prompt, if it has them. */
async function learnFolder($: EngineInterface, text: string) {
  const dir = text.split('\n').find(l => l.startsWith(FOLDER_MARK))?.slice(FOLDER_MARK.length).trim()
  // Only a session folder under this machine's progress folder: a marker is text, and the teammate writes there.
  const base = await progressDir($)
  if (dir === undefined || !dir.startsWith(`${base}/`) || !/^[\w-]+\/?$/.test(dir.slice(base.length + 1))) return
  const file = text.split('\n').find(l => l.startsWith(FILE_MARK))?.slice(FILE_MARK.length).trim() ?? ''
  team = { dir: dir.replace(/[\\/]+$/, ''), slug: slugOf(file.replace(/\.json$/, '') || 'teammate') }
  await update($, teammateFolder, () => team)
}

export const register: Register = on => {
  // No prompt.compose section: cc-plugin-sec-default skips a user plugin's, so it never reached the model
  // (MISTAKES.md). The teaching rides beside the first prompt instead (prompt.submit).

  on('session.start', async ($, e, next) => {
    sessionDir = await sessionProgressDir($)
    isTeammate = (await $.env.get('CLAUDECODE')) !== undefined
    nudger.reteach()
    if (isTeammate) {
      // A reload keeps the lead folder this teammate already learned.
      team = await read($, teammateFolder)
      return next(e)
    }
    await $.command.register({
      name: 'progress',
      description: 'Show or hide the progress band above the prompt',
    })
    // A rainbow's step outlives a reload, its timer does not: the frame starts still.
    await update($, phase, () => -1)
    // The timer first: a first poll that fails must not leave the band without any.
    $.clock.every(POLL_MS, () => {
      void refresh($).catch(() => {})
    })
    await refresh($).catch(() => {})
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    // A subagent's turn is no turn of this loop's: not its task, its counts, or (for a teammate) its folder.
    if (e.agentId !== undefined) return next(e)
    nudger.newTurn()
    teachOnCall = false
    if (isTeammate) await learnFolder($, e.text).catch(() => {})
    else {
      // A continuation (no typed prompt) keeps the task and start of the turn it continues.
      const task = summarize(e.text)
      if (leadTurn === undefined || task !== '') {
        leadTurn = { since: await $.clock.now(), task: task || (leadTurn?.task ?? '') }
        // The lead's row counts the calls of the turn it shows.
        activity.delete(LEAD_ID)
      } else leadTurn = { since: leadTurn.since, task: leadTurn.task }
    }
    return next(e)
  })

  // Each agent is told where its bar goes; the file name is handed out here, so the lead's nudges leave it alone.
  // A workflow agent's prompt cannot be changed (the engine ignores the rewrite and logs a failure line): skipped.
  on('agent.spawn', async ($, e, next) => {
    const dir = nudgeDir()
    // Nor can that of an agent being resumed, which was told when it started.
    if (dir === '' || e.workflow !== undefined || e.resume !== undefined) return next(e)
    const slug = e.name !== undefined ? await freeSlug($, slugOf(e.name)) : `${slugOf(e.description).slice(0, 35)}-${slugOf(e.tool_use_id.slice(-4))}`
    handedOut.add(`${slug}.json`)
    return next({ ...e, prompt: e.prompt + spawnBlock(dir, slug, e.name ?? e.description) })
  })

  // Beside a person's prompt (PROMPT_NOTE_ORIGINS; code-modernization does the same): the teaching on the
  // session's first, before any work (measured: on the 3rd tool call it came too late, MISTAKES.md), then a
  // line of state, the folder and the rows now, whenever it changed.
  on('prompt.submit', async ($, e, next) => {
    const added: string[] = []
    if (isTeammate) {
      // Taught in the very prompt that names its folder, before its first call.
      await learnFolder($, e.text).catch(() => {})
      if (team !== null && nudger.takeTeach()) added.push(teaching())
    } else if (PROMPT_NOTE_ORIGINS.has(e.origin.kind) && sessionDir !== '') {
      if (nudger.takeTeach()) added.push(teaching())
      const line = promptNote(sessionDir, (await read($, snapshot))?.items ?? [])
      if (line !== lastPromptNote) {
        lastPromptNote = line
        added.push(line)
      }
    }
    return added.length > 0 ? next({ ...e, context: [...(e.context ?? []), ...added] }) : next(e)
  })

  // A compaction drops what the model was told: the teaching and the prompt note are given again.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && result.skip === undefined) {
      nudger.reteach()
      lastPromptNote = ''
      teachOnCall = !isTeammate && leadTurn !== undefined && leadTurn.byFlag !== true
    }
    return result
  })

  // So do /clear and /resume: the conversation the model reads is a different one.
  on('command.run', { command: ['clear', 'resume'] }, async ($, e, next) => {
    const result = await next(e)
    nudger.reteach()
    lastPromptNote = ''
    return result
  })

  on('turn.complete', async ($, e, next) => {
    // A call cut off with its turn never reports its end: the loop is no longer in flight.
    const a = activity.get(e.agentId ?? LEAD_ID)
    if (a?.inFlight) {
      a.running.clear()
      const now = await $.clock.now().catch(() => a.at)
      activity.set(e.agentId ?? LEAD_ID, { ...a, inFlight: false, at: now })
      if (e.agentId === undefined) scheduleActivity($, now)
    }
    if (e.agentId === undefined && leadTurn !== undefined) {
      leadTurn = undefined
      void refresh($).catch(() => {})
    }
    return next(e)
  })

  // Every loop's calls, the lead's and each subagent's, as they start and end. Bookkeeping here must never
  // break the call: it cannot throw, and the result is always next's.
  on('tool.call', async ($, e, next) => {
    const loop = e.agentId ?? LEAD_ID
    const id = e.tool_use_id
    const args = e as unknown as Record<string, unknown>
    await $.clock
      .now()
      .then(now => {
        noteCallStart(loop, id, e.tool, subjectOf(e.tool, args), now)
        noteWrites(loop, e.tool, args)
        if (e.agentId === undefined) {
          nudger.call()
          scheduleActivity($, now)
        }
      })
      .catch(() => {})
    let result: Awaited<ReturnType<typeof next>>
    try {
      result = await next(e)
    } finally {
      await $.clock
        .now()
        .then(now => {
          noteCallEnd(loop, id, now)
          if (e.agentId === undefined) scheduleActivity($, now)
        })
        .catch(() => {})
    }
    // Only the main loop is nudged; a subagent was told at spawn.
    if (e.agentId !== undefined || result.deny !== undefined) return result
    const notes = await mainLoopNotes($).catch(() => [] as string[])
    return notes.length > 0 ? ({ ...result, context: [...(result.context ?? []), notes.join('\n')] } as typeof result) : result
  })

  on('command.run', { command: 'progress' }, async $ => {
    const hidden = await read($, isHidden)
    await update($, isHidden, () => !hidden)
    if (hidden) await refresh($)
    return { text: hidden ? 'Progress band shown.' : 'Progress band hidden; /progress shows it again.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // A turn already under way when the plugin (re)loaded raised no turn.start: the engine's own "working"
    // flag starts the lead's clock instead, with no prompt to name, and ends it.
    if (!isTeammate && e.props.isWorking && leadTurn === undefined) {
      const since = await $.clock.now()
      if (leadTurn === undefined) leadTurn = { since, task: '', byFlag: true }
      void refresh($).catch(() => {})
    } else if (!e.props.isWorking && leadTurn?.byFlag) {
      leadTurn = undefined
      void refresh($).catch(() => {})
    }
    const snap = await read($, snapshot)
    if (isTeammate || e.props.hasSurvey || (await read($, isHidden)) || snap === null) return next(e)
    if (snap.items.length === 0 && snap.agents.length === 0 && snap.errors.length === 0) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    // The rainbow's step: -1 while still, counting up while it runs (frame and moved bars both use it).
    const step = await read($, phase)
    // The frame is drawn by hand (a Box border has one colour): 2 columns of border, no padding.
    const outer = Math.max(34, e.props.bodyColumns)
    const cols = outer - 2
    const labelW = Math.min(16, Math.max(6, ...snap.items.map(i => i.label.length)))
    // Room for the label, the bar's two borders, and the count and percentage after it.
    const barW = Math.max(6, Math.min(24, cols - labelW - 22))

    const rows: RenderChildren[] = []
    // Titles only tell projects apart; with one project the rows say enough.
    const showGroups = new Set(snap.items.map(i => i.group)).size > 1
    let group = ''
    for (const it of snap.items) {
      if (it.group !== group) {
        group = it.group
        if (showGroups) rows.push(<Text key={`g-${it.id}`} bold wrap="truncate">{group}</Text>)
      }
      const label = it.label.length > labelW ? it.label.slice(0, labelW - 1) + '…' : it.label.padEnd(labelW)
      if (it.total !== undefined && it.total > 0 && it.done !== undefined) {
        const frac = Math.max(0, Math.min(1, it.done / it.total))
        const fill = Math.round(frac * barW)
        // Red at the start, through orange and gold, to green when done.
        const fillColor = progressColor(frac)
        // A lower three-quarter block per cell, one row per bar: the gap at the top of each cell keeps a bar
        // apart from the one above (box rules cost extra rows; full blocks merge rows into one slab; ━ draws
        // as a thin stroke in some fonts). The empty part is the same block in dark grey, so the track shows.
        rows.push(
          <Text key={`i-${it.id}`} wrap="truncate">
            {label}{' '}
            {it.moved && step >= 0 ? (
              // A bar that just moved: light and dark bands slide along it, like a barber pole turning.
              <Text>
                {Array.from({ length: fill }, (_, x) => (
                  <Text color={(((x - step) % 4) + 4) % 4 < 2 ? lighten(fillColor, 0.55) : fillColor}>▆</Text>
                ))}
              </Text>
            ) : (
              <Text color={fillColor}>{'▆'.repeat(fill)}</Text>
            )}
            <Text color={TRACK}>{'▆'.repeat(barW - fill)}</Text> {String(it.done)}/{String(it.total)}{' '}
            <Text dimColor>
              {Math.round(frac * 100)}%{it.note !== undefined ? ` · ${it.note}` : ''}
            </Text>
          </Text>,
        )
      } else {
        rows.push(
          <Text key={`i-${it.id}`} wrap="truncate">
            {label} <Text dimColor>{it.note ?? (it.done !== undefined ? String(it.done) : '')}</Text>
          </Text>,
        )
      }
    }

    if (snap.agents.length > 0) {
      rows.push(<Text key="agents-h" bold>Agents</Text>)
      for (const a of snap.agents) {
        const dot = a.status === 'running' ? '●' : a.status === 'failed' ? '✗' : a.status === 'completed' ? '✓' : '○'
        const color = a.status === 'running' ? 'success' : a.status === 'failed' ? 'error' : 'subtle'
        rows.push(
          <Text key={`a-${a.id}`} wrap="truncate">
            {a.moved && step >= 0 ? (
              // An agent that just started, went idle or finished: a pulsing dot and its name in a moving rainbow.
              <Text>
                <Text color={step % 6 < 3 ? color : 'text'}>{step % 6 < 3 ? dot : '◉'}</Text>{' '}
                {[...a.name].map((ch, x) => (
                  <Text color={hueHex(x * 30 - step * 24)} bold>
                    {ch}
                  </Text>
                ))}
              </Text>
            ) : (
              <Text>
                <Text color={color}>{dot}</Text> {a.name}
              </Text>
            )}{' '}
            <Text dimColor>{rowStatus(a, snap)}</Text>
          </Text>,
        )
      }
    }
    for (const err of snap.errors) {
      rows.push(<Text key={`e-${err}`} color="warning" wrap="truncate">{err}</Text>)
    }

    // Each border cell's place round the perimeter, clockwise from the top-left corner, picks its hue.
    const n = rows.length
    const perimeter = 2 * outer + 2 * n
    const at = (i: number) => (step < 0 ? 'claude' : hueHex((i * 720) / perimeter - step * 18))
    const run = (chars: string, firstIndex: number, reverse: boolean) =>
      step < 0 ? (
        <Text color="claude">{chars}</Text>
      ) : (
        <Text>
          {[...chars].map((ch, x) => (
            <Text color={at(reverse ? firstIndex + chars.length - 1 - x : firstIndex + x)}>{ch}</Text>
          ))}
        </Text>
      )

    return (
      <Box flexDirection="column">
        {run('┏' + '━'.repeat(outer - 2) + '┓', 0, false)}
        {rows.map((row, r) => (
          <Box key={`r-${r}`} flexDirection="row">
            <Text color={at(2 * outer + n + (n - 1 - r))}>┃</Text>
            <Box width={cols}>{row}</Box>
            <Text color={at(outer + r)}>┃</Text>
          </Box>
        ))}
        {run('┗' + '━'.repeat(outer - 2) + '┛', outer + n, true)}
      </Box>
    )
  })
}
