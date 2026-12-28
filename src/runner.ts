import { spawn, type ChildProcess } from 'node:child_process'
import type { HookContext } from './context.js'
import { eventLabel, renderTemplate, toEnv } from './context.js'
import type { HookSpec } from './config.js'
import type { HookRunRecord } from './history.js'

export interface RunOutcome {
  ok: boolean
  reason: 'ran' | 'timeout' | 'spawn-failed' | 'skipped'
  detail?: string
}

/** Terminal result of an awaited run, including captured stdout/stderr. */
export interface CapturedRunResult {
  outcome: 'exit-0' | 'exit-nonzero' | 'timeout' | 'spawn-failed' | 'skipped'
  stdout: string
  stderr: string
  exitCode?: number
  durationMs?: number
  error?: string
  detail?: string
}

/** Track in-flight hook runs so a missing parent never outlives teardown. */
export interface HookRunner {
  run(spec: HookSpec, ctx: HookContext, recordOverride?: RunRecord, limiter?: RunLimiter): RunOutcome
  /**
   * Run one hook and resolve with its terminal outcome plus captured stdout
   * (used by SessionStart `inject: true`). Retries reuse the normal retry
   * budget; an aborted signal terminates the child and resolves `skipped`.
   */
  runCaptured(
    spec: HookSpec,
    ctx: HookContext,
    recordOverride?: RunRecord,
    limiter?: RunLimiter,
    signal?: AbortSignal,
  ): Promise<CapturedRunResult>
  /** Live counters for the web-panel diagnostics. */
  stats(): HookRunnerStats
  dispose(): void
}

export interface HookRunnerStats {
  /** Spawned children still running (waiting for their exit). */
  inFlight: number
  /** Retry timers scheduled in the background. */
  pendingRetries: number
}

export type RunRecord = (record: Omit<HookRunRecord, 'ts'>) => void

/**
 * Per-hook concurrency gate: runs carrying the same `id` share one cap.
 * Accepted runs occupy a slot until the logical run reaches a terminal
 * outcome (retries keep the slot), so a retrying hook still counts.
 */
export interface RunLimiter {
  id: string
  max: number
}

export const DEFAULT_TIMEOUT_MS = 10000
export const DEFAULT_RETRY_DELAY_MS = 500
/**
 * Ceiling for the exponential retry backoff. Without it `retryDelayMs * 2 ** n`
 * grows into minutes (`retries: 10` at the 500 ms default waits ~256 s for its
 * last attempt), which keeps a logical run — and its `maxConcurrent` slot —
 * alive long after the triggering event and makes the history timeline
 * unreadable.
 */
export const MAX_RETRY_DELAY_MS = 30_000

/** Backoff before one retry attempt: base doubling, capped at {@link MAX_RETRY_DELAY_MS}. */
export function retryDelayFor(baseDelayMs: number, attempt: number): number {
  return Math.min(baseDelayMs * 2 ** attempt, MAX_RETRY_DELAY_MS)
}

/**
 * Per-stream capture cap, in bytes. The hook's stdout/stderr is only kept for
 * failure diagnostics, so anything past 64 KiB is dropped (reading must never
 * stop — a stopped reader would fill the pipe buffer and wedge the hook).
 * Measured in real UTF-8 bytes, not UTF-16 code units: 64 Ki code units of CJK
 * would be ~192 KiB of text.
 */
const MAX_CAPTURE_BYTES = 64 * 1024

/**
 * Trim captured stdout/stderr to `maxBytes` of real UTF-8 text, cutting on a
 * character boundary (a half-written multi-byte sequence would otherwise show
 * up as U+FFFD in the failure diagnostic). Exported for tests.
 */
export function capCaptureText(text: string, maxBytes: number = MAX_CAPTURE_BYTES): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  return Buffer.from(text, 'utf8')
    .subarray(0, maxBytes)
    .toString('utf8')
    .replace(/\uFFFD$/, '')
}

/**
 * Terminate a spawned hook process. With `shell: true` on Windows the direct
 * child is cmd.exe — killing only the shell orphans the actual hook command
 * (e.g. `node notify-feishu.mjs`), so kill the whole tree first. The direct
 * kill stays as the fallback (and the only path off Windows).
 */
export function terminate(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid !== undefined) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).unref()
    } catch {
      // taskkill unavailable — fall through to the direct kill below.
    }
  }
  child.kill()
}

/**
 * Resolve the spawn working directory for a hook: `cwd: 'session'` runs in
 * the session's cwd (falling back to the plugin process when unknown); any
 * other configured value is used verbatim (documented as an absolute path).
 */
function resolveCwd(spec: HookSpec, ctx: HookContext): string | undefined {
  if (spec.cwd === undefined) return undefined
  if (spec.cwd === 'session') return ctx.cwd ?? process.cwd()
  return spec.cwd
}

/**
 * Fire-and-forget command runner. Emissions are irreversible side effects:
 * failures only warn, never block the agent loop. Context travels through
 * environment variables (no data interpolation into the shell string);
 * `{{var}}` placeholders are substituted from the same map for explicit
 * templating by the user. `input: 'stdin'` additionally writes the full
 * context as one JSON document to stdin, and `retries` re-spawns commands
 * whose exit code is non-zero (with exponential backoff, in the background).
 * `cwd` moves the spawn into the session/project directory, and an optional
 * `limiter` caps concurrent runs per identity.
 */
export function createHookRunner(log: (line: string) => void = console.log, record?: RunRecord): HookRunner {
  const children = new Set<ReturnType<typeof spawn>>()
  const pendingRetries = new Set<ReturnType<typeof setTimeout>>()
  /** Live logical-run counts per limiter id (retries keep their slot). */
  const inFlightById = new Map<string, number>()

  function releaseSlot(limiter: RunLimiter | undefined): void {
    if (limiter === undefined) return
    const count = (inFlightById.get(limiter.id) ?? 0) - 1
    if (count <= 0) inFlightById.delete(limiter.id)
    else inFlightById.set(limiter.id, count)
  }

  function spawnOnce(
    spec: HookSpec,
    ctx: HookContext,
    attempt: number,
    recordOverride: RunRecord | undefined,
    done: ((result: CapturedRunResult) => void) | undefined,
    signal?: AbortSignal,
  ): RunOutcome {
    if (!spec.run) return { ok: false, reason: 'skipped', detail: 'no run command' }
    // Per-run override replaces the shared sink for this logical run so
    // callers can attribute outcomes (incl. retries) to one hook identity.
    const rec = recordOverride ?? record
    const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const retries = spec.retries ?? 0
    const retryDelayMs = spec.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
    const env = toEnv(ctx)
    const command = renderTemplate(spec.run, ctx)
    const useStdin = spec.input === 'stdin'
    const base = {
      kind: 'run' as const,
      event: ctx.event,
      command,
      sessionId: ctx.sessionId,
      sessionName: ctx.sessionName,
    }

    log(`[dsh-hooks] 触发 ${eventLabel(ctx)} → ${command}`)

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, {
        shell: true,
        cwd: resolveCwd(spec, ctx),
        env: { ...process.env, ...env },
        stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        // Hooks are headless: never flash a console window on Windows.
        windowsHide: true,
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      console.warn(`[dsh-hooks] spawn 失败 (${eventLabel(ctx)}): ${detail}`)
      rec?.({ ...base, outcome: 'spawn-failed', error: detail })
      done?.({ outcome: 'spawn-failed', stdout: '', stderr: '', error: detail, detail })
      return { ok: false, reason: 'spawn-failed', detail }
    }

    const startedAt = Date.now()
    rec?.({ ...base, outcome: 'spawned' })
    children.add(child)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      terminate(child)
      console.warn(`[dsh-hooks] 超时（${timeoutMs}ms），已终止：${eventLabel(ctx)}`)
      rec?.({ ...base, outcome: 'timeout', durationMs: Date.now() - startedAt })
    }, timeoutMs)
    // Never hold the process open for a hook.
    child.unref()

    if (useStdin && child.stdin) {
      // The hook may exit before reading stdin (EPIPE on write): the close
      // handler owns failure reporting, so swallow the stream error.
      child.stdin.on('error', () => {})
      child.stdin.write(JSON.stringify(ctx))
      child.stdin.end()
    }

    const captured = { out: '', err: '' }
    const capture = (target: 'out' | 'err') => (chunk: Buffer | string) => {
      captured[target] = capCaptureText(captured[target] + String(chunk))
    }
    child.stdout?.on('data', capture('out'))
    child.stderr?.on('data', capture('err'))

    child.on('error', (error) => {
      if (signal?.aborted) return
      console.warn(`[dsh-hooks] 执行出错 (${eventLabel(ctx)}): ${error.message}`)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      children.delete(child)
      const stdout = captured.out
      const stderr = captured.err
      const durationMs = Date.now() - startedAt
      if (signal?.aborted && !timedOut) {
        const detail = 'aborted'
        rec?.({ ...base, outcome: 'skipped', durationMs, error: detail })
        done?.({ outcome: 'skipped', detail, stdout, stderr, durationMs })
        return
      }
      // Timeouts and external kills (dispose) never retry; only a command
      // that actually ran and exited non-zero does.
      if (timedOut || code === null || code === 0) {
        if (!timedOut && code !== null) {
          rec?.({ ...base, outcome: 'exit-0', exitCode: 0, durationMs })
          done?.({ outcome: 'exit-0', exitCode: 0, durationMs, stdout, stderr })
        } else if (timedOut) {
          done?.({ outcome: 'timeout', durationMs, stdout, stderr })
        } else {
          done?.({ outcome: 'skipped', detail: 'terminated', stdout, stderr, durationMs })
        }
        return
      }
      if (attempt < retries) {
        const delay = retryDelayFor(retryDelayMs, attempt)
        log(`[dsh-hooks] hook 退出码 ${code}，${delay}ms 后重试（${attempt + 1}/${retries}）：${eventLabel(ctx)}`)
        const retryTimer = setTimeout(() => {
          pendingRetries.delete(retryTimer)
          if (signal?.aborted) {
            rec?.({ ...base, outcome: 'skipped', durationMs: Date.now() - startedAt, error: 'aborted' })
            done?.({ outcome: 'skipped', detail: 'aborted', stdout, stderr, durationMs: Date.now() - startedAt })
            return
          }
          spawnOnce(spec, ctx, attempt + 1, recordOverride, done, signal)
        }, delay)
        retryTimer.unref?.()
        pendingRetries.add(retryTimer)
        return
      }
      const tail = captured.err.trim()
      const detail = tail === '' ? '' : `，stderr：${tail.slice(-400)}`
      console.warn(`[dsh-hooks] hook 退出码 ${code} (${eventLabel(ctx)})${detail}`)
      const error = tail.slice(-400) || undefined
      rec?.({ ...base, outcome: 'exit-nonzero', exitCode: code, durationMs, error })
      done?.({ outcome: 'exit-nonzero', exitCode: code, durationMs, error, stdout, stderr })
    })

    return { ok: true, reason: 'ran' }
  }

  function run(spec: HookSpec, ctx: HookContext, recordOverride?: RunRecord, limiter?: RunLimiter): RunOutcome {
    if (!spec.run) return { ok: false, reason: 'skipped', detail: 'no run command' }
    if (limiter !== undefined) {
      const inFlight = inFlightById.get(limiter.id) ?? 0
      if (inFlight >= limiter.max) {
        const detail = `maxConcurrent 达到上限（${limiter.max}），本次触发被丢弃`
        recordOverride?.({ kind: 'run', event: ctx.event, command: spec.run, sessionId: ctx.sessionId, sessionName: ctx.sessionName, outcome: 'skipped', error: detail })
        return { ok: false, reason: 'skipped', detail }
      }
      inFlightById.set(limiter.id, inFlight + 1)
    }
    return spawnOnce(spec, ctx, 0, recordOverride, () => releaseSlot(limiter))
  }

  function runCaptured(
    spec: HookSpec,
    ctx: HookContext,
    recordOverride?: RunRecord,
    limiter?: RunLimiter,
    signal?: AbortSignal,
  ): Promise<CapturedRunResult> {
    if (!spec.run) {
      return Promise.resolve({ outcome: 'skipped', stdout: '', stderr: '', detail: 'no run command' })
    }
    if (limiter !== undefined) {
      const inFlight = inFlightById.get(limiter.id) ?? 0
      if (inFlight >= limiter.max) {
        const detail = `maxConcurrent 达到上限（${limiter.max}），本次触发被丢弃`
        recordOverride?.({ kind: 'run', event: ctx.event, command: spec.run, sessionId: ctx.sessionId, sessionName: ctx.sessionName, outcome: 'skipped', error: detail })
        return Promise.resolve({ outcome: 'skipped', stdout: '', stderr: '', detail })
      }
      inFlightById.set(limiter.id, inFlight + 1)
    }
    if (signal?.aborted) {
      releaseSlot(limiter)
      recordOverride?.({ kind: 'run', event: ctx.event, command: spec.run, sessionId: ctx.sessionId, sessionName: ctx.sessionName, outcome: 'skipped', error: 'aborted' })
      return Promise.resolve({ outcome: 'skipped', stdout: '', stderr: '', detail: 'aborted' })
    }
    return new Promise<CapturedRunResult>((resolve) => {
      let settled = false
      let removeAbort = (): void => {}
      const finish = (result: CapturedRunResult): void => {
        if (settled) return
        settled = true
        removeAbort()
        releaseSlot(limiter)
        resolve(result)
      }
      if (signal !== undefined) {
        const onAbort = (): void => finish({ outcome: 'skipped', detail: 'aborted', stdout: '', stderr: '' })
        signal.addEventListener('abort', onAbort, { once: true })
        removeAbort = () => signal.removeEventListener('abort', onAbort)
      }
      try {
        const outcome = spawnOnce(spec, ctx, 0, recordOverride, finish, signal)
        if (!outcome.ok) {
          // spawnOnce already reported spawn-failed through finish/record.
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        recordOverride?.({ kind: 'run', event: ctx.event, command: spec.run!, sessionId: ctx.sessionId, sessionName: ctx.sessionName, outcome: 'spawn-failed', error: detail })
        finish({ outcome: 'spawn-failed', stdout: '', stderr: '', error: detail, detail })
      }
    })
  }

  function dispose(): void {
    for (const timer of pendingRetries) clearTimeout(timer)
    pendingRetries.clear()
    for (const child of children) terminate(child)
    children.clear()
    // Killed children never reach their `close` handler, so their limiter
    // slots would stay occupied (and `stats()` would disagree with the empty
    // process set). Teardown is final: drop the counts with the processes.
    inFlightById.clear()
  }

  function stats(): HookRunnerStats {
    return { inFlight: children.size, pendingRetries: pendingRetries.size }
  }

  return { run, runCaptured, stats, dispose }
}
