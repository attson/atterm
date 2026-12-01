// Shared helpers for rendering a session row: short command label, full
// command for tooltips, and host display name. Used by both the desktop
// TaskGroupedList and the mobile session list so the two surfaces stay
// in lockstep.

import type { TaskState } from './taskState'

// taskStateLabel returns the localized chip text for a TaskState. The
// switch keeps the i18n key set explicit so vue-tsc's MessageKey union
// check stays exhaustive — a dynamic `t(\`mobile.taskStates.${s}\`)`
// would lose that.
export function taskStateLabel(
  state: TaskState | string | undefined,
  t: (key: 'mobile.taskStates.idle' | 'mobile.taskStates.running' | 'mobile.taskStates.waiting_input' | 'mobile.taskStates.completed' | 'mobile.taskStates.failed' | 'mobile.taskStates.disconnected' | 'mobile.taskStates.closed') => string,
): string {
  switch (state) {
    case 'running': return t('mobile.taskStates.running')
    case 'waiting_input': return t('mobile.taskStates.waiting_input')
    case 'completed': return t('mobile.taskStates.completed')
    case 'failed': return t('mobile.taskStates.failed')
    case 'disconnected': return t('mobile.taskStates.disconnected')
    case 'closed': return t('mobile.taskStates.closed')
    default: return t('mobile.taskStates.idle')
  }
}

export interface SessionLike {
  current_command?: string
  title?: string
  session_id: string
  cwd?: string
  ssh_host_alias?: string
  host?: string
  user?: string
  // Optional workload classification — "ai" | "shell" | "test" | "build"
  // | "deploy". When absent, treat as shell. Drives usableAITitle() /
  // usableTitle() heuristics.
  type?: string
}

export function fullCommand(s: Pick<SessionLike, 'current_command' | 'title' | 'session_id'>): string {
  return s.current_command || s.title || s.session_id.slice(0, 8)
}

// commandLabel is the SHORT row display: only the executable name
// (first whitespace-separated token, with any leading path stripped).
// `/usr/local/bin/claude --permission-mode bypassPermissions` → `claude`.
export function commandLabel(s: Pick<SessionLike, 'current_command' | 'title' | 'session_id'>): string {
  const raw = fullCommand(s)
  const firstToken = raw.split(/\s+/)[0] || raw
  return firstToken.split('/').pop() || firstToken
}

export function sessionKindLabel(s: SessionLike): string {
  if ((s.ssh_host_alias ?? '').trim()) return 'SSH'
  return s.type === 'ai' ? commandLabel(s) : ''
}

export type SessionLabelTone = 'neutral' | 'ssh' | 'codex' | 'claude' | 'agy'

export function sessionKindTone(s: SessionLike): SessionLabelTone {
  if ((s.ssh_host_alias ?? '').trim()) return 'ssh'
  if (s.type !== 'ai') return 'neutral'
  const label = commandLabel(s).toLowerCase()
  return label === 'codex' || label === 'claude' || label === 'agy' ? label : 'neutral'
}

export function sshEndpoint(s: Pick<SessionLike, 'host' | 'user'>): string {
  const host = (s.host ?? '').trim()
  const user = (s.user ?? '').trim()
  if (host && user) return `${user}@${host}`
  return host || user
}

export function rowTitle(s: SessionLike): string {
  const lines: string[] = []
  const alias = (s.ssh_host_alias ?? '').trim()
  const endpoint = alias ? sshEndpoint(s) : ''
  const cmd = fullCommand(s)
  for (const value of [alias, endpoint, cmd, s.cwd ?? '']) {
    if (value && !lines.includes(value)) lines.push(value)
  }
  return lines.join('\n')
}

function basenameFromCwd(cwd: string | undefined): string {
  const stripped = (cwd ?? '').replace(/\/+$/, '')
  if (!stripped) return ''
  return stripped.split('/').pop() ?? ''
}

function stripCodexAnimatedTitlePrefix(title: string): string {
  return title.replace(/^[\s:：;·•∙.∷⋮⋯\u2800-\u28ff]+/u, '').trim()
}

function codexAnimatedCwdTitle(
  title: string,
  currentCommand: string | undefined,
  cwd: string | undefined,
): string {
  if (!currentCommand) return ''
  const base = basenameFromCwd(cwd)
  if (!base) return ''
  const strippedTitle = stripCodexAnimatedTitlePrefix(title)
  if (commandLabel({ current_command: currentCommand, title: '', session_id: '' }) !== 'codex') return ''
  return strippedTitle === base ? strippedTitle : ''
}

// usableAITitle returns the OSC 0/1/2 title only when the session is
// classified as AI. Kept because TabBar.tabTitle uses it: on the tab
// strip we want shell sessions to display their cwd basename (via
// shortTitle) rather than an ugly `user@host: ~/dir` OSC title.
export function usableAITitle(s: Pick<SessionLike, 'current_command' | 'title' | 'type' | 'cwd'>): string {
  if (s.type !== 'ai') return ''
  const title = (s.title ?? '').trim()
  if (!title) return ''
  const codexCwdTitle = codexAnimatedCwdTitle(title, s.current_command, s.cwd)
  if (codexCwdTitle) return codexCwdTitle
  return title
}

// usableTitle returns SessionInfo.Title (from OSC 0/1/2 or user
// labelling) for the sidebar row's primary label, when it carries
// signal beyond the executable name:
//   - non-empty after trim
//   - not a redundant view of the shell itself. Both the bare basename
//     ("zsh") and the full binary path ("/usr/bin/zsh", "/bin/zsh")
//     are common OSC 2 values that /etc/zshrc / init scripts emit via
//     `\e]2;$SHELL\a`; showing either as the row label duplicates
//     commandLabel with more noise, so fall through.
// Runs for every session type — real remote shell sessions typically
// have their prompt drive the OSC 2 title to the project directory
// or a user-set label; hiding those behind an AI-only gate makes
// every shell row collapse to "zsh".
export function usableTitle(s: Pick<SessionLike, 'current_command' | 'title' | 'type' | 'cwd' | 'session_id'>): string {
  const title = (s.title ?? '').trim()
  if (!title) return ''
  const codexCwdTitle = codexAnimatedCwdTitle(title, s.current_command, s.cwd)
  if (codexCwdTitle) return codexCwdTitle
  // Compare against what commandLabel would render for THIS session
  // (keep the full data — the important case is current_command="" and
  // title="/usr/bin/zsh", where commandLabel walks through title itself
  // and derives "zsh").
  const cmdBase = commandLabel(s)
  if (title === cmdBase) return ''
  const titleBase = title.split('/').pop()
  if (titleBase && titleBase === cmdBase) return ''
  return title
}

// titleOrCommand is the sidebar row's primary label: session title
// when meaningful (see usableTitle), else the short executable name.
// Prior name aiTitleOrCommand gated on session.type === 'ai' — the
// gate has been dropped so real remote shell sessions surface their
// OSC 2 title (typically the project directory or a user-set label)
// instead of every row collapsing to "zsh".
export function titleOrCommand(s: SessionLike): string {
  const alias = (s.ssh_host_alias ?? '').trim()
  if (alias) return alias
  const title = usableTitle(s)
  if (title) return title
  return commandLabel(s)
}

// hostName resolves a host display name for a group key. The list is the
// sessions inside that group — the caller picks them out of byHost. Falls
// back to hostId, then to the provided unknown-host label.
export function hostName(
  hostId: string,
  list: { host?: string }[] | undefined,
  unknownHost: string,
): string {
  const first = list?.[0]
  return first?.host || hostId || unknownHost
}

// coResidentIndex assigns 1-based numbers to host_ids that physically live on
// the same machine as the caller (`localHost` = this machine's OS hostname).
// Returns an empty map when localHost is empty or when fewer than 2 local
// host_ids exist — callers render the bare host name in those cases.
// Order is lexicographic by host_id so every window sees the same numbering.
export function coResidentIndex(
  byHost: Record<string, { host?: string }[]>,
  localHost: string,
): Map<string, number> {
  if (!localHost) return new Map()
  const localHostIds: string[] = []
  for (const hid of Object.keys(byHost)) {
    const list = byHost[hid]
    if (list && list.length > 0 && (list[0]?.host ?? '') === localHost) {
      localHostIds.push(hid)
    }
  }
  if (localHostIds.length < 2) return new Map()
  localHostIds.sort()
  const out = new Map<string, number>()
  localHostIds.forEach((hid, i) => out.set(hid, i + 1))
  return out
}

// hostNameWithIndex wraps hostName() and appends a "#N" co-residence suffix
// when an index is provided. Index 0 / undefined → no suffix (the helper
// stays no-op for the single-instance default).
export function hostNameWithIndex(
  hostId: string,
  list: { host?: string }[] | undefined,
  unknownHost: string,
  index: number | undefined,
): string {
  const base = hostName(hostId, list, unknownHost)
  return index && index >= 1 ? `${base} #${index}` : base
}
