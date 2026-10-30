import type { Activity } from '../types'

// What each loop (the lead, each subagent, a pane teammate) is doing, read from its tool calls: no model help.

const SUBJECT_MAX = 40

const clip = (s: string, max = SUBJECT_MAX) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? path

// What runs, not where: a leading `cd …`, `VAR=…` or `export …` says nothing at a glance.
const LEAD_NOISE = /^(?:\s*(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)|(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*))\s*(?:&&|;)\s*)+/

/** The tool as a row shows it: an MCP tool by its server's name. */
export function toolLabel(tool: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  return mcp ? mcp[1]! : tool
}

/** A short subject for one call, from the arguments its tool carries; '' when it has none worth showing. */
export function subjectOf(tool: string, args: Readonly<Record<string, unknown>>): string {
  const str = (key: string) => (typeof args[key] === 'string' && args[key] !== '' ? (args[key] as string) : undefined)
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  if (mcp) return clip(mcp[2]!)
  switch (tool) {
    case 'Bash':
    case 'PowerShell': {
      const description = str('description')
      if (description !== undefined) return clip(description)
      const command = str('command')
      return command === undefined ? '' : clip(command.replace(/\s+/g, ' ').replace(LEAD_NOISE, ''))
    }
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'NotebookEdit': {
      const path = str('file_path') ?? str('notebook_path')
      return path === undefined ? '' : clip(baseName(path))
    }
    case 'Grep':
    case 'Glob':
      return clip(str('pattern') ?? '')
    case 'Agent':
    case 'Task':
      return clip(str('description') ?? '')
    case 'WebSearch':
      return clip(str('query') ?? '')
    case 'WebFetch': {
      const url = str('url') ?? ''
      const host = /^[a-z]+:\/\/([^/?#]+)/i.exec(url)
      return clip(host ? host[1]! : url)
    }
    default:
      return ''
  }
}

/** A span of time as a row shows it: seconds under a minute while the band is live, else minutes. */
function span(ms: number, live: boolean): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (live && s < 60) return `${s}s`
  const m = Math.round(s / 60)
  return m < 1 ? '<1m' : `${m}m`
}

/** `41 calls · Bash: npm test (8s)` while a call runs, `… · 8s ago` once it ended; the subject goes last but one. */
export function activityText(a: Activity, now: number, live: boolean): string {
  const calls = `${a.calls} call${a.calls === 1 ? '' : 's'}`
  const what = a.subject !== '' ? `${toolLabel(a.tool)}: ${a.subject}` : toolLabel(a.tool)
  const age = span(now - a.at, live)
  return a.inFlight ? `${calls} · ${what} (${age})` : `${calls} · ${what} · ${age} ago`
}

/** A file name from an agent's name or task: lower case, words joined by `-`. */
export function slugOf(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'agent'
  )
}

/** An activity file a pane teammate wrote, or undefined when it is not one. */
export function parseActivity(text: string): Activity | undefined {
  try {
    const v = JSON.parse(text) as Record<string, unknown>
    if (typeof v.tool !== 'string' || typeof v.at !== 'number' || typeof v.calls !== 'number') return undefined
    return {
      tool: v.tool,
      subject: typeof v.subject === 'string' ? v.subject : '',
      at: v.at,
      inFlight: v.inFlight === true,
      calls: v.calls,
    }
  } catch {
    return undefined
  }
}
