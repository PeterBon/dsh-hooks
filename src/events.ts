import type { Session, SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { HookContext } from './context.js'
import type { HookSpec, NumericMatch, TurnEndReasonKind } from './config.js'
import type { DailyUsageTotals, UsageTotals } from './usage.js'
import type { AgentLike } from './types.js'

export type { UsageTotals } from './usage.js'

/** `approval/asked` payload (merge-extensible, declared by dsh-user-approval). */
export interface ApprovalAskedData {
  id: string
  toolName: string
  callId?: string
  reason?: string
}

/** `approval/decided` payload (merge-extensible, declared by dsh-user-approval). */
export interface ApprovalDecidedData {
  id: string
  outcome: string
}

/** `session/title` payload (merge-extensible, declared by dsh-session-title). */
export interface SessionTitleEventData {
  title: string
  messageSeqs: number[]
  source: { kind: 'fallback' } | { kind: 'provider'; provider?: unknown } | { kind: 'user' }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'approval/asked': ApprovalAskedData
    'approval/decided': ApprovalDecidedData
    'session/title': SessionTitleEventData
  }
}

/** Agent lifecycle payloads (structural; emitted by dsh-agent's AgentService). */
export interface AgentCreatedPayload {
  agent: AgentLike
  /** Why this session lifecycle began (DSH SessionStartSource; startup/resume emitted today). */
  source?: unknown
  /** Factory initialization cancellation signal, when the host provides one. */
  signal?: AbortSignal
}

export interface AgentDisposedPayload {
  agent: AgentLike
}

export interface AgentErrorPayload {
  agent: AgentLike
  turn?: number
  step?: number
  error?: unknown
}

export interface AgentStatusPayload {
  agent: AgentLike
  status?: unknown
}

/** Per-session turn start timestamps for duration reporting. */
const turnStarts = new Map<string, number>()

/**
 * Tool name + start timestamp for an in-flight call, remembered at
 * `tool/call` and consumed at `tool/result` (name back-fill + duration).
 */
const callTools = new Map<string, { tool: string; startedAt: number }>()

/** Approval identity remembered at `approval/asked` and consumed at `approval/decided`. */
const approvalTools = new Map<string, { toolName: string; callId?: string }>()

function sessionKey(session: Session): string {
  return String(session.id)
}

function callKey(session: Session, callId: unknown): string {
  return `${sessionKey(session)}\u0000${String(callId)}`
}

function approvalKey(session: Session, id: unknown): string {
  return `${sessionKey(session)}\u0000${String(id)}`
}

/**
 * Best-effort access to a session's event log across harness versions.
 *
 * dsh ≤ 0.1.4 exposed the append-only log as a plain `session.events` array.
 * 0.1.5-rc.1 made that array private (`eventsSnapshot`) and published methods
 * instead: `snapshotEvents(from?, to?)` (whole log, frozen), `ownEvents()`
 * (events after a fork-inherited prefix) and `eventAt(seq)`. Reading only the
 * legacy array silently yielded `[]` there, which blanked the session title,
 * the turn content and the turn usage at once.
 *
 * Preference order: the full snapshot, except for a forked (seeded) session
 * where the fork-inherited prefix belongs to the parent — then its own events
 * are the right scope. Legacy arrays still work, and any accessor that throws
 * degrades to "no log" instead of breaking hook dispatch.
 */
function sessionEvents(session: Session): readonly SessionEvent[] {
  const candidate = session as unknown as {
    snapshotEvents?: () => readonly SessionEvent[]
    ownEvents?: () => readonly SessionEvent[]
    inheritedEventCount?: unknown
    events?: unknown
  }
  try {
    if (typeof candidate.snapshotEvents === 'function') {
      const inherited = typeof candidate.inheritedEventCount === 'number' ? candidate.inheritedEventCount : 0
      if (inherited > 0 && typeof candidate.ownEvents === 'function') return candidate.ownEvents()
      return candidate.snapshotEvents()
    }
    if (typeof candidate.ownEvents === 'function') return candidate.ownEvents()
    if (Array.isArray(candidate.events)) return candidate.events as readonly SessionEvent[]
  } catch {
    // A hostile/broken accessor must never break hook dispatch.
  }
  return []
}

/** Concatenate the text blocks of a message's content, or undefined. */
function textOfBlocks(content: readonly { type?: unknown; text?: unknown }[] | undefined): string | undefined {
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  const text = parts.join('\n\n').trim()
  return text || undefined
}

/** Terminal-safe single line for a title: strip control/escape sequences. */
function oneLineTitle(input: unknown): string {
  return String(input)
    .replace(/\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Readable session title for notification cards. Mirrors the harness
 * session-title conventions without depending on the title service:
 * prefer the latest `session/title` log event (explicit rename, LLM title, or
 * deterministic fallback), otherwise derive one from the first direct human
 * prompt, as `dsh-session-title`'s fallback does.
 */
export function sessionTitle(session: Session): string | undefined {
  const events = sessionEvents(session)
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i] as unknown as { type?: unknown; data?: { title?: unknown } }
    if (event.type !== 'session/title') continue
    const title = oneLineTitle(event.data?.title)
    if (title) return title.slice(0, 60)
  }
  for (const event of events) {
    if (event.type !== 'user/message') continue
    if ((event.data.source as { kind?: unknown }).kind !== 'user') continue
    const text = textOfBlocks(event.data.content)
    if (!text) continue
    const title = oneLineTitle(text)
    if (title) return title.slice(0, 60)
  }
  return undefined
}

/**
 * Resolved titles, keyed by session id. `baseContext` needs the session name on
 * **every** classified event, and the lookup walks the whole log (on the host's
 * fresh frozen copy) — per-event scanning is the hot path of a long session.
 * A cached `undefined` is meaningful: "this session has no title yet", so the
 * walk is not repeated on every following event.
 */
const sessionTitles = new Map<string, string | undefined>()

/**
 * Session title through {@link sessionTitles}: computed once per session, then
 * refreshed by {@link rememberSessionTitle} from the events that can change it.
 */
export function cachedSessionTitle(session: Session): string | undefined {
  const id = sessionKey(session)
  if (sessionTitles.has(id)) return sessionTitles.get(id)
  const title = sessionTitle(session)
  sessionTitles.set(id, title)
  return title
}

/** Refresh the cached title after an event that can set or rename it. */
export function rememberSessionTitle(session: Session): void {
  sessionTitles.set(sessionKey(session), sessionTitle(session))
}

/**
 * The turn's final assistant text, from the last `assistant/message` of that
 * turn. Capped so the environment snapshot stays small — card builders apply
 * their own display truncation.
 */
export function turnContent(session: Session, turn: number): string | undefined {
  return turnDigest(session, turn).content
}

/** One turn's derived facts: final assistant text plus summed token usage. */
export interface TurnDigest {
  content?: string
  usage?: UsageTotals
}

/**
 * Walk the session log **once** for a turn and return both the final assistant
 * text and the summed usage.
 *
 * `turnContent` and `turnUsage` used to walk the log separately, and the host's
 * `snapshotEvents()` returns a fresh frozen copy per call, so every `turn/end`
 * paid two full array copies plus two scans on a long session. Callers that
 * need both go through here; the two single-purpose accessors remain as thin
 * wrappers for compatibility.
 */
export function turnDigest(session: Session, turn: number): TurnDigest {
  let content: string | undefined
  let usage: UsageTotals | undefined
  for (const event of sessionEvents(session)) {
    if (event.type !== 'assistant/message') continue
    if (event.data.turn !== turn) continue
    const text = textOfBlocks(event.data.message.content)
    if (text) content = text
    const reported = event.data.usage as UsageLike | undefined
    if (typeof reported?.inputTokens !== 'number') continue
    usage ??= { inputTokens: 0, outputTokens: 0 }
    usage.inputTokens += reported.inputTokens
    usage.outputTokens += reported.outputTokens
    if (typeof reported.cacheReadTokens === 'number') {
      usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + reported.cacheReadTokens
    }
    if (typeof reported.cacheWriteTokens === 'number') {
      usage.cacheWriteTokens = (usage.cacheWriteTokens ?? 0) + reported.cacheWriteTokens
    }
    if (typeof reported.reasoningTokens === 'number') {
      usage.reasoningTokens = (usage.reasoningTokens ?? 0) + reported.reasoningTokens
    }
  }
  return { content: content === undefined ? undefined : content.slice(0, 4000), usage }
}

/** Structural token accounting (disjoint counts; cache fields optional). */
interface UsageLike {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

/**
 * Sum the `usage` of every `assistant/message` of a turn. Steps without
 * reported accounting are skipped; returns undefined when no step reported
 * any usage (adapters may omit it entirely).
 */
export function turnUsage(session: Session, turn: number): UsageTotals | undefined {
  return turnDigest(session, turn).usage
}

export function rememberTurnStart(session: Session): void {
  turnStarts.set(sessionKey(session), Date.now())
}

function takeDuration(session: Session): number | undefined {
  const key = sessionKey(session)
  const started = turnStarts.get(key)
  turnStarts.delete(key)
  return started === undefined ? undefined : Date.now() - started
}

export function clearTurnTracking(session: Session): void {
  turnStarts.delete(sessionKey(session))
}

/**
 * Drop every pairing this session left behind: its turn-start timestamp, its
 * in-flight `tool/call` entries, and its pending `approval/asked` entries.
 *
 * Called when a session leaves the store. Without it the three maps above grow
 * for the life of the host process — a `tool/call` whose result never arrives
 * (interrupted turn, killed subagent) or an unanswered approval keeps its entry
 * forever, and every session that starts a turn without a normal `turn/end`
 * leaves a timestamp behind.
 */
export function clearSessionTracking(session: Session): void {
  const id = sessionKey(session)
  turnStarts.delete(id)
  sessionTitles.delete(id)
  const prefix = `${id}\u0000`
  for (const key of callTools.keys()) if (key.startsWith(prefix)) callTools.delete(key)
  for (const key of approvalTools.keys()) if (key.startsWith(prefix)) approvalTools.delete(key)
}

/** Does a declared hook match this event (type + optional `when` filter)? */
export function hookMatches(spec: HookSpec, event: string, reasonKind?: TurnEndReasonKind): boolean {
  if (spec.on !== event) return false
  if (spec.when === undefined) return true
  // v1 `when` semantics: only `turn/end` carries a reason to filter on.
  if (event !== 'turn/end') return true
  return spec.when === reasonKind
}

/** Comparison-prefixed string syntax: `'>10000'`, `'>=5'`, `'<2'`, `'<=9'`, `'=42'`. */
const COMPARE_STRING = /^([<>]=?|=)\s*(-?\d+(?:\.\d+)?)$/

const OPERATOR_SYMBOLS: Record<string, keyof NumericMatch> = {
  '>': 'gt',
  '>=': 'gte',
  '<': 'lt',
  '<=': 'lte',
  '=': 'eq',
}

/** Symbol/field form of a comparison matcher: `{ gt: 10000 }`, `' > 10000'`, … */
function numericOps(value: RegExp | NumericMatch): NumericMatch | undefined {
  if (!(value instanceof RegExp)) return value
  const parsed = COMPARE_STRING.exec(value.source)
  if (parsed === null) return undefined
  const op = OPERATOR_SYMBOLS[parsed[1]]
  if (op === undefined) return undefined
  return { [op]: Number(parsed[2]) }
}

/** Does a numeric context field satisfy every declared comparison op? */
function compareNumber(n: number, ops: NumericMatch): boolean {
  // Fail closed: an empty comparison object (`match: { turn: {} }`) declares no
  // condition at all, so it must not match everything. The alternative — a
  // typo'd filter silently matching every event — is the more dangerous one.
  let compared = false
  if (ops.gt !== undefined) {
    if (!(n > ops.gt)) return false
    compared = true
  }
  if (ops.gte !== undefined) {
    if (!(n >= ops.gte)) return false
    compared = true
  }
  if (ops.lt !== undefined) {
    if (!(n < ops.lt)) return false
    compared = true
  }
  if (ops.lte !== undefined) {
    if (!(n <= ops.lte)) return false
    compared = true
  }
  if (ops.eq !== undefined) {
    if (!(n === ops.eq)) return false
    compared = true
  }
  return compared
}

/**
 * Apply the optional `match` field → filter map. Each value is either a
 * regex (compiled by the config schema; tested against the String-coerced
 * field) or a numeric comparison — declared as an object (`{ gt: 10000 }`)
 * or as a string that parses as one (`'>10000'`). Comparison semantics
 * apply only when the context field is a number; on a non-numeric field a
 * comparison never matches. Every declared filter must pass. An empty or
 * absent `match` passes everything; unsupported shapes never match.
 */
export function matchFilters(
  match: Record<string, RegExp | NumericMatch> | undefined,
  ctx: HookContext,
): boolean {
  if (match === undefined) return true
  for (const [field, pattern] of Object.entries(match)) {
    const value = (ctx as unknown as Record<string, unknown>)[field]
    if (value === undefined) return false
    if (pattern instanceof RegExp) {
      const ops = numericOps(pattern)
      if (ops !== undefined) {
        // Comparison syntax: numbers only, never coerced strings.
        if (typeof value !== 'number' || !compareNumber(value, ops)) return false
        continue
      }
      if (!pattern.test(String(value))) return false
      continue
    }
    // Object form `{ gt: … }` comes pre-typed from the schema.
    if (typeof pattern === 'object' && pattern !== null) {
      if (typeof value !== 'number' || !compareNumber(value, pattern)) return false
      continue
    }
    return false
  }
  return true
}

/**
 * Session-header lineage/metadata shared by every session-backed context:
 * subagent parentage, delegation depth, creation time, and agent preset.
 */
function sessionMeta(session: Session): Pick<
  HookContext,
  'parentSessionId' | 'subagent' | 'delegationDepth' | 'sessionCreatedAt' | 'agentPreset'
> {
  const header = session.header
  return {
    parentSessionId: header.parentSession,
    subagent: header.origin === 'subagent',
    delegationDepth: header.delegationDepth ?? 0,
    sessionCreatedAt: header.createdAt,
    agentPreset: header.agentPreset,
  }
}

function baseContext(session: Session, event: string): HookContext {
  return {
    event,
    sessionId: sessionKey(session),
    sessionName: cachedSessionTitle(session),
    cwd: session.header.cwd,
    ...sessionMeta(session),
    timestamp: new Date().toISOString(),
  }
}

export function turnEndContext(session: Session, turn: number, reason: TurnEndReason | string): HookContext {
  const kind = typeof reason === 'string' ? reason : reason.kind
  let error: string | undefined
  if (typeof reason === 'object' && reason !== null && kind === 'error') {
    const failure = (reason as { error?: { message?: unknown } }).error
    if (typeof failure?.message === 'string') error = failure.message
  }
  const digest = turnDigest(session, turn)
  return {
    ...baseContext(session, 'turn/end'),
    turn,
    reason: kind,
    durationMs: takeDuration(session),
    error,
    content: digest.content,
    usageInputTokens: digest.usage?.inputTokens,
    usageOutputTokens: digest.usage?.outputTokens,
    usageCacheReadTokens: digest.usage?.cacheReadTokens,
    usageCacheWriteTokens: digest.usage?.cacheWriteTokens,
    usageReasoningTokens: digest.usage?.reasoningTokens,
    // Default until index.ts fills the live count from the agents/subagents
    // services (0 = no subagent running under this session).
    runningSubagents: 0,
  }
}

export function turnStartContext(session: Session, turn: number): HookContext {
  return { ...baseContext(session, 'turn/start'), turn }
}

export function stepEndContext(session: Session, turn: number, step: number): HookContext {
  return { ...baseContext(session, 'step/end'), turn, step }
}

export function toolCallContext(
  session: Session,
  turn: number,
  step: number,
  callId: unknown,
  name: unknown,
  args: unknown,
): HookContext {
  const key = callKey(session, callId)
  const tool = typeof name === 'string' ? name : String(name)
  callTools.set(key, { tool, startedAt: Date.now() })
  return {
    ...baseContext(session, 'tool/call'),
    turn,
    step,
    tool,
    callId: String(callId),
    toolArgs: typeof args === 'string' ? args.slice(0, 4000) : undefined,
  }
}

/**
 * Last-resort tool name for a `tool/result` whose `tool/call` was never paired
 * (plugin applied mid-session, or a restart between call and result): the call
 * event is already in the session log, so read it back.
 *
 * Bounded backward walk — a call precedes its result, so a live turn's match is
 * near the end; the cap keeps a pathological log (or a stale callId) from
 * costing a full scan on every result.
 */
export function toolNameFromLog(session: Session, callId: unknown): string | undefined {
  const wanted = String(callId)
  const events = sessionEvents(session)
  const floor = Math.max(0, events.length - 500)
  for (let i = events.length - 1; i >= floor; i--) {
    const event = events[i] as unknown as { type?: unknown; data?: { callId?: unknown; name?: unknown } }
    if (event.type !== 'tool/call') continue
    if (String(event.data?.callId) !== wanted) continue
    return typeof event.data?.name === 'string' ? event.data.name : undefined
  }
  return undefined
}

export function toolResultContext(
  session: Session,
  turn: number,
  step: number,
  callId: unknown,
  message: { content?: readonly { type?: unknown; text?: unknown }[] },
  error: { name?: unknown; code?: unknown; reason?: unknown } | undefined,
): HookContext {
  const key = callKey(session, callId)
  const paired = callTools.get(key)
  if (paired !== undefined) callTools.delete(key)
  let toolError: string | undefined
  let toolErrorReason: string | undefined
  if (error !== undefined) {
    const name = typeof error.name === 'string' ? error.name : undefined
    const code = typeof error.code === 'string' ? error.code : undefined
    if (name !== undefined || code !== undefined) toolError = [name, code].filter(Boolean).join(': ')
    // The host's failure facts carry a human-readable `reason` beside the
    // machine identity; it used to be dropped, leaving the notification with a
    // bare `ToolError: ENOENT`.
    if (typeof error.reason === 'string' && error.reason.trim() !== '') {
      toolErrorReason = error.reason.slice(0, 1000)
    }
  }
  const content = textOfBlocks(message.content)
  return {
    ...baseContext(session, 'tool/result'),
    turn,
    step,
    // Fall back to the log when the live pairing is missing, so a result after
    // a restart still carries its tool name (and `match: { tool: … }` works).
    tool: paired?.tool ?? toolNameFromLog(session, callId),
    callId: String(callId),
    toolDurationMs: paired === undefined ? undefined : Date.now() - paired.startedAt,
    toolError,
    toolErrorReason,
    content: content === undefined ? undefined : content.slice(0, 4000),
  }
}

export function userMessageContext(session: Session, content: readonly { type?: unknown; text?: unknown }[], source: unknown): HookContext {
  const kind = typeof source === 'object' && source !== null && 'kind' in source
    ? String((source as { kind?: unknown }).kind)
    : undefined
  const text = textOfBlocks(content)
  return {
    ...baseContext(session, 'user/message'),
    source: kind,
    content: text === undefined ? undefined : text.slice(0, 4000),
  }
}

export function titleContext(session: Session, title: unknown, source: unknown): HookContext {
  const kind = typeof source === 'object' && source !== null && 'kind' in source
    ? String((source as { kind?: unknown }).kind)
    : undefined
  const cleaned = title === undefined ? undefined : oneLineTitle(title)
  return {
    ...baseContext(session, 'session/title'),
    sessionName: cleaned === undefined || cleaned === '' ? undefined : cleaned.slice(0, 60),
    source: kind,
  }
}

export function sessionCreatedContext(session: Session): HookContext {
  return {
    event: 'session/created',
    sessionId: sessionKey(session),
    sessionName: sessionTitle(session),
    cwd: session.header.cwd,
    ...sessionMeta(session),
    timestamp: new Date().toISOString(),
  }
}

export function sessionDisposedContext(session: Session): HookContext {
  return {
    event: 'session/disposed',
    sessionId: sessionKey(session),
    sessionName: sessionTitle(session),
    cwd: session.header.cwd,
    ...sessionMeta(session),
    timestamp: new Date().toISOString(),
  }
}

export function approvalContext(session: Session, data: ApprovalAskedData): HookContext {
  approvalTools.set(approvalKey(session, data.id), { toolName: data.toolName, callId: data.callId })
  return {
    ...baseContext(session, 'approval/asked'),
    approvalId: data.id,
    tool: data.toolName,
    callId: data.callId,
    reason: data.reason,
  }
}

export function approvalDecidedContext(session: Session, data: ApprovalDecidedData): HookContext {
  const key = approvalKey(session, data.id)
  const paired = approvalTools.get(key)
  if (paired !== undefined) approvalTools.delete(key)
  return {
    ...baseContext(session, 'approval/decided'),
    approvalId: data.id,
    approvalOutcome: data.outcome,
    tool: paired?.toolName,
    callId: paired?.callId,
  }
}

/**
 * Synthetic `tree/settled` context: the session's whole subagent tree has
 * settled (no live child still running) after a turn ended with work handed
 * off. Emitted by index.ts, not classified from a session log event.
 */
export function treeSettledContext(session: Session, totalSubagents: number, treeDurationMs: number): HookContext {
  return {
    ...baseContext(session, 'tree/settled'),
    reason: 'settled',
    totalSubagents,
    treeDurationMs,
  }
}

/**
 * Synthetic `hook/failed` context: one hook failed consecutively past the
 * alert threshold. Emitted by index.ts from the runner/history outcome
 * stream, not classified from a session log event; `origin` supplies the
 * session identity of the event that triggered the failing hook.
 */
export function hookFailedContext(origin: HookContext, hookFailedHook: string, hookFailures: number): HookContext {
  return {
    event: 'hook/failed',
    sessionId: origin.sessionId,
    sessionName: origin.sessionName,
    cwd: origin.cwd,
    hookFailedHook,
    hookFailures,
    timestamp: new Date().toISOString(),
  }
}

/**
 * Synthetic `usage/daily` context: the local calendar day that just ended,
 * with its aggregated token usage. Emitted by index.ts when the day rolls
 * over (detected from ordinary event traffic — no timers); `origin` supplies
 * the session identity of the event that triggered the report.
 *
 * The token fields reuse the `turn/end` names on purpose: a hook reads the
 * same variables, with the day's aggregate instead of one turn's.
 */
export function usageDailyContext(origin: HookContext, totals: DailyUsageTotals): HookContext {
  return {
    event: 'usage/daily',
    sessionId: origin.sessionId,
    sessionName: origin.sessionName,
    cwd: origin.cwd,
    usageDay: totals.day,
    usageTurns: totals.turns,
    usageSessions: totals.sessions,
    usageInputTokens: totals.inputTokens,
    usageOutputTokens: totals.outputTokens,
    // Only fields some turn actually reported: an absent variable is easier to
    // reason about (and to match on) than one that is present-but-undefined.
    ...(totals.cacheReadTokens !== undefined ? { usageCacheReadTokens: totals.cacheReadTokens } : {}),
    ...(totals.cacheWriteTokens !== undefined ? { usageCacheWriteTokens: totals.cacheWriteTokens } : {}),
    ...(totals.reasoningTokens !== undefined ? { usageReasoningTokens: totals.reasoningTokens } : {}),
    timestamp: new Date().toISOString(),
  }
}

function agentCwd(agent: AgentLike): string | undefined {
  const cwd = agent.session?.header?.cwd
  return typeof cwd === 'string' ? cwd : undefined
}

export function agentCreatedContext(agent: AgentLike): HookContext {
  return {
    event: 'agent/created',
    sessionId: String(agent.id),
    cwd: agentCwd(agent),
    timestamp: new Date().toISOString(),
  }
}

/**
 * `SessionStart` context: the same `agent/created` lifecycle edge, enriched
 * with the DSH start `source` and the session header lineage. `source` is
 * passed through from the host (DSH 0.4.0-rc.1 emits startup/resume; clear and
 * compact are reserved by the host type until its driver lands).
 */
export function sessionStartContext(agent: AgentLike, source: unknown): HookContext {
  const session = agent.session as unknown as Session | undefined
  const sourceKind = typeof source === 'string' && source !== '' ? source : 'startup'
  const sessionId = session?.id !== undefined ? String(session.id) : String(agent.id)
  const base: HookContext = {
    event: 'SessionStart',
    sessionId,
    cwd: agentCwd(agent),
    source: sourceKind,
    timestamp: new Date().toISOString(),
  }
  if (session?.header === undefined) return base
  let sessionName: string | undefined
  try {
    sessionName = sessionTitle(session)
  } catch {
    sessionName = undefined
  }
  return {
    ...base,
    sessionName,
    ...sessionMeta(session),
  }
}

export function agentDisposedContext(agent: AgentLike): HookContext {
  return {
    event: 'agent/disposed',
    sessionId: String(agent.id),
    cwd: agentCwd(agent),
    timestamp: new Date().toISOString(),
  }
}

export function agentErrorContext(agent: AgentLike, turn: number | undefined, error: unknown): HookContext {
  return {
    event: 'agent/error',
    sessionId: String(agent.id),
    cwd: agentCwd(agent),
    turn,
    error: errorText(error),
    timestamp: new Date().toISOString(),
  }
}

export function agentStatusContext(agent: AgentLike, status: unknown): HookContext {
  return {
    event: 'agent/status',
    sessionId: String(agent.id),
    cwd: agentCwd(agent),
    status: statusText(status),
    timestamp: new Date().toISOString(),
  }
}

/**
 * A `tool/result` message block, covering both host shapes: dsh 0.2 puts the
 * tool's output blocks directly on the message and keeps the call id on the
 * message, while 0.1 wrapped them in a single `tool-result` block that carried
 * its own `toolCallId` and nested `content`.
 */
interface ToolResultBlockLike {
  type?: unknown
  text?: unknown
  toolCallId?: unknown
  content?: readonly { type?: unknown; text?: unknown }[]
}

/** Classify a session event into a hook context, or undefined when unmapped. */
export function classifySessionEvent(session: Session, event: SessionEvent): HookContext | undefined {
  switch (event.type) {
    case 'turn/start':
      rememberTurnStart(session)
      return turnStartContext(session, event.data.turn)
    case 'turn/end':
      return turnEndContext(session, event.data.turn, event.data.reason)
    case 'step/end':
      return stepEndContext(session, event.data.turn, event.data.step)
    case 'tool/call':
      return toolCallContext(
        session,
        event.data.turn,
        event.data.step,
        event.data.callId,
        event.data.name,
        event.data.arguments,
      )
    case 'tool/result': {
      // The call id is not on the event envelope — resolve it structurally with
      // fallbacks. dsh 0.2 carries it as the message-level `toolCallId` and
      // stores the tool's output blocks directly on `content`; the pre-0.2
      // `tool-result` wrapper block (whose own `content` held the output, and
      // which is what old session logs replay on resume) is still unwrapped.
      const content = event.data.message.content as unknown as readonly ToolResultBlockLike[]
      const wrapped = content.find((block) => block?.type === 'tool-result')
      const callId =
        (event.data.message as { toolCallId?: unknown }).toolCallId ??
        wrapped?.toolCallId ??
        (event.data.message.source as { callId?: unknown } | undefined)?.callId
      return toolResultContext(
        session,
        event.data.turn,
        event.data.step,
        callId,
        { content: wrapped?.content ?? content },
        event.data.error,
      )
    }
    case 'user/message':
      // The first direct prompt can become the session's derived title.
      if (sessionTitles.get(sessionKey(session)) === undefined) rememberSessionTitle(session)
      return userMessageContext(session, event.data.content, event.data.source)
    case 'approval/asked':
      return approvalContext(session, event.data)
    case 'approval/decided':
      return approvalDecidedContext(session, event.data)
    case 'session/title':
      // Refresh before building the context: this event carries the new name,
      // and `baseContext` reads the cache.
      rememberSessionTitle(session)
      return titleContext(session, event.data.title, event.data.source)
    default:
      return undefined
  }
}

/** Best-effort error text from an arbitrary thrown value. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

/** Best-effort status text from an agent status payload. */
export function statusText(status: unknown): string {
  if (typeof status === 'string') return status
  if (typeof status === 'object' && status !== null && 'kind' in status) {
    const kind = (status as { kind?: unknown }).kind
    if (typeof kind === 'string') return kind
  }
  return String(status)
}
