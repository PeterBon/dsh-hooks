import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import './types.js'
import { Config, type HookSpec, type TurnEndReasonKind, validateHookInject } from './config.js'
import {
  agentCreatedContext,
  agentDisposedContext,
  agentErrorContext,
  agentStatusContext,
  classifySessionEvent,
  clearSessionTracking,
  clearTurnTracking,
  hookFailedContext,
  hookMatches,
  matchFilters,
  sessionStartContext,
  sessionCreatedContext,
  sessionDisposedContext,
  treeSettledContext,
  usageDailyContext,
  type AgentCreatedPayload,
  type AgentDisposedPayload,
  type AgentErrorPayload,
  type AgentStatusPayload,
} from './events.js'
import { eventLabel, type HookContext } from './context.js'
import { DailyUsageAccumulator, usageTotalsFromContext } from './usage.js'
import { createHookRunner, type CapturedRunResult } from './runner.js'
import { fireNotify } from './notify.js'
import { createHistorySink, type HistorySink, type HookRunRecord } from './history.js'
import { createFeishuSetupManager } from './feishu-session.js'
import { registerHookRoutes, type WebServerLike } from './server.js'
import { detectRunningProfile } from './profile-path.js'
import { compileHookProjectMatchers } from './project-scope.js'
import { createProjectHooksLoader } from './project-hooks.js'
import { buildInjectedText, capInjectOutput, createHookContextMessage } from './inject.js'

export const name = 'dsh-hooks'

/** Minimal structural contract of one live agent owned by the `agents` service. */
interface AgentLike {
  id: string
  status: string
  /** The agent's live Session; its durable header carries the parent link. */
  session?: { header?: { parentSession?: unknown } }
}

/** Minimal structural contract of the optional `agents` service. */
interface AgentsLike {
  get(id: string): AgentLike | undefined
  list(): AgentLike[]
}

/** Minimal structural contract of the optional `subagents` service. */
interface SubagentsLike {
  listDescendants(rootSessionId: string): Promise<Array<{ id?: string; kind?: string }>>
}

/** Durable direct-parent link of one live agent, or undefined for a root agent. */
function parentSessionOf(agent: AgentLike): string | undefined {
  const parent = agent.session?.header?.parentSession
  return parent === undefined ? undefined : String(parent)
}

/** Snapshot of one session's subagent tree: live-running plus total descendants. */
export interface SubagentTreeStats {
  /** Descendants whose live agent status is `running`. */
  running: number
  /** Total descendants in the durable tree (running, idle, or settled). */
  total: number
}

/**
 * Inspect one session's descendant subagent tree.
 *
 * Lineage comes from the durable session tree (`subagents.listDescendants`,
 * driven by the session header `parentSession`): a subagent's runtime owner
 * in the agents registry is the subagent manager's host-level scope, not the
 * parent agent, so registry ownership queries cannot find children. dsh
 * 0.2.1-rc.3 removed `AgentRegistry.isOwnedBy()`/`roots()` — runtime tree
 * membership now belongs to subagent Activations — so the fallback reads the
 * durable header link instead.
 * Only agents whose live status is `running` count as running — a settled/idle
 * continuable child does not. Diagnostic rows (dsh 0.2's marker for a child
 * whose record could not be read) are not descendants and are left out of both
 * counts. Returns `{ running: 0, total: 0 }` when the session has no live agent
 * or the services are unavailable.
 *
 * The live-registry scan is strictly a fallback for when listing is
 * unavailable (service absent or listing threw): a successful empty listing
 * stays empty, so ordinary subagent-free turns don't pay an O(registry) scan.
 * That scan matches the direct parent recorded on each live agent's Session
 * header, so a deep tree degrades to its first level in fallback mode.
 */
export async function inspectSubagentTree(
  agents: AgentsLike,
  subagents: SubagentsLike | undefined,
  sessionId: string | undefined,
): Promise<SubagentTreeStats> {
  if (sessionId === undefined || agents.get(sessionId) === undefined) return { running: 0, total: 0 }
  let ids: string[] = []
  let listed = false
  if (subagents !== undefined) {
    try {
      ids = (await subagents.listDescendants(sessionId))
        // dsh 0.2 appends diagnostic rows (a corrupt/unsupported/unavailable
        // child) to the durable listing; only real children are descendants,
        // or `total` would inflate on a damaged tree. Rows without a `kind`
        // are the pre-0.2 shape and count as children.
        .filter((row) => row.kind === undefined || row.kind === 'child')
        .map((row) => row.id)
        .filter((id): id is string => typeof id === 'string' && id !== sessionId)
      listed = true
    } catch {
      // listing unavailable — fall back to the live-registry child scan below
    }
  }
  if (!listed) {
    ids = agents
      .list()
      .filter((candidate) => candidate.id !== sessionId && parentSessionOf(candidate) === sessionId)
      .map((candidate) => candidate.id)
  }
  let running = 0
  for (const id of ids) {
    const agent = agents.get(id)
    if (agent !== undefined && agent.status === 'running') running++
  }
  return { running, total: ids.length }
}

/**
 * Count live agents still running in one session's descendant subagent tree
 * (the `running` half of {@link inspectSubagentTree}).
 */
export async function countRunningSubagents(
  agents: AgentsLike,
  subagents: SubagentsLike | undefined,
  sessionId: string | undefined,
): Promise<number> {
  return (await inspectSubagentTree(agents, subagents, sessionId)).running
}

// Dependency on the session service: `session/event` only exists once a
// SessionStore is composed, and this plugin consumes the durable firehose.
export const inject = ['sessions'] as const

export { Config }
export { hookMatches, matchFilters } from './events.js'
export { createHistorySink } from './history.js'

/**
 * Model-facing announcement, installed only when the system-prompt service
 * exists (web profile). Tells agents the plugin exists and how to cooperate.
 */
export const DSH_HOOKS_GUIDANCE =
  '本机已安装 dsh-hooks 插件（DeepSeek Harness 配置驱动生命周期 hooks）：可在 profile 的 cordis.patch.yml 声明「事件 → 命令/通知」的 hook（turn/start、turn/end、tree/settled、step/end、tool/call、tool/result、user/message、approval/asked、approval/decided、session/title、session/created、session/disposed、agent/created、agent/disposed、agent/error、agent/status、hook/failed、usage/daily、SessionStart 共 19 类事件），支持 when 原因过滤、match 字段正则/数值比较过滤（如 \'>10000\'）、projects 项目路径作用域（绝对路径 glob）、受信任项目级 .dsh/hooks.yml（profile 的 projectHooks 显式授权）、stdin JSON 输入、opt-in 重试、执行选项（enabled 停用 / cwd 工作目录 / maxConcurrent + debounceMs 防高频风暴）、SessionStart 的 inject: true（在 agent 创建时等待命令并把 stdout 合并为待处理上下文注入模型，opt-in，失败/超时不阻断会话）、内置 webhook/desktop/feishu 通知渠道；执行历史记录于 ~/.dsh/dsh-hooks/history.jsonl，`dsh-hooks tail` 可实时跟踪、`dsh-hooks dry-run <event>` 可模拟事件（含 runningSubagents/usage 等数值字段、cwd）验证配置。用户提到「hooks / 钩子 / 生命周期 / 通知配置」时即指本插件，请据此协作。'

/** Built-in English counterpart of {@link DSH_HOOKS_GUIDANCE}. */
export const DSH_HOOKS_GUIDANCE_EN =
  'The dsh-hooks plugin is installed on this machine (DeepSeek Harness config-driven lifecycle hooks): hooks are declared in the profile\'s cordis.patch.yml as event -> command/notification (19 events: turn/start, turn/end, tree/settled, step/end, tool/call, tool/result, user/message, approval/asked, approval/decided, session/title, session/created, session/disposed, agent/created, agent/disposed, agent/error, agent/status, hook/failed, usage/daily, SessionStart), supporting `when` reason filters, `match` field regex/numeric comparison filters (e.g. \'>10000\'), `projects` path-scope globs, trusted project-level .dsh/hooks.yml files (explicitly allowlisted via the profile\'s projectHooks), stdin JSON input, opt-in retries, execution options (enabled to disable / cwd working directory / maxConcurrent + debounceMs against high-frequency storms), SessionStart hooks with `inject: true` (await the command at agent creation and deliver combined stdout as pending model context; opt-in, failures/timeouts never block the session), and built-in webhook/desktop/feishu notification channels. Execution history is recorded in ~/.dsh/dsh-hooks/history.jsonl; `dsh-hooks tail` follows it live and `dsh-hooks dry-run <event>` simulates events (including numeric fields such as runningSubagents and usage, and cwd) to validate configuration. When the user mentions "hooks", lifecycle hooks, or notification configuration, they mean this plugin — cooperate accordingly.'

/** Built-in guidance texts selectable through `config.guidance`. */
export const DSH_HOOKS_GUIDANCE_TEXTS = { zh: DSH_HOOKS_GUIDANCE, en: DSH_HOOKS_GUIDANCE_EN } as const

/**
 * Resolve the configured `guidance` option to the text installed as the
 * model-facing system-prompt section, or `undefined` when the section should
 * not be registered at all.
 *
 * - `undefined` / `true` / `'zh'` → built-in Chinese (backwards-compatible default)
 * - `false` / blank string → disabled
 * - `'en'` → built-in English (`zh`/`en` are matched case-insensitively after trimming)
 * - any other non-empty string → custom guidance, used verbatim
 */
export function resolveGuidance(guidance: Config['guidance']): string | undefined {
  if (guidance === undefined || guidance === true) return DSH_HOOKS_GUIDANCE
  if (guidance === false) return undefined
  if (guidance.trim() === '') return undefined
  const builtin = guidance.trim().toLowerCase()
  if (builtin === 'zh') return DSH_HOOKS_GUIDANCE_TEXTS.zh
  if (builtin === 'en') return DSH_HOOKS_GUIDANCE_TEXTS.en
  return guidance
}

export function apply(ctx: Context, config: Config = {}) {
  const hooks: readonly HookSpec[] = config.hooks ?? []
  // Validate opt-in SessionStart injection rules up front (only SessionStart +
  // run, no notify/debounce); malformed declarations fail loudly.
  hooks.forEach((hook, index) => {
    const error = validateHookInject(hook, `hook #${index + 1}`)
    if (error !== null) throw new Error(error)
  })
  // Validate hook-level `projects` globs up front; malformed patterns must fail
  // loudly instead of silently disabling a hook.
  const profileProjectMatchers = compileHookProjectMatchers(hooks)
  const trustedProjectRoots = config.projectHooks ?? []
  const projectHooksLoader = createProjectHooksLoader({
    trustedRoots: trustedProjectRoots,
    warn: (line) => ctx.logger?.warn?.(line),
  })
  const history: HistorySink = createHistorySink(config.history ?? undefined)
  const runner = createHookRunner((line) => ctx.logger?.info(line), (record) => history.record(record))
  /**
   * Teardown signal for the notify channels: a webhook retry loop (with its
   * backoff sleeps and in-flight request) must stop when the plugin unloads
   * instead of POSTing for minutes after the profile is gone.
   */
  const notifyAbort = new AbortController()
  /** Teardown signal for awaited SessionStart injections (abort resolves fail-open). */
  const sessionStartAbort = new AbortController()

  // Web-profile extras: /dsh-hooks routes (incl. the Feishu connect flow)
  // and the agent announcement. Both services are optional — CLI/headless
  // profiles provide neither, and the plugin keeps working there untouched.
  const webServer = ctx.get('webServer', false) as WebServerLike | undefined
  if (webServer !== undefined) {
    const feishu = createFeishuSetupManager()
    ctx.effect(
      () => {
        const unregister = registerHookRoutes(webServer, {
          hooks,
          history,
          runner,
          // Desktop host does not export DSH_PROFILE; detect it from its argv
          // so the panel defaults to the profile whose hooks are actually live.
          profile: detectRunningProfile(),
          feishu: { manager: feishu },
        })
        return () => {
          unregister()
          // Abort an in-flight QR scan so it never outlives the plugin.
          feishu.dispose()
        }
      },
      'dsh-hooks: /dsh-hooks routes',
    )
  }
  const systemPrompt = ctx.get('systemPrompt', false) as
    | { section(spec: { name: string; order?: number; text: string }): () => void }
    | undefined
  const guidanceText = resolveGuidance(config.guidance)
  if (systemPrompt !== undefined && guidanceText !== undefined) {
    ctx.effect(
      () => systemPrompt.section({ name: 'plugin:dsh-hooks', order: 200, text: guidanceText }),
      'dsh-hooks: prompt section',
    )
  }

  // Consecutive failure tracking for the synthetic hook/failed alert: a hook
  // that keeps failing is dead automation, and fire-and-forget dispatch would
  // otherwise let it rot silently. Counters are keyed by a stable runtime hook
  // id (profile #N vs project file + local index), reset on success, and the
  // alert fires once per streak (dedup until a success).
  const failureThreshold = Math.max(1, config.failedAlertThreshold ?? 3)
  const failures = new Map<string, number>()
  const alerted = new Set<string>()

  /** One hook resolved for the current event: profile hook or project-file hook. */
  interface RuntimeHook {
    hook: HookSpec
    /** Stable identity across events (distinguishes projects sharing an index). */
    id: string
    /** 1-based index in the merged runtime list, used for history attribution. */
    index: number
    /** Whether the hook's own optional `projects` field accepts this cwd. */
    projectsMatch: (cwd: string | undefined) => boolean
  }

  /** One-line identity of a hook for failure alerts. */
  function hookFailureSummary(hook: HookSpec): string {
    const when = hook.when ? `/${hook.when}` : ''
    const action = hook.run ? hook.run : hook.notify ? `notify:${hook.notify.channel}` : '(既无 run 也无 notify)'
    return `${hook.on}${when}: ${action}`.slice(0, 200)
  }

  /** Resolve every currently matching runtime hook, without side effects. */
  const matchingHooks = (ctxValue: HookContext, reasonKind?: TurnEndReasonKind): RuntimeHook[] => {
    const project = projectHooksLoader.load(ctxValue.cwd)
    // Profile hooks first, then the project's hooks in document order.
    const runtimeHooks: RuntimeHook[] = [
      ...hooks.map((hook, index) => ({
        hook,
        id: `profile:${index}`,
        index: index + 1,
        projectsMatch: profileProjectMatchers[index] ?? (() => true),
      })),
      ...project.hooks.map((hook, index) => ({
        hook,
        id: `project:${project.source ?? ''}:${index}`,
        index: hooks.length + index + 1,
        projectsMatch: project.matchers[index] ?? (() => true),
      })),
    ]
    return runtimeHooks.filter((entry) => {
      const { hook } = entry
      // enabled: false keeps the declaration but silences dispatch entirely —
      // skipped hooks are never failure-streak candidates.
      if (hook.enabled === false) return false
      if (!entry.projectsMatch(ctxValue.cwd)) return false
      if (!hookMatches(hook, ctxValue.event, reasonKind)) return false
      if (!matchFilters(hook.match, ctxValue)) return false
      return true
    })
  }

  /** Dispatch matched hooks in order, honoring per-hook trailing debounce. */
  const dispatchMatchedHooks = (entries: readonly RuntimeHook[], ctxValue: HookContext): void => {
    for (const entry of entries) {
      const { hook } = entry
      const debounceMs = hook.debounceMs ?? 0
      if (debounceMs > 0) {
        // Trailing-edge merge, scoped to one hook AND one session: triggers
        // inside the window collapse into one execution carrying the latest
        // context. Keying by hook index alone merged *different* sessions into
        // a single execution (the later session's context silently replaced the
        // earlier one), which matters for the per-session step/tool events.
        // Dropped triggers stay silent so high-frequency events cannot flood
        // the log/history.
        const debounceKey = `${entry.id}\u0000${ctxValue.sessionId ?? ''}`
        const pending = debounceTimers.get(debounceKey)
        if (pending !== undefined) {
          pending.ctx = ctxValue
          continue
        }
        const timer = setTimeout(() => {
          const armed = debounceTimers.get(debounceKey)
          debounceTimers.delete(debounceKey)
          if (armed !== undefined) dispatchHook(entry, armed.ctx)
        }, debounceMs)
        timer.unref?.()
        debounceTimers.set(debounceKey, { timer, ctx: ctxValue })
        continue
      }
      dispatchHook(entry, ctxValue)
    }
  }

  const runMatching = (ctxValue: HookContext, reasonKind?: TurnEndReasonKind): void => {
    dispatchMatchedHooks(matchingHooks(ctxValue, reasonKind), ctxValue)
  }

  /** Build the history + consecutive-failure tracker for one hook invocation. */
  const trackerFor = (entry: RuntimeHook, ctxValue: HookContext): ((record: Omit<HookRunRecord, 'ts'>) => void) => {
    const { hook, id, index } = entry
    return (record: Omit<HookRunRecord, 'ts'>): void => {
      // Attribute the record to its hook so the timeline can show `[3]` and a
      // broken hook stays findable even when several share an event.
      history.record({ ...record, hookIndex: index })
      const failed =
        record.outcome === 'spawn-failed' ||
        record.outcome === 'exit-nonzero' ||
        record.outcome === 'timeout' ||
        record.outcome === 'send-failed'
      if (failed) {
        const count = (failures.get(id) ?? 0) + 1
        failures.set(id, count)
        if (count >= failureThreshold && !alerted.has(id)) {
          alerted.add(id)
          runMatching(hookFailedContext(ctxValue, hookFailureSummary(hook), count))
        }
        return
      }
      if (record.outcome === 'exit-0' || record.outcome === 'sent') {
        failures.delete(id)
        alerted.delete(id)
      }
    }
  }

  /**
   * Dispatch one matched, enabled hook (run or notify). Outcome records are
   * attributed to the hook index so the failure streak sees the full
   * run/notify lifecycle (retries included).
   */
  const dispatchHook = (entry: RuntimeHook, ctxValue: HookContext): void => {
    const { hook, id } = entry
    const track = trackerFor(entry, ctxValue)
    if (hook.notify) {
      // Retries ride the same per-hook options as `run` (webhook channel only;
      // the desktop channel is a local spawn and never retries). `timeoutMs`
      // bounds one webhook attempt, and the signal stops the retry loop when
      // the plugin unloads instead of letting it outlive the profile.
      void fireNotify(hook.notify, ctxValue, track, {
        retries: hook.retries,
        retryDelayMs: hook.retryDelayMs,
        timeoutMs: hook.timeoutMs,
        signal: notifyAbort.signal,
      })
      return
    }
    if (hook.run) {
      const limiter =
        hook.maxConcurrent !== undefined && hook.maxConcurrent > 0
          ? { id: `hook:${id}`, max: hook.maxConcurrent }
          : undefined
      runner.run(hook, ctxValue, track, limiter)
      return
    }
    console.warn(`[dsh-hooks] hook 既没有 run 也没有 notify，已跳过：${eventLabel(ctxValue)}`)
  }

  /**
   * Await matched `SessionStart` inject hooks and deliver their combined stdout
   * as one pending model-facing context message. Runs inside the serial
   * `agent/created` listener before DSH releases queued input, so the message
   * is claimed by the first admitted step (before the user prompt). Every
   * failure is contained: session creation must never fail because of a hook.
   */
  const deliverSessionStartInjection = async (
    payload: AgentCreatedPayload,
    ctxValue: HookContext,
    entries: readonly RuntimeHook[],
  ): Promise<undefined> => {
    try {
      if (typeof payload.agent.inject !== 'function') {
        ctx.logger?.warn?.('[dsh-hooks] agent.inject() 不可用，跳过 SessionStart 上下文注入')
        return undefined
      }
      const signal =
        payload.signal !== undefined
          ? AbortSignal.any([payload.signal, sessionStartAbort.signal])
          : sessionStartAbort.signal
      const blocks: Array<{ index: number; text: string }> = []
      for (const entry of entries) {
        if (signal.aborted) return undefined
        const { hook, id, index } = entry
        const limiter =
          hook.maxConcurrent !== undefined && hook.maxConcurrent > 0
            ? { id: `hook:${id}`, max: hook.maxConcurrent }
            : undefined
        const track = trackerFor(entry, ctxValue)
        let result: CapturedRunResult
        try {
          result = await runner.runCaptured(hook, ctxValue, track, limiter, signal)
        } catch (error) {
          ctx.logger?.warn?.('[dsh-hooks] SessionStart inject hook 执行失败（已忽略）：%s', String(error))
          continue
        }
        if (signal.aborted) return undefined
        if (result.outcome !== 'exit-0') continue
        const capped = capInjectOutput(result.stdout)
        if (capped.text === '') continue
        blocks.push({ index, text: capped.text })
      }
      if (signal.aborted || blocks.length === 0) return undefined
      const text = buildInjectedText(blocks)
      const message = createHookContextMessage(text, blocks.length)
      try {
        // Call as a method: DSH's inject() reads the agent instance.
        payload.agent.inject(message)
        ctx.logger?.info?.('[dsh-hooks] SessionStart 注入模型上下文：%d 个 hook，%d 字符', blocks.length, text.length)
      } catch (error) {
        ctx.logger?.warn?.('[dsh-hooks] agent.inject() 调用失败（已忽略）：%s', String(error))
      }
    } catch (error) {
      ctx.logger?.warn?.('[dsh-hooks] SessionStart inject 派发失败（已忽略）：%s', String(error))
    }
    return undefined
  }

  // Per-hook-and-session debounce state (trailing timers); keyed by the stable
  // runtime hook id + session id; cleared on dispose.
  const debounceTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; ctx: HookContext }>()

  // Synthetic usage/daily: an in-memory per-day token bucket. Bookkeeping is
  // wired only when a usage/daily hook exists (profile or trusted project
  // file) — with none declared, no
  // accumulation and no day check happen at all. The day rollover is detected
  // from ordinary event traffic (no timers): the first classified event of a
  // new day reports the day that just ended. Token totals include every
  // session, subagent turns included — they are billed to the same account.
  const hasEnabledHook = (event: string, cwd: string | undefined): boolean =>
    hooks.some((hook) => hook.on === event && hook.enabled !== false) ||
    projectHooksLoader.load(cwd).hooks.some((hook) => hook.on === event && hook.enabled !== false)
  const usageDays = new DailyUsageAccumulator()

  /**
   * Feed one classified event to the daily bucket and dispatch the finished
   * day's report when the calendar day rolled over. `origin` supplies the
   * session identity of the triggering event.
   */
  const trackUsageDay = (origin: HookContext, sessionId: string): void => {
    const totals = origin.event === 'turn/end' ? usageTotalsFromContext(origin) : undefined
    const finished = usageDays.observe(totals === undefined ? undefined : { totals, sessionId })
    if (finished !== undefined) runMatching(usageDailyContext(origin, finished.totals))
  }

  // turn/start content: the session log records `turn/start` BEFORE the
  // turn's `user/message`, so the initiating prompt text cannot be read at
  // turn-start time. When turn/start hooks exist, dispatch is deferred until
  // the turn's first direct user message is classified (its text attached as
  // `content`), or the turn ends without one (continuation/goal rounds) —
  // then it fires without content.
  const pendingTurnStarts = new Map<string, { ctx: HookContext }>()

  /** Dispatch a deferred turn/start, optionally attaching the initiating text. */
  const flushTurnStart = (sessionId: string, content?: string): void => {
    const pending = pendingTurnStarts.get(sessionId)
    if (pending === undefined) return
    pendingTurnStarts.delete(sessionId)
    const ctxValue = content === undefined ? pending.ctx : { ...pending.ctx, content: content.slice(0, 2000) }
    runMatching(ctxValue)
  }

  // turn/end: fill the live running-subagent count before dispatching hooks,
  // so a hook can tell "work handed off to still-running subagents" apart from
  // "the turn finished for real". The services are read lazily at event time —
  // at plugin apply time the agents/subagents rows may not be composed yet.
  let warnedAgentsUnavailable = false

  /** Sessions whose turn ended with running subagents, awaiting tree settle. */
  interface WatchedTree {
    session: Session
    startedAt: number
  }
  const watchedTrees = new Map<string, WatchedTree>()
  /**
   * Bumped every time a session's watch is armed or dropped. A refresh claims a
   * generation before awaiting `listDescendants` and only reports a settle when
   * that generation is still current — otherwise a hand-off that arrived while
   * the check was in flight would be settled on a stale verdict, reporting a
   * tree as settled while its newly dispatched subagents are still running.
   */
  const watchGeneration = new Map<string, number>()

  const bumpWatchGeneration = (sessionId: string): number => {
    const next = (watchGeneration.get(sessionId) ?? 0) + 1
    watchGeneration.set(sessionId, next)
    return next
  }

  /** Arm (or re-arm) the settle watch for a session. */
  const armWatchedTree = (sessionId: string, watch: WatchedTree): void => {
    bumpWatchGeneration(sessionId)
    watchedTrees.set(sessionId, watch)
  }

  /** Drop a session's watch (dispose, or a turn that no longer hands off). */
  const dropWatchedTree = (sessionId: string): void => {
    bumpWatchGeneration(sessionId)
    watchedTrees.delete(sessionId)
  }

  /**
   * Re-check every watched tree on subagent-activity signals (any turn/end or
   * agent/status). Each entry is claimed (deleted) before its await and carries
   * the claim's generation, so a verdict that a newer hand-off (or a dispose)
   * has already superseded is dropped instead of emitted; entries whose tree is
   * still running are re-armed. Best-effort: a failed re-check or a vanished
   * service drops the watch silently instead of leaking it.
   */
  const refreshWatchedTrees = async (): Promise<void> => {
    if (watchedTrees.size === 0) return
    const agents = ctx.get('agents', false) as AgentsLike | undefined
    if (agents === undefined) {
      watchedTrees.clear()
      watchGeneration.clear()
      return
    }
    const subagents = ctx.get('subagents', false) as SubagentsLike | undefined
    for (const [sessionId, entry] of [...watchedTrees]) {
      const claimed = bumpWatchGeneration(sessionId)
      watchedTrees.delete(sessionId)
      try {
        const { running, total } = await inspectSubagentTree(agents, subagents, sessionId)
        // A newer hand-off (or a dispose) owns this session now: that refresh
        // will decide, so a stale "settled" must not be emitted here.
        if (watchGeneration.get(sessionId) !== claimed) continue
        if (running === 0) {
          watchGeneration.delete(sessionId)
          runMatching(treeSettledContext(entry.session, total, Date.now() - entry.startedAt))
        } else {
          watchedTrees.set(sessionId, entry)
        }
      } catch {
        // Re-check failed: the claim above already dropped the entry.
      }
    }
  }

  const matchAfterSubagentCount = async (session: Session, ctxValue: HookContext, reasonKind?: TurnEndReasonKind): Promise<void> => {
    const agents = ctx.get('agents', false) as AgentsLike | undefined
    if (agents === undefined) {
      // Warn once, not on every turn/end: profiles without the agents service
      // would otherwise spam the log on each turn boundary.
      if (!warnedAgentsUnavailable) {
        warnedAgentsUnavailable = true
        ctx.logger?.warn?.('[dsh-hooks] agents service unavailable at turn/end — runningSubagents stays 0')
      }
    } else {
      const subagents = ctx.get('subagents', false) as SubagentsLike | undefined
      const sessionId = String(session.id)
      try {
        const { running } = await inspectSubagentTree(agents, subagents, ctxValue.sessionId)
        ctxValue.runningSubagents = running
        if (running > 0) {
          // Work was handed off: watch this tree until it settles. A re-handoff
          // on a later turn restarts the settle clock from that turn/end (and
          // supersedes any refresh already in flight).
          armWatchedTree(sessionId, { session, startedAt: Date.now() })
        } else {
          dropWatchedTree(sessionId)
        }
      } catch (error) {
        ctx.logger?.warn?.('[dsh-hooks] failed to count running subagents: %s', String(error))
      }
    }
    runMatching(ctxValue, reasonKind)
    void refreshWatchedTrees().catch((error: unknown) => {
      ctx.logger?.warn?.('[dsh-hooks] tree settle refresh failed: %s', String(error))
    })
  }

  // Durable session firehose: turn boundaries, steps, tool calls, messages,
  // titles, and approval requests.
  ctx.on('session/event', (session: Session, event: unknown) => {
    const classified = classifySessionEvent(session, event as never)
    if (classified === undefined) return
    const reasonKind = extractReasonKind(event)
    const sessionId = String(session.id)
    // Day-rollover check runs before any dispatch, so a turn ending just after
    // midnight is reported against the previous day and then bucketed into the
    // new one.
    if (hasEnabledHook('usage/daily', classified.cwd)) trackUsageDay(classified, sessionId)
    if (classified.event === 'turn/start') {
      if (!hasEnabledHook('turn/start', classified.cwd)) {
        runMatching(classified, reasonKind)
        return
      }
      // A new turn claims the session: flush a previous unclaimed turn/start
      // (empty/rejected turn) without content, then arm the new one.
      flushTurnStart(sessionId)
      pendingTurnStarts.set(sessionId, { ctx: classified })
      return
    }
    if (classified.event === 'user/message') {
      // The turn's first direct user message completes the deferred turn/start
      // with the initiating text attached; synthetic messages (agent/plugin
      // sources) do not complete it.
      const pending = pendingTurnStarts.get(sessionId)
      if (pending !== undefined && classified.source === 'user') {
        pendingTurnStarts.delete(sessionId)
        const text = classified.content
        runMatching(text === undefined ? pending.ctx : { ...pending.ctx, content: text.slice(0, 2000) })
      }
      runMatching(classified, reasonKind)
      return
    }
    if (classified.event !== 'turn/end') {
      runMatching(classified, reasonKind)
      return
    }
    // The turn produced no direct user message (continuation round): dispatch
    // the deferred turn/start without content, then the turn/end flow.
    flushTurnStart(sessionId)
    // Dispatch is deferred past the async count; guard the fire-and-forget
    // promise so a synchronous throw inside dispatch surfaces as a log line
    // instead of an unhandled rejection.
    void matchAfterSubagentCount(session, classified, reasonKind).catch((error: unknown) => {
      ctx.logger?.warn?.('[dsh-hooks] turn/end dispatch failed: %s', String(error))
    })
  })

  // Session lifecycle (published by the session store, not the firehose).
  ctx.on('session/created', (session: Session) => {
    runMatching(sessionCreatedContext(session))
  })
  ctx.on('session/disposed', (session: Session) => {
    dropWatchedTree(String(session.id))
    // A disposed session never completes its deferred turn/start — drop it.
    pendingTurnStarts.delete(String(session.id))
    // Its unpaired turn/tool/approval bookkeeping is dead too: without this the
    // module-level pairing maps grow for the life of the host process.
    clearSessionTracking(session)
    runMatching(sessionDisposedContext(session))
    // A child session leaving the store is also settle-relevant activity.
    void refreshWatchedTrees().catch((error: unknown) => {
      ctx.logger?.warn?.('[dsh-hooks] tree settle refresh failed: %s', String(error))
    })
  })

  // Agent lifecycle events.
  ctx.on('agent/created', (payload: AgentCreatedPayload) => {
    runMatching(agentCreatedContext(payload.agent))
    const sessionStart = sessionStartContext(payload.agent, payload.source)
    const matched = matchingHooks(sessionStart)
    const injectEntries = matched.filter((entry) => entry.hook.inject === true)
    const fireAndForget = matched.filter((entry) => entry.hook.inject !== true)
    if (fireAndForget.length > 0) dispatchMatchedHooks(fireAndForget, sessionStart)
    if (injectEntries.length === 0) return undefined
    return deliverSessionStartInjection(payload, sessionStart, injectEntries)
  })
  ctx.on('agent/disposed', (payload: AgentDisposedPayload) => {
    runMatching(agentDisposedContext(payload.agent))
    // A disposed (interrupted/killed) child agent can never settle on its
    // own — re-check watched trees so its parent's settle still fires.
    void refreshWatchedTrees().catch((error: unknown) => {
      ctx.logger?.warn?.('[dsh-hooks] tree settle refresh failed: %s', String(error))
    })
  })
  ctx.on('agent/error', (payload: AgentErrorPayload) => {
    runMatching(agentErrorContext(payload.agent, payload.turn, payload.error))
  })
  ctx.on('agent/status', (payload: AgentStatusPayload) => {
    runMatching(agentStatusContext(payload.agent, payload.status))
    // A child agent going idle is the settle signal for watched trees.
    void refreshWatchedTrees().catch((error: unknown) => {
      ctx.logger?.warn?.('[dsh-hooks] tree settle refresh failed: %s', String(error))
    })
  })

  ctx.effect(() => () => {
    // Resolve any awaited SessionStart injections fail-open before the runner
    // kills its children, so a plugin unload can never hang session creation.
    sessionStartAbort.abort()
    runner.dispose()
    for (const entry of debounceTimers.values()) clearTimeout(entry.timer)
    debounceTimers.clear()
    pendingTurnStarts.clear()
    watchedTrees.clear()
    usageDays.reset()
    // Stop in-flight webhook retries (and their backoff sleeps).
    notifyAbort.abort()
  })
}

/** Extract the `turn/end` reason kind from a session event, when present. */
function extractReasonKind(event: unknown): TurnEndReasonKind | undefined {
  if (typeof event !== 'object' || event === null) return undefined
  const e = event as { type?: unknown; data?: { reason?: { kind?: unknown } } }
  if (e.type !== 'turn/end') return undefined
  return typeof e.data?.reason?.kind === 'string' ? (e.data.reason.kind as TurnEndReasonKind) : undefined
}

// Referenced only for tree-shaking clarity of the module contract; exported
// for tests that need deterministic bookkeeping.
export const _internals = { clearTurnTracking, countRunningSubagents, inspectSubagentTree }
