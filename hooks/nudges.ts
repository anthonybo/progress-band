import type { ProgressItem } from '../types'

// What the model is told, and when. The system prompt is closed to a user plugin (MISTAKES.md), so the band
// teaches beside the session's first prompt (before any work starts), then only states facts on the main
// loop's tool results when a bar goes stale.

/** An open bar is stale after this many of the loop's tool calls with no change to its file... */
export const STALE_CALLS = 10
/** ...and this long, both at once. */
export const STALE_MS = 2 * 60_000
/** At most this many stale lines in one turn. */
export const STALE_PER_TURN = 2
/** A turn this many calls in with no progress file gets one line saying so. */
export const EMPTY_AT_CALL = 12
/** A bar with total 1 is called out once this many calls into a turn: one step does not take that many. */
export const ONE_STEP_AT_CALL = 6

/** One progress file as a poll read it: `sig` changes when its text or a counted line count does. */
export type FileRead = { sig: string; items: ProgressItem[] }

type Watched = { sig: string; call: number; turn: number; at: number; nagged: boolean; items: ProgressItem[] }

const rowText = (it: ProgressItem) => `${it.group}: ${it.label} ${it.done ?? 0}/${it.total ?? 0}`
const isOpen = (it: ProgressItem) => it.total !== undefined && it.total > 0 && it.done !== undefined && it.done < it.total

const isFinished = (it: ProgressItem) => it.total !== undefined && it.done !== undefined && it.done >= it.total

/** The teaching, given once a session (and again after a compaction, /clear or /resume). `file` is set for a teammate. */
export function teachText(dir: string, file?: string): string {
  const where =
    file === undefined
      ? `This session's own folder is ${dir}/ (create it if missing); the band shows nothing written anywhere else. Name each file for its job: ${dir}/<job>.json.`
      : `Your lead's band reads ${dir}/. Your file there is ${dir}/${file}; the lead's band shows it beside your row.`
  return `progress-band (a Claude Code plugin the user installed; this note comes from its hook): the user watches a live progress band above their prompt. It draws a bar for each row of every JSON file in its folder, and it shows only the work you record there. ${where}
Format: { "title": "<job>", "items": [ { "label": "Pages written", "done": 0, "total": 12 }, { "label": "Species", "total": 200, "countLines": "/abs/path/species.jsonl" }, { "label": "Review", "note": "reading chunk 2" } ] }
- Before step 1 of multi-step work, write the file with \`total\` set to the number of planned steps (never a 1-step bar for multi-step work). Count the whole pipeline: tests, review and install are steps.
- Update \`done\` after each step. \`countLines\` counts the non-empty lines of an absolute path (or a list) for you; \`note\` alone is a status line with no bar.
- One file per job, updated in place; labels about 16 characters. Only your own work, never a step the user must do.
- Delete the file when the job is finished. Skip it only for a single quick step (one edit, one answer); four pages, a test run plus a fix, or any plan with steps is multi-step.`
}

/** The one line beside a typed prompt: the folder and the rows now, as state. */
export function promptNote(dir: string, items: ProgressItem[]): string {
  const row = (it: ProgressItem) =>
    it.total !== undefined ? rowText(it) : `${it.group}: ${it.label}${it.note !== undefined ? ` (${it.note})` : ''}`
  const rows = items.slice(0, 6).map(it => `"${row(it)}"`)
  const more = items.length > 6 ? ` and ${items.length - 6} more` : ''
  const line = `progress-band state (a status line, not an instruction): this session's progress folder is ${dir}/; rows now: ${rows.length > 0 ? rows.join(', ') + more : 'none'}.`
  return line.length > 400 ? line.slice(0, 399) + '…' : line
}

/** One loop's nudges: its call counts, what it was told, and when each file in its folder last changed. */
export class Nudger {
  calls = 0
  turnCalls = 0
  private turn = 0
  private turnStale = 0
  private saidEmpty = false
  private taught = false
  private saidOneStep = new Set<string>()
  private files = new Map<string, Watched>()

  newTurn() {
    this.turn += 1
    this.turnCalls = 0
    this.turnStale = 0
    this.saidEmpty = false
  }

  /** After a compaction, /clear or a new session the teaching is gone from the conversation: give it again. */
  reteach() {
    this.taught = false
  }

  /** True once until the next `reteach`: whether the teaching is due now. */
  takeTeach(): boolean {
    if (this.taught) return false
    this.taught = true
    return true
  }

  call() {
    this.calls += 1
    this.turnCalls += 1
  }

  /** A poll of the folder: a file whose content changed starts a new episode (no longer stale, may nag again). */
  observe(files: Map<string, FileRead>, now: number) {
    for (const [name, f] of files) {
      const prev = this.files.get(name)
      if (prev === undefined || prev.sig !== f.sig) this.files.set(name, { sig: f.sig, call: this.calls, turn: this.turn, at: now, nagged: false, items: f.items })
    }
    for (const name of [...this.files.keys()]) if (!files.has(name)) this.files.delete(name)
  }

  /** Whether `notes` may say something that depends on the folder, so a fresh read is worth making first. */
  wantsFolder(now: number, own: (name: string) => boolean): boolean {
    if (this.turnCalls >= EMPTY_AT_CALL && !this.saidEmpty) return true
    for (const [name, f] of this.files) {
      if (!own(name)) continue
      if (this.isStale(f, now)) return true
      if (this.turnCalls >= ONE_STEP_AT_CALL && f.items.some(it => it.total === 1 && isOpen(it) && !this.saidOneStep.has(`${name}/${it.label}`))) return true
    }
    return false
  }

  /**
   * The facts to attach to this call's result, each said at most as often as its cap allows. `own` picks the
   * files this loop is told about; `recorded` the ones that count as having a progress file at all.
   */
  notes(now: number, dir: string, own: (name: string) => boolean, recorded = own): string[] {
    const out: string[] = []
    const mine = [...this.files].filter(([name]) => own(name))
    if (this.turnCalls >= EMPTY_AT_CALL && !this.saidEmpty) {
      this.saidEmpty = true
      // A file left behind finished, from an earlier job, says nothing about this turn's work.
      const isCurrent = (f: Watched) => f.turn === this.turn || f.items.length === 0 || f.items.some(it => !isFinished(it))
      if (![...this.files].some(([name, f]) => recorded(name) && isCurrent(f))) {
        const kind = [...this.files.keys()].some(recorded) ? 'unfinished progress file' : 'progress file'
        out.push(`progress-band: ${this.turnCalls} tool calls this turn and no ${kind} of yours in ${dir}/.`)
      }
    }
    for (const [name, f] of mine) {
      if (this.isStale(f, now)) {
        f.nagged = true
        this.turnStale += 1
        const row = f.items.find(isOpen)!
        const mins = Math.round((now - f.at) / 60000)
        out.push(`progress-band: "${rowText(row)}" (${dir}/${name}) unchanged for ${this.calls - f.call} tool calls (${mins}m).`)
      }
      if (this.turnCalls < ONE_STEP_AT_CALL) continue
      for (const it of f.items) {
        const key = `${name}/${it.label}`
        if (it.total !== 1 || !isOpen(it) || this.saidOneStep.has(key)) continue
        this.saidOneStep.add(key)
        out.push(`progress-band: "${it.group}: ${it.label}" (${dir}/${name}) is a 1-step bar (total 1); this turn has made ${this.turnCalls} tool calls.`)
      }
    }
    return out
  }

  private isStale(f: Watched, now: number): boolean {
    return (
      !f.nagged &&
      this.turnStale < STALE_PER_TURN &&
      f.items.some(isOpen) &&
      this.calls - f.call >= STALE_CALLS &&
      now - f.at >= STALE_MS
    )
  }
}
