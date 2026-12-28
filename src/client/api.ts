/**
 * /dsh-hooks/* API client for the browser half. Framework-free — every
 * function takes the fetch implementation as an optional last parameter so
 * tests can inject mocks. Envelope errors surface as null + console.warn,
 * never throws: the panel must degrade, not crash.
 */
import type { DshHooksLocaleKey, DshHooksTranslate } from './i18n.ts'

/**
 * Sent by the API client when the request itself failed (offline, DNS, …).
 * The UI maps this sentinel to its localized `error.network` copy; transport
 * failures must not bake a language into the framework-free client.
 */
export const NETWORK_ERROR = 'network-error'

/** One hook as the status route describes it (string regexes, no secrets). */
export interface HookDescriptor {
  index: number
  on: string
  when?: string
  match?: Record<string, string>
  projects?: string[]
  run?: string
  inject?: boolean
  notify?: { channel: 'webhook' | 'desktop' | 'feishu'; url?: string; slack?: boolean }
  input?: 'env' | 'stdin'
  timeoutMs?: number
  retries?: number
  retryDelayMs?: number
  enabled?: boolean
  cwd?: 'session' | string
  maxConcurrent?: number
  debounceMs?: number
}

/** Wire shape the hook editor saves back (string regexes). */
export interface HookWireSpec {
  on: string
  when?: string
  match?: Record<string, string>
  projects?: string[]
  run?: string
  inject?: boolean
  notify?: { channel: 'webhook' | 'desktop' | 'feishu'; url?: string; slack?: boolean } | null
  input?: 'env' | 'stdin'
  timeoutMs?: number
  retries?: number
  retryDelayMs?: number
  enabled?: boolean
  cwd?: 'session' | string
  maxConcurrent?: number
  debounceMs?: number
}

export interface HookStats {
  inFlight: number
  pendingRetries: number
  recentFailures: number
}

export interface StatusInfo {
  name: string
  version: string
  /** Profile the plugin is running inside (empty when the host did not say). */
  profile?: string
  /** Existing profiles the editor may write to (running profile included). */
  profiles?: string[]
  hookCount: number
  historyCount: number
  hooks: HookDescriptor[]
  stats: HookStats
}

export type HistoryKind = 'run' | 'notify'

export interface HistoryRecord {
  ts: number
  kind: HistoryKind
  event: string
  command: string
  /** 1-based index of the hook that produced this record (older records lack it). */
  hookIndex?: number
  sessionId?: string
  sessionName?: string
  outcome: string
  exitCode?: number
  durationMs?: number
  error?: string
}

export interface TestLine {
  index: number
  matched: boolean
  why: string
  summary: string
}

export interface TestResult {
  event: string
  reason?: string
  /** Context fields the server actually simulated (numeric, string, or boolean). */
  fields?: Record<string, number | string | boolean>
  executed: boolean
  total: number
  matched: number
  lines: TestLine[]
}

interface Envelope<T> {
  ok: boolean
  value?: T
  error?: { code: string; message: string }
}

async function getJson<T>(path: string, fetchFn: typeof fetch): Promise<T | null> {
  try {
    const response = await fetchFn(path, { headers: { accept: 'application/json' } })
    if (!response.ok) {
      console.warn(`[dsh-hooks-ui] GET ${path} → HTTP ${response.status}`)
      return null
    }
    const envelope = (await response.json()) as Envelope<T>
    if (!envelope.ok) {
      console.warn(`[dsh-hooks-ui] GET ${path} → ${envelope.error?.message ?? 'unknown error'}`)
      return null
    }
    return envelope.value ?? null
  } catch (error) {
    console.warn(`[dsh-hooks-ui] GET ${path} failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

export async function fetchStatus(fetchFn: typeof fetch = fetch): Promise<StatusInfo | null> {
  return getJson<StatusInfo>('/dsh-hooks/status', fetchFn)
}

export async function fetchHistory(n = 50, fetchFn: typeof fetch = fetch): Promise<HistoryRecord[] | null> {
  const capped = Math.max(1, Math.min(500, Math.floor(n)))
  return getJson<HistoryRecord[]>(`/dsh-hooks/history?n=${capped}`, fetchFn)
}

/** Outcomes a hook run can end in (kept in sync with the host record type). */
export const HISTORY_OUTCOMES = [
  'spawned',
  'exit-0',
  'exit-nonzero',
  'timeout',
  'spawn-failed',
  'skipped',
  'sent',
  'send-failed',
] as const

/** Active history filters; an unset field means "no filter". */
export interface HistoryFilter {
  /** Exact event name (`turn/end`, …). */
  event?: string
  /** Exact outcome (`exit-0`, `send-failed`, …). */
  outcome?: string
  /** Case-insensitive substring of the session id or readable name. */
  session?: string
  /** Only failures and timeouts (the tones the timeline paints red/amber). */
  failed?: boolean
  /** Only records attributed to this 1-based hook index. */
  hookIndex?: number
}

/**
 * Apply the panel's filters to a batch of records. The three conditions are
 * AND-ed; an empty filter keeps everything (the timeline's default view).
 */
export function filterHistory(records: readonly HistoryRecord[], filter: HistoryFilter): HistoryRecord[] {
  const session = filter.session?.trim().toLowerCase()
  return records.filter((record) => {
    if (filter.event !== undefined && filter.event !== '' && record.event !== filter.event) return false
    if (filter.outcome !== undefined && filter.outcome !== '' && record.outcome !== filter.outcome) return false
    if (filter.failed === true) {
      const tone = outcomeTone(record.outcome)
      if (tone !== 'bad' && tone !== 'warn') return false
    }
    if (filter.hookIndex !== undefined && record.hookIndex !== filter.hookIndex) return false
    if (session !== undefined && session !== '') {
      const id = record.sessionId?.toLowerCase() ?? ''
      const name = record.sessionName?.toLowerCase() ?? ''
      if (!id.includes(session) && !name.includes(session)) return false
    }
    return true
  })
}

/** Serialize records as JSONL — byte-compatible with the on-disk history log. */
export function historyToJsonl(records: readonly HistoryRecord[]): string {
  if (records.length === 0) return ''
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
}

/** Download file name for a history export, stamped with local time. */
export function historyExportName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `dsh-hooks-history-${stamp}.jsonl`
}

export interface TestRequest {
  event: string
  reason?: string
  tool?: string
  /**
   * Numeric context overrides (runningSubagents, durationMs, usage*, …).
   * The server rejects unknown names or non-finite values with a 400, which
   * surfaces here as `null` plus a console warning.
   */
  fields?: Record<string, number | string | boolean>
  execute?: boolean
}

export async function postTest(body: TestRequest, fetchFn: typeof fetch = fetch): Promise<TestResult | null> {
  const result = await postTestDetailed(body, fetchFn)
  return result.ok ? result.result : null
}

export type DetailedTestResult = { ok: true; result: TestResult } | { ok: false; error: string }

/**
 * Same POST as {@link postTest}, but keeps the failure reason so the panel can
 * show it instead of silently dropping the run.
 */
export async function postTestDetailed(
  body: TestRequest,
  fetchFn: typeof fetch = fetch,
): Promise<DetailedTestResult> {
  try {
    const response = await fetchFn('/dsh-hooks/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const envelope = (await response.json()) as Envelope<TestResult>
    if (!response.ok || !envelope.ok) {
      const message = envelope.error?.message ?? `HTTP ${response.status}`
      console.warn(`[dsh-hooks-ui] POST /dsh-hooks/test → ${message}`)
      return { ok: false, error: message }
    }
    return { ok: true, result: envelope.value ?? ({} as TestResult) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[dsh-hooks-ui] POST /dsh-hooks/test failed: ${message}`)
    return { ok: false, error: NETWORK_ERROR }
  }
}

// ---- Feishu connect flow -------------------------------------------------

export type FeishuSetupStatus = 'pending' | 'succeeded' | 'failed'

export interface FeishuSetupSnapshot {
  status: FeishuSetupStatus
  startedAt: number
  expiresAtMs?: number
  qrUrl?: string
  qrDataUrl?: string
  appId?: string
  error?: string
}

export interface FeishuStatusInfo {
  configured: boolean
  appId: string | null
  targetKind: string | null
  target: string | null
  setup: FeishuSetupSnapshot | null
  /** Card content truncation length (characters). */
  resultMaxChars: number
  /** Sample card content truncated at resultMaxChars. */
  preview: string
}

export interface FeishuActionResult {
  ok: boolean
  error?: string
  setup?: FeishuSetupSnapshot
  message?: string
  resultMaxChars?: number
}

/** POST a JSON action and surface the envelope result (error message included). */
async function postFeishu(
  path: string,
  body: Record<string, unknown>,
  fetchFn: typeof fetch,
): Promise<FeishuActionResult> {
  try {
    const response = await fetchFn(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const envelope = (await response.json()) as Envelope<Record<string, unknown>>
    if (!response.ok || !envelope.ok) {
      return { ok: false, error: envelope.error?.message ?? `HTTP ${response.status}` }
    }
    const value = envelope.value ?? {}
    return {
      ok: true,
      setup: value.setup as FeishuSetupSnapshot | undefined,
      message: typeof value.message === 'string' ? value.message : undefined,
      resultMaxChars: typeof value.resultMaxChars === 'number' ? value.resultMaxChars : undefined,
    }
  } catch (error) {
    console.warn(`[dsh-hooks-ui] POST ${path} failed: ${error instanceof Error ? error.message : String(error)}`)
    return { ok: false, error: NETWORK_ERROR }
  }
}

export async function fetchFeishuStatus(fetchFn: typeof fetch = fetch): Promise<FeishuStatusInfo | null> {
  return getJson<FeishuStatusInfo>('/dsh-hooks/feishu/status', fetchFn)
}

export async function postFeishuSetup(profile: string, resultMaxChars?: number, fetchFn: typeof fetch = fetch): Promise<FeishuActionResult> {
  const body: Record<string, unknown> = { profile }
  if (resultMaxChars !== undefined) body.resultMaxChars = resultMaxChars
  return postFeishu('/dsh-hooks/feishu/setup', body, fetchFn)
}

export async function postFeishuConfig(resultMaxChars: number, fetchFn: typeof fetch = fetch): Promise<FeishuActionResult> {
  return postFeishu('/dsh-hooks/feishu/config', { resultMaxChars }, fetchFn)
}

export async function postFeishuCancel(fetchFn: typeof fetch = fetch): Promise<FeishuActionResult> {
  return postFeishu('/dsh-hooks/feishu/cancel', {}, fetchFn)
}

export async function postFeishuTest(fetchFn: typeof fetch = fetch): Promise<FeishuActionResult> {
  return postFeishu('/dsh-hooks/feishu/test', {}, fetchFn)
}

// ---- hook editor / notify tests / feishu disconnect ----------------------

export interface ActionValue {
  message?: string
  preview?: string
  hookCount?: number
  patchFile?: string
  backupPath?: string
  disconnected?: boolean
  existed?: boolean
  removedHooks?: boolean
}

/** POST a JSON action; returns the envelope value plus its error message. */
async function postValue(
  path: string,
  body: Record<string, unknown>,
  fetchFn: typeof fetch,
): Promise<FeishuActionResult & ActionValue> {
  try {
    const response = await fetchFn(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const envelope = (await response.json()) as Envelope<Record<string, unknown>>
    if (!response.ok || !envelope.ok) {
      return { ok: false, error: envelope.error?.message ?? `HTTP ${response.status}` }
    }
    const value = envelope.value ?? {}
    return {
      ok: true,
      message: typeof value.message === 'string' ? value.message : undefined,
      preview: typeof value.preview === 'string' ? value.preview : undefined,
      hookCount: typeof value.hookCount === 'number' ? value.hookCount : undefined,
      patchFile: typeof value.patchFile === 'string' ? value.patchFile : undefined,
      backupPath: typeof value.backupPath === 'string' ? value.backupPath : undefined,
      disconnected: typeof value.disconnected === 'boolean' ? value.disconnected : undefined,
      existed: typeof value.existed === 'boolean' ? value.existed : undefined,
      removedHooks: typeof value.removedHooks === 'boolean' ? value.removedHooks : undefined,
    }
  } catch (error) {
    console.warn(`[dsh-hooks-ui] POST ${path} failed: ${error instanceof Error ? error.message : String(error)}`)
    return { ok: false, error: NETWORK_ERROR }
  }
}

export type NotifyTestChannel = 'webhook' | 'desktop' | 'feishu'

export async function postNotifyTest(
  channel: NotifyTestChannel,
  url: string | undefined,
  slack: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<FeishuActionResult & ActionValue> {
  const body: Record<string, unknown> = { channel }
  if (url !== undefined && url !== '') body.url = url
  if (slack) body.slack = true
  return postValue('/dsh-hooks/notify/test', body, fetchFn)
}

export async function postHooksSave(
  profile: string,
  hooks: HookWireSpec[],
  fetchFn: typeof fetch = fetch,
): Promise<FeishuActionResult & ActionValue> {
  return postValue('/dsh-hooks/hooks/save', { profile, hooks }, fetchFn)
}

export async function postFeishuDisconnect(
  profile: string,
  removeHooks: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<FeishuActionResult & ActionValue> {
  return postValue('/dsh-hooks/feishu/disconnect', { profile, removeHooks }, fetchFn)
}

/** `HH:MM:SS` local time for a timestamp. */
export function formatTime(ts: number): string {
  const date = new Date(ts)
  const p = (value: number) => String(value).padStart(2, '0')
  return `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
}

/**
 * Timestamp for the history timeline: `HH:MM:SS` when the record is from today,
 * otherwise `MM-DD HH:MM` (with the year when it is not the current one).
 * The bare `HH:MM:SS` made records from previous days indistinguishable.
 */
export function formatHistoryTime(ts: number, now: Date = new Date()): string {
  const date = new Date(ts)
  const p = (value: number) => String(value).padStart(2, '0')
  const time = `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return time
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}-`
  return `${year}${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`
}

/** Compact duration for timeline metadata: `120ms`, `1.2s`, `2m05s`. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m${String(seconds).padStart(2, '0')}s`
}

/** Outcome code → dictionary key; unknown codes are shown verbatim. */
const OUTCOME_LABEL_KEYS: Record<string, DshHooksLocaleKey> = {
  spawned: 'outcome.spawned',
  'spawn-failed': 'outcome.spawn-failed',
  timeout: 'outcome.timeout',
  'exit-0': 'outcome.exit-0',
  'exit-nonzero': 'outcome.exit-nonzero',
  sent: 'outcome.sent',
  'send-failed': 'outcome.send-failed',
}

export function outcomeLabel(outcome: string, t: DshHooksTranslate): string {
  const key = OUTCOME_LABEL_KEYS[outcome]
  return key === undefined ? outcome : t(key)
}

export type OutcomeTone = 'ok' | 'bad' | 'warn' | 'neutral'

const OUTCOME_TONES: Record<string, OutcomeTone> = {
  'exit-0': 'ok',
  sent: 'ok',
  'exit-nonzero': 'bad',
  'spawn-failed': 'bad',
  'send-failed': 'bad',
  timeout: 'warn',
  spawned: 'neutral',
}

export function outcomeTone(outcome: string): OutcomeTone {
  return OUTCOME_TONES[outcome] ?? 'neutral'
}
