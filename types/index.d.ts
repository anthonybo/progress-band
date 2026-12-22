/** One progress row: a bar when it has a total, a status line when it does not. */
export type ProgressItem = {
  /** `<group>/<label>`, with `#2`, `#3`… when that pair repeats: tells rows apart. */
  id: string
  group: string
  label: string
  done?: number
  total?: number
  note?: string
  /** True while the frame's rainbow runs after this row's count or note changed. */
  moved?: boolean
}

/** A loop's last tool call, from its `tool.call`s; `at` is when it started while in flight, else when it ended (ms). */
export type Activity = {
  tool: string
  subject: string
  at: number
  inFlight: boolean
  calls: number
}

/** One agent as the band shows it; `since` is when the band first saw it (ms). */
export type AgentRow = {
  id: string
  name: string
  description: string
  status: string
  since: number
  /** When it completed or failed: its run time stops there. */
  until?: number
  activity?: Activity
  /** True while the frame's rainbow runs after this agent started, stopped or appeared. */
  moved?: boolean
}

export type Snapshot = {
  items: ProgressItem[]
  agents: AgentRow[]
  errors: string[]
  /** To the second while a row is running (`live`), else to the minute, so an idle band never redraws. */
  now: number
  live: boolean
}

/** When each agent was first seen: kept in $.state, so a reload of the mod keeps it. */
export type Clocks = {
  firstSeen: Record<string, number>
  /** When each finished agent was first seen finished; absent in state saved before 1.3.1. */
  endedAt?: Record<string, number>
}

/** A pane teammate's lead folder and its own file there, learned from its first prompt; in $.state for reloads. */
export type TeammateFolder = { dir: string; slug: string }

/** When each row reached 100%, and at what count: kept in $.store, so it outlives the session. */
export type DoneSince = Record<string, { at: number; value: string }>

declare module 'claude-code' {
  interface PluginState {
    /** `sessionFolder`: the folder this session started with, for a reload after `/clear` changed its id. `phase`: the rainbow's step while it runs after a change, -1 while the frame is still. */
    'progress-band': { snapshot: Snapshot | null; isHidden: boolean; phase: number; agentClocks: Clocks; teammateFolder: TeammateFolder | null; sessionFolder: string }
  }
}
