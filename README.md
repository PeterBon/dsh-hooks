# dsh-hooks

Config-driven lifecycle hooks plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh).

Declare `event -> command` hooks directly in your profile's `cordis.patch.yml` — like Codex CLI / OpenCode hooks, but for dsh. No plugin code required.

[中文文档](README.zh.md) | [Design](#design) | [Feishu example](examples/notify-feishu.mjs) | [Web GUI](#web-gui)

## Install

One package ships everything (hook engine + Web GUI settings page):

```sh
dsh plugin --profile web add dsh-hooks           # from npm
# or straight from git:
dsh plugin --profile web add github:PeterBon/dsh-hooks
```

Restart `dsh web`. The settings panel gains a "Hooks" section (see [Web GUI](#web-gui)).

Compatible with dsh `0.2.2-rc.3` and later on the 0.2.x, 0.3.x and 0.4.x lines (see `engines.dsh`
in `package.json`); `0.4.0-rc.1` is verified: the plugin loads and its `/dsh-hooks/*` host routes
respond. Source is unchanged since `0.3.0-rc.2` (Desktop), where the system-prompt guidance and
the `settings.section` settings page were also verified.

## Configure

Add a config block to your profile's `cordis.patch.yml`:

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    guidance: 'zh'                 # optional: system-prompt guidance (zh default / en / false off / custom text)
    hooks:
      - on: 'turn/end'
        when: 'completed'            # optional: only completed turns
        run: 'node examples/notify-feishu.mjs'
        timeoutMs: 10000             # optional, default 10000
      - on: 'approval/asked'
        run: 'powershell -Command "Write-Output approval-requested >> hooks.log"'
      - on: 'tool/call'
        match:                       # optional: field → regex, all must match
          tool: '^(rm|git|ssh)'
        run: 'node examples/notify-webhook.mjs --slack'
      - on: 'turn/end'
        when: 'completed'
        run: 'node examples/notify-feishu.mjs'
        retries: 2                   # optional: retry non-zero exits (default 0)
        retryDelayMs: 1000           # optional: base retry delay, doubles (default 500)
      - on: 'turn/end'
        input: 'stdin'               # optional: write the full context JSON to stdin
        run: 'node my-hook.mjs'
      - on: 'approval/asked'
        notify:                      # built-in notification: instead of run, no script needed
          channel: 'desktop'         # platform balloon/toast
      - on: 'turn/end'
        when: 'completed'
        notify:
          channel: 'webhook'         # POST JSON to any HTTP endpoint
          url: 'https://hooks.slack.com/services/…'
          slack: true                # optional: { text } one-line summary (Slack style)
      - on: 'step/end'
        run: 'node examples/log-step.mjs'
        debounceMs: 500              # optional: debounce high-frequency events
        maxConcurrent: 2             # optional: cap concurrent processes
      - on: 'tool/result'
        match:
          toolDurationMs: '>10000'   # numeric comparison ({ gt: 10000 } object form too)
        run: 'node examples/notify-slow-tool.mjs'
      - on: 'turn/end'
        enabled: false               # optional: disable without deleting
        cwd: 'session'               # optional: run in the session working directory
        run: 'node examples/log-turn.mjs'
      - on: 'SessionStart'
        match:
          source: '^(startup|resume)$'
          subagent: '^false$'
        inject: true                 # SessionStart + run only: deliver stdout as model context
        timeoutMs: 5000              # optional: keep it short
        run: 'node examples/session-context.mjs'
```

### System-prompt guidance (`guidance`)

In profiles that provide the shared `systemPrompt` service (e.g. web / desktop), dsh-hooks injects a model-facing guidance section into every session's system prompt, telling the model the plugin is installed, which events can be hooked, and how to validate configuration with `dsh-hooks dry-run` / `tail`. The top-level `guidance` option controls that text:

| Value | Behavior |
| --- | --- |
| omitted / `true` / `'zh'` | built-in Chinese guidance (previous behavior, default) |
| `'en'` | built-in English guidance (`zh` / `en` are case-insensitive and trimmed) |
| `false`, an empty string, or whitespace only | disabled: no system-prompt section is registered |
| any other non-empty string | used verbatim as custom guidance (your own wording or a shorter prompt) |

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    guidance: 'en'        # or false to disable, or any custom text
    hooks: []
```

Every hook field:

| Field | Meaning | Default |
| --- | --- | --- |
| `on` | triggering event (see the event table) | required |
| `when` | filter `turn/end` by end reason | all reasons |
| `projects` | project scope: absolute path glob list (`~/...` allowed); the hook runs only when the session `cwd` matches one of them. A plain directory path covers all descendants, and a glob ending in `/**` also covers the directory itself. Omit for every project; an empty array or a malformed pattern fails loudly at load | no restriction |
| `match` | field → regex or numeric comparison, all must match; fields are context keys (`tool` / `sessionName` / `sessionId` / `error` / `source` / `cwd` / `content` / `reason` / `turn` / `durationMs` / `toolDurationMs`, …), a field absent from the context never matches. Regexes test the string form; comparisons (`{ gt: 10000 }` or `'>10000'`, ops `gt` / `gte` / `lt` / `lte` / `eq`, combinable) apply only to numeric fields and never match non-numeric ones | no filter |
| `run` | command spawned through the platform shell (exactly one of `run` / `notify`) | one of the two required |
| `notify` | built-in notification (exactly one of `run` / `notify`): `channel: webhook` (HTTP JSON; omit `url` to use `DSH_HOOKS_WEBHOOK_URL`, `slack: true` for a one-line summary), `channel: desktop` (platform balloon/toast), or `channel: feishu` (post the card straight from the plugin using the scan-flow credentials — **no external script**; see the Feishu section) | one of the two required |
| `inject` | explicit opt-in valid only on `SessionStart` + `run`: `true` awaits the command inside the serial `agent/created` listener and delivers its stdout merged into one pending model-context message; not allowed with `notify` or `debounceMs > 0`. See "SessionStart and context injection" | `false` |
| `input` | `env` passes only the `DSH_HOOK_*` variables; `stdin` additionally writes the full context JSON to the command's stdin | `env` |
| `timeoutMs` | per-run timeout (ms); the process tree is terminated on expiry. On the notify webhook channel it bounds **one request** (default 10000); the desktop channel is a local balloon whose script intentionally lives ~9 s, so it does not apply there | 10000 |
| `retries` | retry count for non-zero exit codes (spawn failures and timeouts never retry) | 0 |
| `retryDelayMs` | base delay between retries (ms), doubles per attempt, **capped at 30 s** | 500 |
| `enabled` | `false` disables the hook without deleting it: the declaration stays, dispatch skips it silently (never counts as a failure) | `true` |
| `cwd` | working directory for the spawned command: `session` runs in the session's cwd, an absolute path runs there (`run` only) | plugin process directory |
| `maxConcurrent` | max concurrently running processes for this hook; triggers beyond the cap are dropped (recorded as `skipped`) | unlimited |
| `debounceMs` | debounce window (ms): triggers of high-frequency events (`step/end`, `tool/*`, …) inside the window collapse into one trailing execution carrying the latest context | 0 (off) |

## Events (v1)

| Event | When it fires | Useful context |
| --- | --- | --- |
| `turn/start` | A turn begins (with `turn/start` hooks, dispatch waits for the turn's first direct user message and attaches its text as `DSH_HOOK_CONTENT`; turns without one dispatch content-less at `turn/end`, see below) | session id, turn, initiating message text |
| `turn/end` | A turn ends (`completed` / `error` / `aborted` / `blocked` / `max-tokens` / `interrupted` / `forked`) | reason, turn, duration, content, turn token usage, running subagents |
| `tree/settled` | A watched session's whole subagent tree settles (no live child still running) after a turn ended with work handed off | total subagents, handoff→settle duration |
| `step/end` | One step of a turn ends (one model call plus its tool executions) | turn, step |
| `tool/call` | The model requests one tool invocation | tool name, call id, raw arguments JSON |
| `tool/result` | A tool call completes | tool name (resolved), result text, failure identity, wall-clock duration (absent when the pairing call was never seen) |
| `user/message` | A user-role message appears on the surface | source kind (`user` / `plugin` / …), message text |
| `approval/asked` | A tool call requests user approval | tool name, call id, approval id, reason |
| `approval/decided` | A pending approval gets its outcome (paired with `approval/asked` by id) | outcome, tool name (resolved), call id, approval id |
| `session/title` | The session title updates (explicit rename / LLM title / fallback) | new title, source kind |
| `session/created` | A session is published | session id, cwd |
| `session/disposed` | A session leaves the registry | session id, cwd |
| `agent/created` | An agent is published | session id |
| `SessionStart` | Agent creation / resume (driven by the same host `agent/created` event; DSH 0.4.0-rc.1 actually emits `startup` / `resume`, while `clear` / `compact` are reserved and have no emitter yet) | `source`, session title, cwd, session lineage (`subagent` / `parentSessionId` / `delegationDepth` / `sessionCreatedAt` / `agentPreset`); with `inject: true`, stdout is delivered as model context |
| `agent/disposed` | An agent leaves the registry | session id |
| `agent/error` | The agent loop reports an error | error text |
| `agent/status` | Agent status transition | status |
| `hook/failed` | A hook fails consecutively past `failedAlertThreshold` (default 3; synthetic, emitted from the outcome stream) | failing hook summary, consecutive failure count |
| `usage/daily` | The first event after the local calendar day rolls over (synthetic, no timers): reports the token usage of the day that just ended | covered day, turns that day, contributing sessions, day's token totals |

There are 19 event kinds in total. One host `agent/created` event drives the original `agent/created` hooks first and then the `SessionStart` hooks; existing `agent/created` configs are unchanged.

The `when` filter for `turn/end` matches the `reason.kind` value (`completed`, `error`, `aborted`, `blocked`, `max-tokens`, `interrupted`, `forked`). `forked` is produced only by fork-seed construction — the agent loop never emits it — so `when: forked` matches only while a fork seed is replayed. Hooks for other events run unconditionally.

## Command execution

- Each matching hook spawns `run` through the platform shell, **fire-and-forget**: failures only `console.warn`, never retried by default, never block the agent loop. Command stdout/stderr is captured (64 KiB per stream); on a non-zero exit the stderr tail is appended to the warning log. The one explicit exception is `SessionStart` + `inject: true`, which is awaited while the agent is created (still per-hook opt-in and fail-open — failures never block creation; see "SessionStart and context injection").
- **Retries** (`retries` / `retryDelayMs`) apply to both execution channels with the same shape: up to `retries` extra attempts after the first one, with the delay doubling per attempt (`retryDelayMs`, default 500 ms, **capped at 30 s** so one trigger cannot sit in backoff for minutes). **Unloading the plugin (restart / profile reload) aborts an in-flight retry immediately** — backoff sleeps and the pending request included — and records it as `skipped` rather than a failure:
  - `run`: retries **non-zero exit codes** only (spawn failures and timeouts are never retried).
  - `notify` webhook channel: retries **transport failures** (connection reset, timeout) and HTTP **408 / 429 / 5xx**; other 4xx mean the request itself is wrong and are not retried. The default `retries: 0` now means exactly one attempt — before 0.13 the webhook channel hard-coded a single transport retry, which is now folded into `retries`: existing configs that relied on it should set `retries: 1`.
  - `notify` desktop channel is a local popup and never retries.
- Context is passed via **environment variables** (no shell injection through data):

| Variable | Meaning |
| --- | --- |
| `DSH_HOOK_EVENT` | event type, e.g. `turn/end` |
| `DSH_HOOK_SESSION_ID` | session id |
| `DSH_HOOK_SESSION_NAME` | readable session title (latest `session/title` log event, or first human prompt) |
| `DSH_HOOK_CWD` | session working directory |
| `DSH_HOOK_TURN` | turn number (turn / step / tool events) |
| `DSH_HOOK_STEP` | step number (step / tool events) |
| `DSH_HOOK_REASON` | turn end reason kind |
| `DSH_HOOK_TOOL` | tool name (approval / tool events) |
| `DSH_HOOK_CALL_ID` | tool call id (approval / tool events) |
| `DSH_HOOK_TOOL_ARGS` | raw tool arguments JSON (tool/call) |
| `DSH_HOOK_TOOL_ERROR` | tool failure identity `name: code` (tool/result errors) |
| `DSH_HOOK_TOOL_ERROR_REASON` | human-readable reason the host reports beside that identity (when a failed tool/result carries `reason`) |
| `DSH_HOOK_TOOL_DURATION_MS` | wall-clock tool execution ms (tool/result; absent when the pairing tool/call was never seen) |
| `DSH_HOOK_SOURCE` | message / title source kind (`user`, `plugin`, `fallback`, `provider`, …); on `SessionStart`, the start source `startup` / `resume` (the host may also produce `clear` / `compact` in the future) |
| `DSH_HOOK_DURATION_MS` | turn duration ms (turn/end) |
| `DSH_HOOK_STATUS` | agent status (`agent/status`) |
| `DSH_HOOK_ERROR` | error text (`agent/error`, and the failure message on `turn/end` error) |
| `DSH_HOOK_CONTENT` | event content snapshot: turn assistant text, tool result text, user message text, turn-initiating message text (turn/start) |
| `DSH_HOOK_USAGE_INPUT_TOKENS` | input token total (turn/end: this turn, summed across steps; usage/daily: the whole day) |
| `DSH_HOOK_USAGE_OUTPUT_TOKENS` | output token total (same scoping) |
| `DSH_HOOK_USAGE_CACHE_READ_TOKENS` | cache-read tokens when reported (same scoping) |
| `DSH_HOOK_USAGE_CACHE_WRITE_TOKENS` | cache-write tokens when reported (same scoping) |
| `DSH_HOOK_USAGE_REASONING_TOKENS` | reasoning tokens when reported (same scoping) |
| `DSH_HOOK_RUNNING_SUBAGENTS` | live subagents still running under this session (turn/end; `0` = none — lets a hook tell "work handed off to background subagents" apart from "the turn finished for real") |
| `DSH_HOOK_PARENT_SESSION_ID` | parent session id (subagent lineage; absent for top-level sessions) |
| `DSH_HOOK_SUBAGENT` | `1` when the session is a subagent child, `0` otherwise |
| `DSH_HOOK_DELEGATION_DEPTH` | delegation depth from the session header (`0` = top-level session) |
| `DSH_HOOK_SESSION_CREATED_AT` | session creation time, epoch ms |
| `DSH_HOOK_AGENT_PRESET` | agent preset id composing the session's agent, when known |
| `DSH_HOOK_APPROVAL_ID` | approval audit id (`approval/asked` + `approval/decided`) |
| `DSH_HOOK_APPROVAL_OUTCOME` | approval decision outcome (`approval/decided`) |
| `DSH_HOOK_TOTAL_SUBAGENTS` | total subagents in the settled tree (`tree/settled`) |
| `DSH_HOOK_TREE_DURATION_MS` | parent turn/end → tree settle duration, ms (`tree/settled`) |
| `DSH_HOOK_FAILED_HOOK` | identity summary of the hook that failed consecutively (`hook/failed`) |
| `DSH_HOOK_FAILURES` | consecutive failure count when the alert fired (`hook/failed`) |
| `DSH_HOOK_USAGE_DAY` | local calendar day the token totals cover, `YYYY-MM-DD` (`usage/daily`) |
| `DSH_HOOK_USAGE_TURNS` | turns with reported accounting that day (`usage/daily`) |
| `DSH_HOOK_USAGE_SESSIONS` | distinct sessions that contributed usage that day (`usage/daily`) |
| `DSH_HOOK_TIMESTAMP` | ISO timestamp |

- `{{var}}` placeholders inside `run` are substituted from the same context, e.g. `run: 'echo {{DSH_HOOK_SESSION_ID}} >> log.txt'`.
- Failure alerts: fire-and-forget hooks fail silently by design, so the plugin also watches the outcome stream. When one hook fails `failedAlertThreshold` consecutive times (`spawn-failed` / `exit-nonzero` / `timeout` / `send-failed`; one logical run's final outcome counts once, internal retries don't add extra counts), the synthetic `hook/failed` event fires once per streak — a success resets both the counter and the dedup. Alert with a normal hook:

```yaml
config:
  failedAlertThreshold: 3   # optional, default 3
  hooks:
    - on: 'hook/failed'
      notify: { channel: 'desktop' }
    - on: 'turn/end'
      run: 'node my-hook.mjs'
```
- `turn/end` hooks are dispatched after the running-subagent count resolves, i.e. one async hop later than other events — an immediately following event from the same session (e.g. the next `turn/start`) may dispatch first.

A common use for `DSH_HOOK_RUNNING_SUBAGENTS` is suppressing the end-of-turn notification while background subagents are still working and only notifying once a turn settles with nothing left running. Note the parent session emits `turn/end` exactly once (with the count > 0); the "everything settled" signal arrives as `turn/end` on the last child session, whose count is `0`:

```yaml
- on: 'turn/end'
  match: { runningSubagents: '^0$' }  # anchor the regex: bare '0' also matches '10'
  run: 'node examples/notify-webhook.mjs'
```

For the simpler "notify only once the whole tree settles" pattern, the synthetic `tree/settled` event does the watching for you — the plugin tracks sessions whose turn ended with running subagents and fires `tree/settled` on that session when the tree reaches zero:

```yaml
- on: 'tree/settled'
  notify: { channel: 'webhook', url: 'https://hooks.slack.com/services/…' }
```

Settled-but-idle continuable children do not count as running, so they don't keep suppressing the notification. The settle watch is event-driven and best-effort: it survives until the plugin restarts, and a failed re-check drops the watch silently (no late notification).

### usage/daily: the cross-day token report

`turn/end` answers "what did this turn cost". For a per-day view, use the synthetic `usage/daily` event: the plugin accumulates every reported `turn/end` usage in memory per **local calendar day** (subagent sessions included — same account), and when the day rolls over it emits one report for the day that just ended, on the next event that arrives. Detection is purely event-driven: no timers, no scheduled tasks.

```yaml
- on: 'usage/daily'
  match: { usageInputTokens: '>0' }     # optional: skip days without usage
  run: 'node examples/log-usage.mjs'    # or notify: { channel: 'webhook', url: '…' }
```

`DSH_HOOK_USAGE_DAY` is the day the report covers (`YYYY-MM-DD`); `DSH_HOOK_USAGE_TURNS` / `DSH_HOOK_USAGE_SESSIONS` are that day's counted turns and contributing sessions; the token details reuse the `turn/end` variable names (`usageInputTokens` / `usageOutputTokens` / `usageCacheReadTokens` / `usageCacheWriteTokens` / `usageReasoningTokens`) with day scope instead of turn scope.

Three boundaries by design, not bugs:

- **In-memory**: a plugin-process restart drops the day in progress (the new process starts a fresh day at zero); reports already emitted are unaffected.
- **Event-driven, not timed**: a day is reported when the next event arrives, so after a quiet midnight the report waits for the next event; a day with no reported turn usage is never reported (an empty report is noise).
- **Zero cost when unused**: with no `usage/daily` hook declared, no accumulation and no day check happen at all.

`dsh-hooks dry-run usage/daily` simulates a report for "yesterday" with non-zero tokens, so match filters and the command can be verified first.

### Numeric match comparisons

Numeric context fields (`turn`, `step`, `durationMs`, `toolDurationMs`, `usage*`, `runningSubagents`, …) support real comparisons instead of regex hacks:

```yaml
- on: 'tool/result'
  match: { toolDurationMs: '>10000' }   # string syntax: > >= < <= =
  run: 'node examples/notify-slow-tool.mjs'

- on: 'tool/result'
  match:
    toolDurationMs: { gt: 10000, lt: 60000 }   # object syntax: gt/gte/lt/lte/eq, combinable
  run: 'node examples/notify-slow-tool.mjs'
```

Rules:

- Comparison semantics apply only to **numeric** fields; on a string field a comparison **never matches** (no string coercion).
- A string value counts as a comparison only when it starts with `>` / `>=` / `<` / `<=` / `=` followed by a number (e.g. `'>10000'`); anything else stays a plain regex.
- A missing field still never matches. An empty object `{}` **never matches** — it declares no condition at all, and failing closed beats a typo'd filter silently matching every event.

### Execution options: enabled / cwd / maxConcurrent / debounceMs

Every hook can tune its execution independently:

- **`enabled: false`** disables the hook but keeps the declaration. Skipping is silent — no history record, never part of a failure streak (`hook/failed` never fires for a disabled hook). dry-run marks it `enabled: false（已停用）`.
- **`cwd: 'session'`** spawns `run` in the session's working directory (the project the agent works on), so hook scripts can read/write project files directly; an absolute path works too. Defaults to the plugin process directory.
- **`maxConcurrent`** caps concurrent processes for the hook. Triggers beyond the cap are dropped and recorded as `skipped` (no failure alert); one logical run (its internal retries included) always occupies one slot.
- **`debounceMs`** debounces high-frequency events (`step/end`, `tool/*`, …): triggers inside the window collapse into one **trailing** execution carrying the latest context. Collapsed triggers are fully silent — they never flood the log or history. New triggers after the window run normally.

The recommended combination against `step/end` / `tool/*` spawn storms:

```yaml
- on: 'step/end'
  run: 'node examples/log-step.mjs'
  debounceMs: 500       # consecutive step ends within half a second run once
  maxConcurrent: 2      # safety net: at most 2 processes even when slow
```

### SessionStart and context injection (`inject`)

`SessionStart` fires on agent creation / resume, driven by the same host `agent/created` event as the existing event. `source` passes through the host `agent/created` payload value `startup` / `resume` / `clear` / `compact`; DSH 0.4.0-rc.1 actually emits only `startup` and `resume`, while the other values are reserved for future hosts and need no plugin change when emitted. Subagent creation also fires `SessionStart`; to inject only into top-level sessions use `match: { subagent: '^false$' }` (or narrow by `projects` / `match.cwd`). Session lineage fields (`subagent`, `parentSessionId`, `delegationDepth`, `sessionCreatedAt`, `agentPreset`) and the usual `DSH_HOOK_*` variables are available on `SessionStart`.

`SessionStart` hooks without `inject: true` stay fire-and-forget like every other event. Only an explicit `SessionStart` + `run` + `inject: true` hook enters the injection path:

```yaml
- on: 'SessionStart'
  match:
    source: '^(startup|resume)$'
    subagent: '^false$'
  inject: true
  timeoutMs: 5000
  run: 'node scripts/session-context.mjs'
```

- **Config constraints**: `inject` defaults to `false`; it is valid only on `SessionStart` and must be combined with `run`, never with `notify` or `debounceMs > 0`. Invalid declarations fail loudly when the plugin loads the profile config, `dry-run` loads the config, a project file is parsed, or the Web editor saves. Trusted project-level `.dsh/hooks.yml` files may also use `inject: true`; untrusted project files are never loaded.
- **Await and merge**: when matching `inject: true` hooks exist, the serial `agent/created` listener **awaits each one in merged runtime order** (profile hooks first, trusted project-file hooks after). Only exit code `0` with non-empty trimmed stdout contributes; the successful outputs are merged into **one** message delivered through `agent.inject(message)`. The body labels each hook in order as `[dsh-hooks SessionStart hook #N]` followed by its stdout, with a blank line between blocks; `#N` matches the merged runtime list / history `hookIndex` numbering. When no hook produces usable output, nothing is injected.
- **Message shape**: `{ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'dsh-hooks', form: 'notice', summary } }` (deep-frozen); `summary` looks like `SessionStart hook output (2 hooks)`. The plugin constructs this message matching DSH's `createUserMessage` shape without adding a runtime dependency on `dsh-llm`; it feature-detects `agent.inject` and logs-and-skips on hosts without it without affecting session creation.
- **Does not wake an idle agent**: this uses `agent.inject()` (not `followup()`) — the message enters DSH's next-step pending queue without starting a turn on its own, and enters model context when the next `followup` / `steer` wakes the agent and admits a step. The first admitted step's user-role batch is typically ordered: **SessionStart injected context → user prompt → AGENTS.md baseline → runtime context** (AGENTS.md is read in the first pre-step, so a checkout update performed by the hook during creation can be read by a new session right away). The injection is a durable pending message in the session inbox: the host may drop it on cancel without inbox retention, and unconsumed injections may remain queued across resume; the plugin does not deduplicate across `SessionStart` events and follows host inbox semantics.
- **Output limit and failure semantics (fail-open)**: each inject hook's stdout is capped separately at 16 KiB of UTF-8 bytes (cut on a character boundary) with an appended `…[dsh-hooks] output truncated to 16384 bytes` notice when exceeded; `timeoutMs` defaults to 10 s (the process tree is terminated on expiry), and existing execution options such as `retries` keep working. Spawn failure, timeout, non-zero exit, empty output, unavailable `agent.inject()`, or a throwing `inject()` only log warnings/history: **failed output is never injected, the listener never rejects, and session creation is never blocked** (failure history/alerts are still recorded like any normal run).
- **Cancellation and unload**: while awaiting, the plugin respects the host `agent/created` `payload.signal` (initialization cancelled) and plugin unload/reload, aborts the child and skips injection immediately (recorded as `skipped`), and resolves the listener normally.
- **Security**: with `inject` enabled, hook stdout becomes model-visible user-role context — a prompt-injection surface. Only configure scripts you trust, especially `inject` inside trusted project-level `.dsh/hooks.yml`. Stdout enters the session log/model context, so never print secrets; the 16 KiB cap applies per hook. `inject: true` blocks agent creation until the hook finishes, so keep commands fast and set a short `timeoutMs`.
- **Verifying**: `dsh-hooks dry-run SessionStart --field source=resume` simulates with `source=startup` and session-lineage defaults; with `--execute`, inject hooks are awaited and a bounded stdout preview is printed with an explicit notice that there is no live agent session and no real model injection. The Web tester's "Execute" really runs the hook but likewise has no live agent session and does not inject. Real injection happens only when DSH creates/resumes an agent. In the Web editor, when the event is `SessionStart` and the action is `run`, an `inject` checkbox is available under "advanced options" and validated before saving, and the hook list shows an "inject" badge.

### turn/start carries the initiating message

The session log records `turn/start` *before* the turn's `user/message`, so the prompt text is not readable at turn-start time. When `turn/start` hooks exist, the plugin defers their dispatch until the turn's first direct user message is classified, attaching its text as `DSH_HOOK_CONTENT` (capped at 2000 chars):

```yaml
- on: 'turn/start'
  match: { content: 'deploy|release' }   # only turns asking about deploys
  notify: { channel: 'desktop' }
```

Timing notes:

- The deferral only kicks in when `turn/start` hooks exist; otherwise dispatch stays as before (immediate, no content).
- Only direct user messages (`source.kind === 'user'`) complete the dispatch; synthetic injections (agent/plugin sources) do not.
- A turn without a direct user message (e.g. a goal continuation round) dispatches `turn/start` **without content** at `turn/end`; a new turn flushes an unclaimed previous `turn/start` first.
- For direct-user turns the delay is typically milliseconds (`user/message` immediately follows `turn/start`), still ahead of any step/tool events.

### Project scope (`projects` / `projectHooks` / project hooks file)

Hooks apply to the whole profile by default. There are two ways to narrow them to a project — neither lets an untrusted repository execute commands just by being opened.

**1. Per-hook `projects` field** (a lightweight scope inside the profile config):

```yaml
- on: 'turn/end'
  when: 'completed'
  projects:
    - '~/work/myrepo'          # plain directory: this directory and all descendants
    - '/srv/repos/*'           # glob matched against the full cwd (one level)
    - '/srv/repos/**'          # recursive, including /srv/repos itself
  run: 'node scripts/checkout-sync.mjs'
```

- Patterns must be absolute paths (or `~` / `~/...`); syntax follows Node's `path.matchesGlob` (`*`, `**`, `?`, `[...]`, `{a,b}`), with separators normalized and case folded on Windows.
- The hook runs only when the session context `cwd` matches a pattern; sessions in other projects skip it.
- An explicit empty array, relative paths, or unclosed `[` / `{` fail loudly when the plugin or `dry-run` loads the config instead of silently disabling the hook.
- Use `dsh-hooks dry-run user/message --cwd /path/to/repo` (or `--field cwd=/path/to/repo`) to simulate the session working directory. The Web settings hook list/editor manages profile hooks only; `projects` is preserved in descriptors and editable under advanced options.

**2. Project hooks file `<cwd>/.dsh/hooks.yml`** (grouped in the repository, explicitly trusted):

```yaml
# profile cordis.patch.yml: explicit trust list; omitted/empty = load no project files
- id: dsh-hooks
  name: dsh-hooks
  config:
    projectHooks:
      - '~/work/myrepo'        # only trusted project roots (same absolute/glob rules; plain dir includes descendants)
      - '/srv/repos/**'
    hooks: []                  # profile hooks still run first
```

```yaml
# <project root>/.dsh/hooks.yml — top level may be an array, or { hooks: [...] }
hooks:
  - on: 'turn/end'
    when: 'completed'
    run: 'node scripts/checkout-sync.mjs'
```

Merge and fault-isolation rules:

- A directory's `.dsh/hooks.yml` is read only when the session `cwd` matches the `projectHooks` trust list; an untrusted repository's file is never read or executed, even if present.
- Order: profile hooks first, then the project file's hooks in document order; `hookIndex` in history follows the merged order too (project hooks continue after the profile hooks).
- A missing file is an empty scope; the plugin **never creates** `.dsh` or the hooks file.
- Project files use the same schema validation as the profile config (events, `when`, regexes, notification channels, numeric options, `projects`, `inject`), plus every hook must declare exactly one of `run` or `notify`. Trusted project files may also use `SessionStart` + `inject: true` (same trust boundary as command execution); an invalid `inject` declaration (not `SessionStart`, combined with `notify`, missing `run`, or `debounceMs > 0`) invalidates the whole project file. Invalid YAML or validation failure disables only that project's hooks — profile hooks keep running — and logs one warning per file revision.
- Files are cached by mtime/size; editing a project file takes effect on the next event with no restart.
- Project-file hooks are not listed/edited by the Web settings panel (which manages the profile's `cordis.patch.yml`); edit the project file directly.
- Security: this trust boundary is deliberate and off by default — cloning or opening an arbitrary repository never runs commands from its files; only project roots (or controlled glob ranges) explicitly listed in the profile's `projectHooks` are loaded.

## Generic webhook example

Besides Feishu, `examples/notify-webhook.mjs` posts the full hook context as one JSON document to any HTTP endpoint — Slack incoming webhooks, Discord, Lark/DingTalk custom bots, ntfy, Bark, n8n:

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    hooks:
      - on: 'turn/end'
        when: 'completed'
        run: 'node examples/notify-webhook.mjs --url https://hooks.slack.com/services/…'
      - on: 'tool/result'        # alert on tool failures
        run: 'node examples/notify-webhook.mjs --slack'
```

The URL may also live in the dsh process environment as `DSH_HOOKS_WEBHOOK_URL` (never in config files). `--slack` swaps the payload for a one-line `{ text }` summary; `--timeout <ms>` sets the fetch timeout (default 10000, one automatic retry on transport failure).

## Execution history

Every hook trigger is recorded into an in-memory ring buffer (default 500 entries) and best-effort appended to `~/.dsh/dsh-hooks/history.jsonl` (0600) — for future UIs and debugging. The ring buffer seeds from the **tail** of the JSONL at startup (never the whole file) and live-syncs new appends on every web-panel read (including appends from other dsh processes sharing the file, e.g. a task-board Host), so history survives restarts. Once the file passes 2 MB it is compacted atomically down to its newest stretch (the smaller of `tailBytes` and `maxBytes`). The one concurrency gap: if another process appends inside this process's sync→write window, a size delta can no longer describe what was ingested, so the buffer is rebuilt from the tail instead (that window is far larger than the ring, so no visible record is lost). Records never contain secrets (env vars never enter records):

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    history:
      enabled: true        # optional: persist to disk (default true)
      max: 500             # optional: in-memory ring buffer size
      # path: '…'          # optional: custom JSONL path (default ~/.dsh/dsh-hooks/history.jsonl)
    hooks: […]
```

Each record: timestamp, kind (run/notify), event, command, session, outcome (spawned / exit-0 / exit-nonzero / timeout / skipped / sent / send-failed, …), exit code, duration, stderr tail; new records also carry `hookIndex` (1-based hook in the config; older records lack it). Disk failures are swallowed silently — history never blocks a hook.

To follow the log while you work, use `tail` (Ctrl+C to quit):

```sh
dsh-hooks tail                                            # replay the last 10, then follow
dsh-hooks tail --event turn/end --outcome exit-nonzero    # only failed turn ends
dsh-hooks tail --hook notify-feishu --n 50 --json         # 50 backfill lines, raw JSONL for jq
dsh-hooks tail --interval 2000 --file D:/tmp/history.jsonl   # poll interval (default 500 ms) and a custom file
```

`tail` resolves the JSONL path from the profile's `history.path` (or `--file <path>` directly), falling back to the default without failing when the config file is missing or mid-edit. It reads only appended bytes, waits for complete lines (a record observed mid-write stays pending), restarts from byte 0 when the file is truncated or rotated, and polls every `--interval <ms>` (default 500).

## dry-run: verify config

Simulate an event to see which hooks would fire and why the others are filtered:

```sh
dsh-hooks dry-run turn/end --reason completed --profile web
# ✅ [1] [turn/end when=completed] run: node notify-feishu.mjs
# ⏭ [2] [turn/end when=error] run: … —— when 不匹配（期望 error，实际 completed）
# ⏭ [3] [tool/call] run: … —— 事件不匹配（tool/call ≠ turn/end）
# 共 1 个 hook 会触发。加 --execute 实际执行（真实副作用！）

dsh-hooks dry-run tool/call --tool ssh_exec --execute   # end-to-end: actually run the matching hooks
dsh-hooks dry-run SessionStart --field source=resume --field subagent=false   # simulate resuming a session
```

`--execute` **waits for the matching hooks to exit before returning** and reports each one's real result (`↳ … —— exit-0 · 退出码 0 · 998ms`; non-zero exits, timeouts and spawn failures are reported the same way, with an over-long stderr tail truncated). The wait is bounded at 60 s, after which it reports how many hooks are still running — so the command doubles as a "was the notification actually delivered" regression check. Omit `--execute` when you only want to know which hooks would fire. `SessionStart` hooks with `inject: true` are awaited under `--execute` too and show a bounded stdout preview, with an explicit notice that dry-run has no live agent session and the preview is not injected into model context.

**Simulating context fields**: documented numeric, string, and boolean context fields can all be given a value to exercise the corresponding `match` filters:

```sh
dsh-hooks dry-run turn/end --running-subagents 3
dsh-hooks dry-run turn/end --duration-ms 1250 --usage-input 120000 --usage-output 45000
dsh-hooks dry-run tool/result --tool-duration-ms 15000
dsh-hooks dry-run usage/daily --field usageCacheReadTokens=90000   # generic: --field <name>=<value>
dsh-hooks dry-run user/message --field subagent=true --field parentSessionId=parent-1 \
  --field agentPreset=standard --field source=agent
dsh-hooks dry-run SessionStart --field source=resume --field subagent=true
```

Simulatable fields:

- numeric: `turn`, `step`, `delegationDepth`, `sessionCreatedAt`, `durationMs`, `toolDurationMs`, `runningSubagents`, `totalSubagents`, `treeDurationMs`, `usageTurns`, `usageSessions`, `usageInputTokens`, `usageOutputTokens`, `usageCacheReadTokens`, `usageCacheWriteTokens`, `usageReasoningTokens`
- string: `parentSessionId`, `agentPreset`, `source`, `cwd`
- boolean: `subagent` (`true` / `false`)

Anything outside the list or of the wrong type is reported as "ignored" rather than dropped silently (numbers must be finite, strings must be strings, booleans accept booleans or the CLI literals `true`/`false`). The mock mirrors the runtime: `turn/end` always carries `runningSubagents` (0 by default), so `match: { runningSubagents: '^0$' }` is reachable in dry-run; session-backed events (`turn/*`, `step/end`, `tool/*`, `user/message`, `session/title`, `approval/*`, `session/created|disposed`, `SessionStart`, `tree/settled`) carry a top-level session's `subagent=false`, `delegationDepth=0`, and `sessionCreatedAt` (now), with `parentSessionId` / `agentPreset` absent by default and overridable via `--field` to simulate child lineage; `user/message` defaults `source=user`, `session/title` defaults `source=fallback`, and `SessionStart` defaults `source=startup` (overridable with `--field source=resume`, etc.); `usage/daily` carries "yesterday" plus non-zero token details; `hook/failed`, `usage/daily`, and `agent/*` do not fabricate session-header fields (their real contexts have none). `cwd` defaults to the process directory and can be overridden with `dsh-hooks dry-run user/message --cwd /path/to/repo` or `--field cwd=/path/to/repo` (also a string `fields.cwd` in the tester API) to exercise a hook's `projects` scope.

`dry-run` reads the profile's `cordis.patch.yml` (the `id: dsh-hooks` block) and validates the config (bad regexes fail here).

## Web GUI

After install, the dsh web settings panel gains a "Hooks" section ("Hooks 设置" in Simplified Chinese; beside General and Plugins);
from dsh 0.2.2-rc.4 on, the Plugins page shows the same section too (closing it there returns to
the view it was opened from rather than leaving settings). The card copy is localized in Simplified Chinese and English,
registered as the `dshHooks` dictionary through the DSH client locale service and following the language preference in Settings live;
other built-in languages fall back to English.

- **Status badges**: plugin version, the running profile, hook count, history count, plus live diagnostics (in-flight runs, failures — the failure badge is a button that opens the history filtered to failures)
- **Profile selector**: the dropdown at the top of the card lists existing profiles only (the running one is labeled and sorted first); it decides which profile the editor, the Feishu flow, and saves target. Picking a different profile shows a "saves only change the target profile" warning
- **Manual tester** (collapsed by default, state persisted in localStorage): pick an event (19 kinds) + reason/tool and fill the "simulated numeric fields" with context (`runningSubagents`, `durationMs`, usage in/out); session-backed events already carry a top-level session's `subagent=false`, `delegationDepth=0`, `sessionCreatedAt` (and `user/message` / `session/title` / `SessionStart` a default `source`), so filters like `match: { subagent: '^false$' }` match without filling anything in, while child lineage can be overridden through the API `fields`; "Simulate" shows the per-hook match report, "Execute" really triggers the matching hooks (with a confirmation); the report clears when the inputs change, and a failed request shows its error inline. The manual tester has no live agent session: a `SessionStart` hook with `inject: true` only runs its command and does not inject model context
- **Notify-channel tests** (collapsed by default): fire a test notification at the webhook (optional Slack summary) / desktop / feishu channel and show the payload preview; once Feishu is connected the feishu channel is preselected
- **Feishu connect**: scan-to-connect inside the panel — the QR code renders inline (with expiry countdown and a cancel button); after the scan the app is created, credentials + hook config are written, and the connected summary offers a one-click test card, an inline truncation-length editor (50–5000 chars, default 300, with a content preview), a re-connect flow, and a disconnect (inline confirmation, optionally removing the Feishu hooks). Credentials live in `DSH_HOME` (shared by every profile) while hooks are per-profile, so **connected but no Feishu hook in the running profile** shows a warning with a one-click fix that **appends** the five default Feishu hooks (keeping existing hooks). A failed status refresh is not rendered as "not connected" — that would invite a re-scan that overwrites live credentials
- **Hook list / editor**: a read-only list of the current hooks (event/when/match/run/notify + timeout/retry fields, plus an "inject" badge for `inject: true`) with one-click "copy YAML" and "history" (jump to that hook's records); the "edit" mode turns it into a form editor whose changes are validated (regexes, run-notify exclusivity) and written back to `cordis.patch.yml` with an automatic backup. Less-used fields live in a per-hook "advanced options" disclosure, which also holds the `inject` checkbox for `SessionStart` + `run` (allowed on that combination only and validated before saving). Each hook's action dropdown offers `run a command`, `notify webhook`, `notify desktop`, or `notify feishu` (using the credentials from the scan, no script needed)
- **Execution-history timeline**: at the bottom of the card, **collapsed by default** (the toggle state persists in localStorage) and only fetched while expanded, refreshed every 5s. Expanded, it filters by **event / outcome / session / failures only**, or by a single hook's `#N` (filters persist in localStorage, with a "showing N of M" count and a clear button); each row shows the timestamp (with a date when not today), hook index, duration, exit code, and an expandable long error, and the current view **exports as JSONL** (same shape as the on-disk `history.jsonl`, file name stamped with local time); the panel fetches the latest 200 records and filters in the browser

CLI/headless environments are unaffected: the browser half loads only in the web GUI and the core has no UI runtime dependencies.

## Web profile HTTP routes

In the web profile (when the shared webServer service exists) dsh-hooks registers `/dsh-hooks/*` routes, restricted to loopback by default and configurable through the environment variable below — CLI/headless environments never see them:

| Route | Method | Purpose |
| --- | --- | --- |
| `/dsh-hooks/status` | GET | plugin version, the **running profile**, the **existing profile list**, hook count, history count, the **current hook list**, and live runner stats |
| `/dsh-hooks/history?n=50` | GET | the latest N execution records (JSON envelope) |
| `/dsh-hooks/test` | POST | simulate an event: `{"event":"tool/call","tool":"ssh_exec","execute":false}` returns a per-hook match report; `fields` overrides numeric / string / boolean context (`{"event":"turn/end","fields":{"runningSubagents":2}}`, `{"event":"user/message","fields":{"subagent":true,"parentSessionId":"parent-1","agentPreset":"standard","source":"agent"}}`, unknown fields or wrong types → 400); `execute: true` actually runs the matching hooks |
| `/dsh-hooks/notify/test` | POST | fire a test notification at a channel: `{"channel":"webhook","url":…,"slack":true}`, `{"channel":"desktop"}` or `{"channel":"feishu"}` (using the scan credentials); returns the payload preview |
| `/dsh-hooks/hooks/save` | POST | save the hook list: `{"profile":"web","hooks":[…]}` — validates (events, reasons, regexes, run-notify exclusivity), writes back to cordis.patch.yml with an automatic backup |
| `/dsh-hooks/feishu/status` | GET | Feishu connection summary (app id / target masked, secret never leaves the server) + the scan-session snapshot + the truncation length + a content preview |
| `/dsh-hooks/feishu/setup` | POST | start a scan session: `{"profile":"web","resultMaxChars":800}`; returns the QR URL / PNG data URL / expiry (409 while one is pending) |
| `/dsh-hooks/feishu/cancel` | POST | cancel the pending scan session (aborts the registerApp wait) |
| `/dsh-hooks/feishu/config` | POST | update the card truncation length: `{"resultMaxChars":800}` (50–5000); effective immediately, credentials preserved |
| `/dsh-hooks/feishu/test` | POST | send a test card with the stored credentials |
| `/dsh-hooks/feishu/disconnect` | POST | disconnect: delete the credential file; `removeHooks: true` also drops the Feishu notification hooks (both the legacy `run: …notify-feishu.mjs` form and the built-in channel form, with a backup) |

POSTs require `application/json` in every access mode (blocks cross-site form CSRF), and every request must carry a trusted `Host`/`Origin` hostname (see [Configure the Host / Origin fence](#configure-the-host--origin-fence-dns-rebinding)). The web profile also gets a systemPrompt section announcing the plugin to agents.

### Configure HTTP source IP access

Set `DSH_HOOKS_ALLOWED_IPS` in the **environment of the process running `dsh web`**. This is not a `cordis.patch.yml` field and does not require changing your hooks configuration.

| Environment variable value | Behavior |
| --- | --- |
| Unset, empty, or whitespace-only | Allows only `127.0.0.1`, `::1`, and `::ffff:127.0.0.1`, preserving the default behavior |
| `*` | Disables source IP filtering |
| `192.168.1.100,10.0.0.2` | Allows only IPs in the comma-separated list |

Leading and trailing whitespace is removed. `local` and `all` are not special values: anything other than a blank value or a standalone `*` is matched as an IP list. Allowlist mode **does not implicitly allow loopback connections**; include `127.0.0.1,::1` explicitly if you need local access.

Matching ignores surrounding whitespace, letter case, and the `::ffff:` prefix on each address, so `192.168.1.100` matches `::ffff:192.168.1.100`. Hostnames, ports, CIDR ranges, and wildcards within a list are not supported. Invalid entries do not trigger a fallback to loopback-only or unrestricted access. IPv6 matching compares strings after this normalization, without expanding or compressing IPv6 notation; use the representation observed by the server.

#### Configure the Host / Origin fence (DNS rebinding)

`DSH_HOOKS_ALLOWED_IPS` only looks at the TCP peer address, which cannot see DNS rebinding: a malicious page that resolves a hostname to `127.0.0.1` reaches the server from loopback while the browser treats it as same-origin. `/dsh-hooks/*` therefore also validates the `Host` (and `Origin`, when present) hostname; anything untrusted gets a 403:

| Case | Behavior |
| --- | --- |
| `Host` is `localhost` / `127.0.0.1` / `[::1]` (port optional) | Allowed |
| `Host` is any other hostname | Rejected unless listed in `DSH_HOOKS_ALLOWED_HOSTS` |
| No `Host` header | Allowed — every browser sends one, so its absence means a non-browser caller on this machine |
| `Origin` present with an untrusted hostname | Rejected |

**Behind a tunnel or reverse proxy** (e.g. `https://dsh.peterbon.top`) the proxy connects from loopback but forwards the public hostname, so set `DSH_HOOKS_ALLOWED_HOSTS` in the `dsh web` process environment or the panel will 403:

| Environment variable value | Behavior |
| --- | --- |
| Unset, empty | Only loopback hostnames are trusted |
| `dsh.peterbon.top` | Additionally trusts that hostname (comma-separated for several; hostname only, no port) |
| `*` | Skips hostname validation (make sure external access control is sound first) |

#### Direct startup

PowerShell: choose one setting and start the service in the **same terminal**.

```powershell
# Loopback only (leaving the variable unset also works)
$env:DSH_HOOKS_ALLOWED_IPS = ''

# Alternatively: allow a client and retain local access
# $env:DSH_HOOKS_ALLOWED_IPS = '192.168.1.100,127.0.0.1,::1'

# Alternatively: allow any source IP (secure external access first)
# $env:DSH_HOOKS_ALLOWED_IPS = '*'

dsh web
```

Linux/macOS shell: choose one of these commands.

```sh
DSH_HOOKS_ALLOWED_IPS='' dsh web
DSH_HOOKS_ALLOWED_IPS='192.168.1.100,127.0.0.1,::1' dsh web
DSH_HOOKS_ALLOWED_IPS='*' dsh web
```

Restart the corresponding `dsh web` process after changing its terminal or service-manager environment; a running process does not inherit subsequent changes. Writing the variable to `.env` alone does not pass it to the process; your launcher or container configuration must load it explicitly.

#### Docker Compose

Add the variable to `environment` on the **service running DSH**, preserving its existing image, ports, volumes, and other settings. Replace the example service name `dsh` with your actual service name:

```yaml
services:
  dsh:
    environment:
      DSH_HOOKS_ALLOWED_IPS: "192.168.1.100,127.0.0.1,::1"
      # Use "" for loopback only or "*" for unrestricted IPs (quote the asterisk).
```

Recreate the service container to apply the new environment, for example with `docker compose up -d --force-recreate dsh`. Restarting an existing container alone does not update its environment configuration. If using a Compose `.env` file, also reference the variable through the service's `environment` or pass it through `env_file`.

#### Proxies, security, and verification

- The check uses `req.socket.remoteAddress`, ignoring `X-Forwarded-For`, `X-Real-IP`, and `Forwarded`. Behind Docker/NAT/reverse proxies, this may be a gateway or proxy IP instead of the browser machine's IP.
- Allowlisting a proxy IP allows all clients forwarded by that proxy. A local proxy can also forward external requests as loopback connections. Enforce client restrictions at the proxy. Loopback-only refers to the server's (or container's) loopback connections, not exclusively to browsers on that machine.
- `*` removes the source IP restriction from sensitive operations including history access, configuration changes, and hook execution. An IP allowlist is not authentication: protect these endpoints with a trusted network or external authentication, and do not expose them directly to untrusted networks.
- This variable affects only `/dsh-hooks/*`; it does not change listen addresses, ports, firewall rules, or other plugins' permissions.

Request `GET /dsh-hooks/status` from both allowed and denied clients using your actual host and port. Requests passing this plugin's check receive the normal status JSON; requests rejected by this plugin receive HTTP 403:

```json
{"ok":false,"error":{"code":"forbidden","message":"IP not allowed"}}
```

If an allowlisted client still receives this error, confirm the variable reached the actual service process, then check whether the server sees the client IP or a proxy/gateway IP. For connection timeouts or refused connections, also check listen addresses, port mappings, and network rules.

## Feishu notification example

Two ways to connect — the **Web GUI scan** (recommended, no terminal) or the one-shot setup CLI. Both create the Feishu app via a QR-code scan, write the credentials to `~/.dsh/dsh-hooks/feishu-config.json`, and write these five hooks as **built-in channel** notifications.

```yaml
# What the scan / CLI flow writes: credentials come from the scan (or DSH_HOOKS_FEISHU_* env vars); no script involved
- on: 'turn/end'
  when: completed
  notify: { channel: 'feishu' }

# Script form: for hand-written config and reuse outside the plugin (see "Option 3" below)
- on: 'turn/end'
  when: completed
  run: node "examples/notify-feishu.mjs"
```

Both go through the **same rendering pipeline** — same card presentation, same credential resolution, same truncation setting — the only difference is that the built-in channel sends in-process and needs no script copy. Card bodies drop markdown images and keep the `🖼 alt` text instead: a Feishu card can only show an image whose `img_key` came from uploading it through `im/v1/images`, so a local path or URL would get the whole card rejected (400 / 200570). Upgrading: the scan flow in 0.14.3 and earlier wrote `run: node "~/.dsh/dsh-hooks/notify-feishu.mjs"` plus a copy of that script; to migrate, replace the hook with `notify: { channel: 'feishu' }` (the `--approval` argument was always a no-op and can simply go) and delete the copy. `timeoutMs` does not apply to this channel (it never applied to the script either); retries follow the webhook semantics — transport failures, 5xx and 408/429 retry, while missing configuration and 4xx rejections (e.g. invalid card content) do not.

### Option 1: scan in the Web GUI

Open the dsh web settings → "Hooks" section → "Feishu connect", fill in the profile (default `web`) and press the connect button:

1. The panel shows the Feishu authorization QR code inline (with expiry countdown)
2. Scanning creates an app named 「DSH 通知机器人」 (only the `im:message:send_as_bot` permission); the scanning user becomes the notification target
3. The connected summary offers "send test card", an inline truncation-length editor (50–5000 chars, default 300, effective immediately), and "re-connect" (swap the bound app)
4. The hooks take effect on save (no restart when the profile hot-reloads patches)

### Option 2: setup CLI

```sh
dsh-hooks feishu-setup                 # default profile: web
dsh-hooks feishu-setup --profile work  # another profile
dsh-hooks feishu-test                  # send a test card with the stored credentials
```

`feishu-setup` prints a QR code (and opens it in your browser), waits for you to scan it with Feishu, then creates an app named 「DSH 通知机器人」 with message-send permission.

Both options write the same files:

| File | Purpose |
| --- | --- |
| `~/.dsh/dsh-hooks/feishu-config.json` | app id/secret + your open_id as the notification target (0600, never committed); `result_max_chars` sets the card content truncation (default 300, editable in the Web GUI) |
| `~/.dsh/dsh-hooks/notify-feishu.mjs` | legacy: the scan flow up to 0.14.3 wrote this script copy; it is no longer created (hooks use the built-in channel). Still works if it exists and a hook references it |
| `~/.dsh/profiles/<profile>/cordis.patch.yml` | dsh-hooks block: `turn/end` (completed/error/aborted) + `approval/asked` + `agent/error` card hooks |

You get cards when turns finish, approvals are asked, or the agent errors; profile patches hot-reload, so no `dsh web` restart is needed (unless the profile does not reload patches).

![Feishu card example](assets/screenshot-1.jpg)

### Option 3: manual configuration

No script wanted — just hand-written config? Put `DSH_HOOKS_FEISHU_APP_ID` / `DSH_HOOKS_FEISHU_APP_SECRET` / `DSH_HOOKS_FEISHU_TO` in the process environment (never in config files) and declare the **built-in channel**:

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    hooks:
      - on: 'turn/end'
        when: 'completed'
        notify: { channel: 'feishu' }
      - on: 'approval/asked'
        notify: { channel: 'feishu' }
```

Prefer wiring a standalone script (reusable outside the plugin)? See [`examples/notify-feishu.mjs`](examples/notify-feishu.mjs) — a zero-dependency script that posts turn-completion / approval notices through the Feishu **app API** (works without a group custom bot). Configure it like:

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    hooks:
      - on: 'turn/end'
        when: 'completed'
        run: 'node D:/path/to/examples/notify-feishu.mjs'
      - on: 'approval/asked'
        run: 'node D:/path/to/examples/notify-feishu.mjs --approval'
```

Both forms read the same credentials and go through the same rendering pipeline; the scan flow writes the built-in channel (no script needed), while the script form stays reusable outside the plugin (e.g. called directly by other automation).

## Security

Hooks execute arbitrary commands with the dsh process privileges. Only configure commands you trust. Secrets belong in environment variables or the dsh credential store — never in `cordis.patch.yml`. With `SessionStart` + `inject: true`, hook stdout becomes model-visible user-role context and is a prompt-injection surface: allow `inject` only from profile configs and explicitly trusted project files, never generate injected content from untrusted sources, and never print secrets to stdout.

## Design

Follows the dsh plugin conventions: `dsh.bundle.patch` mounts the plugin row, the plugin listens to the durable `session/event` firehose plus agent lifecycle events, and emissions are irreversible side effects that compensate rather than block (failures warn and never block the agent loop; nothing retries unless `retries` is configured). The only awaited path is the explicit opt-in `SessionStart` + `inject: true`, which is awaited during agent creation and is equally fail-open — failures never block creation.

## Development

```sh
pnpm install
pnpm run check     # typecheck + test + build
```

Releasing and CI operations (Trusted Publishing, security scanning, gotchas): see [docs/RELEASING.md](docs/RELEASING.md).

## License

MIT
