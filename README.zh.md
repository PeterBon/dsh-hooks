# dsh-hooks

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）的配置驱动生命周期 hooks 插件。

直接在 profile 的 `cordis.patch.yml` 里声明「事件 → 命令」——就像 Codex CLI / OpenCode 的 hooks，但属于 dsh。不需要写插件代码。

[English](README.md) | [设计](#设计) | [飞书示例](examples/notify-feishu.mjs)

## 安装

一个包搞定全部（hook 引擎 + Web GUI 设置页）：

```sh
dsh plugin --profile web add dsh-hooks           # 从 npm 安装
# 或直接从 git 安装：
dsh plugin --profile web add github:PeterBon/dsh-hooks
```

重启 `dsh web` 生效。安装后设置面板里会出现「Hooks」分区（见 [Web GUI](#web-gui)）。

兼容 dsh `0.2.2-rc.3` 起的 0.2.x、0.3.x 与 0.4.x 三条线（`package.json` 的 `engines.dsh` 声明）；
`0.4.0-rc.1` 已实测：插件正常加载、`/dsh-hooks/*` 宿主路由正常响应。源码自 `0.3.0-rc.2`
（Desktop）起未变，当时已实测系统提示指引与 `settings.section` 设置页正常。

## 配置

在你的 profile 的 `cordis.patch.yml` 里添加配置块：

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    guidance: 'zh'                 # 可选：系统提示指引（zh 默认 / en / false 关闭 / 自定义文本）
    hooks:
      - on: 'turn/end'
        when: 'completed'            # 可选：只在回合正常完成时触发
        run: 'node examples/notify-feishu.mjs'
        timeoutMs: 10000             # 可选，默认 10000
      - on: 'approval/asked'
        run: 'powershell -Command "Add-Content hooks.log approval-requested"'
      - on: 'tool/call'
        match:                       # 可选：字段 → 正则，全部匹配才触发
          tool: '^(rm|git|ssh)'
        run: 'node examples/notify-webhook.mjs --slack'
      - on: 'turn/end'
        when: 'completed'
        run: 'node examples/notify-feishu.mjs'
        retries: 2                   # 可选：非零退出码重试（默认 0 不重试）
        retryDelayMs: 1000           # 可选：重试基础间隔，每次翻倍（默认 500）
      - on: 'turn/end'
        input: 'stdin'               # 可选：把完整上下文 JSON 写入命令 stdin
        run: 'node my-hook.mjs'
      - on: 'approval/asked'
        notify:                      # 内置通知：与 run 二选一，无需外部脚本
          channel: 'desktop'         # 桌面气泡/toast 通知
      - on: 'turn/end'
        when: 'completed'
        notify:
          channel: 'webhook'         # POST JSON 到任意 HTTP 端点
          url: 'https://hooks.slack.com/services/…'
          slack: true                # 可选：改为 { text } 单行摘要（Slack 风格）
      - on: 'step/end'
        run: 'node examples/log-step.mjs'
        debounceMs: 500              # 可选：高频事件去抖，窗口内合并为一次
        maxConcurrent: 2             # 可选：并发上限，超出的触发被丢弃
      - on: 'tool/result'
        match:
          toolDurationMs: '>10000'   # 数值比较（也支持 { gt: 10000 } 对象语法）
        run: 'node examples/notify-slow-tool.mjs'
      - on: 'turn/end'
        enabled: false               # 可选：停用但不删除（跳过派发）
        cwd: 'session'               # 可选：在会话工作目录执行
        run: 'node examples/log-turn.mjs'
      - on: 'SessionStart'
        match:
          source: '^(startup|resume)$'
          subagent: '^false$'
        inject: true                 # 仅 SessionStart + run：把 stdout 注入模型上下文
        timeoutMs: 5000              # 可选：建议保持较短
        run: 'node examples/session-context.mjs'
```

### 系统提示指引（`guidance`）

在提供共享 `systemPrompt` 服务的 profile（如 web / desktop）中，dsh-hooks 会向每个会话的系统提示注入一段模型协作指引，告诉模型本机安装了插件、可声明哪些事件以及如何用 `dsh-hooks dry-run` / `tail` 验证配置。顶层 `guidance` 决定这段文本：

| 取值 | 行为 |
| --- | --- |
| 缺省 / `true` / `'zh'` | 内置中文指引（与旧版一致，默认） |
| `'en'` | 内置英文指引（`zh` / `en` 不区分大小写，忽略首尾空白） |
| `false` 或空字符串 / 纯空白 | 关闭：不注册系统提示 section，不向模型注入任何内容 |
| 其他非空字符串 | 原样作为自定义指引注入（可写你自己的语言或精简提示词） |

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    guidance: 'en'        # 或 false 关闭，或任意自定义文本
    hooks: []
```

每个 hook 的完整字段：

| 字段 | 含义 | 默认 |
| --- | --- | --- |
| `on` | 触发事件（见上方事件表） | 必填 |
| `when` | 对 `turn/end` 按结束原因过滤 | 全部原因 |
| `projects` | 项目作用域：绝对路径 glob 列表（支持 `~/...`）；仅当会话 `cwd` 命中任一模式时触发。纯目录路径含全部子目录，以 `/**` 结尾的 glob 也含目录本身。不写 = 所有项目；空数组或非法模式在加载时明确报错 | 不限制 |
| `match` | 字段 → 正则或数值比较，全部匹配才触发；字段为上下文键（`tool`/`sessionName`/`sessionId`/`error`/`source`/`cwd`/`content`/`reason`/`turn`/`durationMs`/`toolDurationMs`…），上下文中不存在的字段视为不匹配。正则匹配字段的字符串表示；数值比较（`{ gt: 10000 }` 或 `'>10000'`，支持 `gt`/`gte`/`lt`/`lte`/`eq` 组合）只对数字字段生效，非数字字段上的比较永不匹配 | 不过滤 |
| `run` | 通过系统 shell 执行的命令（与 `notify` 二选一） | 二选一必填 |
| `notify` | 内置通知（与 `run` 二选一）：`channel: webhook`（HTTP JSON，`url` 可省略用 `DSH_HOOKS_WEBHOOK_URL`，`slack: true` 换单行摘要）、`channel: desktop`（系统气泡/toast）或 `channel: feishu`（用扫码流程写入的凭据直接发飞书卡片，**无需外部脚本**；见「飞书通知」一节） | 二选一必填 |
| `inject` | 仅 `SessionStart` + `run` 可用的显式 opt-in：`true` 时在 `agent/created` 的串行监听器里等待命令结束，把 stdout 合并为一条待处理模型上下文消息；不能与 `notify` 或 `debounceMs > 0` 共用。详见「SessionStart 与上下文注入」 | `false` |
| `input` | `env` 只传 `DSH_HOOK_*` 环境变量；`stdin` 额外把完整上下文 JSON 写入命令标准输入 | `env` |
| `timeoutMs` | 单次执行超时（毫秒），超时终止进程树；notify 的 webhook 通道用它作为**单次请求**超时（默认 10000），桌面通道是本地气泡（脚本本身要显示约 9 秒）故不适用 | 10000 |
| `retries` | 非零退出码的重试次数（spawn 失败与超时不重试） | 0 |
| `retryDelayMs` | 重试基础间隔（毫秒），每次翻倍、**上限 30 秒** | 500 |
| `enabled` | `false` 停用该 hook：配置保留、静默跳过派发（不计入失败） | `true` |
| `cwd` | 命令执行目录：`session` 在会话工作目录执行；绝对路径在指定目录执行（只作用于 `run`） | 插件进程目录 |
| `maxConcurrent` | 该 hook 允许的最大并发进程数；超出的触发被丢弃（执行历史记 `skipped`） | 不限 |
| `debounceMs` | 去抖窗口（毫秒）：高频事件（`step/end`、`tool/*`…）窗口内的多次触发合并为一次 trailing 执行，携带最新上下文 | 0（不去抖） |

## 事件（v1）

| 事件 | 触发时机 | 有用上下文 |
| --- | --- | --- |
| `turn/start` | 回合开始（若有 `turn/start` hook，派发延迟到本回合的首条用户消息分类后，把触发文本注入 `DSH_HOOK_CONTENT`；无用户消息的回合在 `turn/end` 时无内容派发，见下方说明） | 会话 id、回合号、触发消息文本 |
| `turn/end` | 回合结束（`completed` / `error` / `aborted` / `blocked` / `max-tokens` / `interrupted` / `forked`） | reason、回合号、耗时、内容、本回合 token 用量、运行中子代理数 |
| `tree/settled` | 回合结束后把工作交给子代理的会话，其整个子代理树全部落定（无存活子代理仍在运行） | 子代理总数、交接到落定的耗时 |
| `step/end` | 回合内一步结束（一次模型调用 + 其工具执行） | 回合号、步号 |
| `tool/call` | 模型请求一次工具调用 | 工具名、调用 id、原始参数 JSON |
| `tool/result` | 工具调用完成 | 工具名（自动反查）、结果文本、失败标识、工具耗时（配对失败时无耗时） |
| `user/message` | 会话表面出现用户角色消息 | 来源 kind（`user` / `plugin` / …）、消息文本 |
| `approval/asked` | 工具调用请求用户审批 | 工具名、调用 id、审批 id、原因 |
| `approval/decided` | 待审批项得出结果（与 `approval/asked` 按 id 配对） | 结果 outcome、工具名（自动反查）、调用 id、审批 id |
| `session/title` | 会话标题更新（显式改名 / LLM 生成 / 回退） | 新标题、来源 kind |
| `session/created` | 会话发布 | 会话 id、cwd |
| `session/disposed` | 会话离开注册表 | 会话 id、cwd |
| `agent/created` | Agent 发布 | 会话 id |
| `SessionStart` | Agent 创建 / 恢复（与 `agent/created` 来自同一个宿主事件；DSH 0.4.0-rc.1 实际发出 `startup` / `resume`，`clear` / `compact` 已保留但当前尚无发出方） | `source`、会话标题、cwd、会话血缘字段（`subagent` / `parentSessionId` / `delegationDepth` / `sessionCreatedAt` / `agentPreset`）；`inject: true` 时 stdout 注入模型上下文 |
| `agent/disposed` | Agent 离开注册表 | 会话 id |
| `agent/error` | Agent 循环报错 | 错误文本 |
| `agent/status` | Agent 状态切换 | 状态 |
| `hook/failed` | 同一 hook 连续失败达到 `failedAlertThreshold`（默认 3；合成事件，从结果流发射） | 失败 hook 摘要、连续失败次数 |
| `usage/daily` | 本地日历日翻篇后的下一个事件（合成事件，无定时器）：报告刚结束那一天的 token 用量 | 覆盖日期、当日回合数、贡献会话数、当日 token 明细 |

以上共 19 类事件；同一个 `agent/created` 宿主事件会先驱动 `agent/created` hooks，再驱动 `SessionStart` hooks，原 `agent/created` 配置不受影响。

`turn/end` 的 `when` 匹配结束原因（`completed`、`error`、`aborted`、`blocked`、`max-tokens`、`interrupted`、`forked`）；其他事件的 hook 无条件执行。其中 `forked` 只由 fork seed 构造产生（agent loop 不会发射），因此 `when: forked` 只会在重放 fork seed 时命中。

## 命令执行

- 每个命中的 hook 通过系统 shell 执行 `run`，**fire-and-forget**：失败只 `console.warn`、默认不重试、绝不阻塞 agent 循环。命令的 stdout/stderr 会被捕获（各 64 KiB 上限），非零退出码时把 stderr 尾部写进告警日志。唯一显式例外是 `SessionStart` + `inject: true`：在 Agent 创建时串行等待（仍需逐 hook opt-in，且 fail-open，失败绝不阻断创建，见「SessionStart 与上下文注入」）。
- **重试**（`retries` / `retryDelayMs`）对两个执行通道都生效，都是「首次尝试之后再重试 N 次」、间隔按 `retryDelayMs` 逐次翻倍（默认 500ms，**上限 30 秒**，避免一次触发在退避里挂几分钟）；**插件卸载（重启/重载 profile）会立即中止进行中的重试**（含退避等待与在途请求），历史里记为 `skipped` 而不是失败：
  - `run`：只重试**非零退出码**（spawn 失败与超时不重试）。
  - `notify` 的 webhook 渠道：重试**传输失败**（连接被重置、超时）与 HTTP **408 / 429 / 5xx**；其余 4xx 表示请求本身有问题，不重试。**默认 `retries: 0` 表示只尝试一次**——0.13 之前 webhook 曾硬编码「传输失败自动再试一次」，现在这层兜底已并入 `retries`，需要它的老配置请显式写 `retries: 1`。
  - `notify` 的 desktop 渠道是本地弹窗，不重试。
- 上下文通过**环境变量**传递（数据不拼接进 shell 字符串，防注入）：

| 变量 | 含义 |
| --- | --- |
| `DSH_HOOK_EVENT` | 事件类型，如 `turn/end` |
| `DSH_HOOK_SESSION_ID` | 会话 id |
| `DSH_HOOK_SESSION_NAME` | 会话可读标题（最新 `session/title` 日志事件，或首个用户消息回退） |
| `DSH_HOOK_CWD` | 会话工作目录 |
| `DSH_HOOK_TURN` | 回合号（回合 / 步骤 / 工具事件） |
| `DSH_HOOK_STEP` | 步号（步骤 / 工具事件） |
| `DSH_HOOK_REASON` | 回合结束原因 |
| `DSH_HOOK_TOOL` | 工具名（审批 / 工具事件） |
| `DSH_HOOK_CALL_ID` | 工具调用 id（审批 / 工具事件） |
| `DSH_HOOK_TOOL_ARGS` | 工具原始参数 JSON（tool/call） |
| `DSH_HOOK_TOOL_ERROR` | 工具失败标识 `名称: 代码`（tool/result 出错时） |
| `DSH_HOOK_TOOL_ERROR_REASON` | 宿主在失败标识旁给出的人类可读原因（tool/result 出错且宿主提供了 `reason` 时） |
| `DSH_HOOK_TOOL_DURATION_MS` | 工具执行耗时毫秒（tool/result；配对 tool/call 丢失时无此变量） |
| `DSH_HOOK_SOURCE` | 消息 / 标题来源 kind（`user`、`plugin`、`fallback`、`provider`…）；`SessionStart` 时为开始来源 `startup` / `resume`（宿主未来还可能给出 `clear` / `compact`） |
| `DSH_HOOK_DURATION_MS` | 回合耗时毫秒（turn/end） |
| `DSH_HOOK_STATUS` | Agent 状态（agent/status） |
| `DSH_HOOK_ERROR` | 错误文本（agent/error，以及 turn/end 出错时的失败详情） |
| `DSH_HOOK_CONTENT` | 事件内容快照：回合最后助手文本、工具结果文本、用户消息文本、回合触发消息文本（turn/start） |
| `DSH_HOOK_USAGE_INPUT_TOKENS` | 输入 token 总量（turn/end 为本回合、逐 step 聚合；usage/daily 为当日聚合） |
| `DSH_HOOK_USAGE_OUTPUT_TOKENS` | 输出 token 总量（同上） |
| `DSH_HOOK_USAGE_CACHE_READ_TOKENS` | 缓存读 token（有上报时，同上） |
| `DSH_HOOK_USAGE_CACHE_WRITE_TOKENS` | 缓存写 token（有上报时，同上） |
| `DSH_HOOK_USAGE_REASONING_TOKENS` | 思考 token（有上报时，同上） |
| `DSH_HOOK_RUNNING_SUBAGENTS` | 本会话下仍在运行的存活子代理数（turn/end；`0` = 无——让 hook 能区分「工作已交给后台子代理」与「回合真正结束」） |
| `DSH_HOOK_PARENT_SESSION_ID` | 父会话 id（子代理谱系；顶层会话无此变量） |
| `DSH_HOOK_SUBAGENT` | 会话为子代理时为 `1`，否则 `0` |
| `DSH_HOOK_DELEGATION_DEPTH` | 会话头中的委托深度（`0` = 顶层会话） |
| `DSH_HOOK_SESSION_CREATED_AT` | 会话创建时间，epoch 毫秒 |
| `DSH_HOOK_AGENT_PRESET` | 组合该会话 Agent 的预设 id（有值时） |
| `DSH_HOOK_APPROVAL_ID` | 审批审计 id（`approval/asked` 与 `approval/decided` 共用） |
| `DSH_HOOK_APPROVAL_OUTCOME` | 审批结果 outcome（`approval/decided`） |
| `DSH_HOOK_TOTAL_SUBAGENTS` | 已落定树中的子代理总数（`tree/settled`） |
| `DSH_HOOK_TREE_DURATION_MS` | 父回合结束 → 树落定的耗时（毫秒，`tree/settled`） |
| `DSH_HOOK_FAILED_HOOK` | 连续失败的 hook 身份摘要（`hook/failed`） |
| `DSH_HOOK_FAILURES` | 告警触发时的连续失败次数（`hook/failed`） |
| `DSH_HOOK_USAGE_DAY` | 报告覆盖的本地日历日 `YYYY-MM-DD`（`usage/daily`） |
| `DSH_HOOK_USAGE_TURNS` | 当日计入的回合数（`usage/daily`） |
| `DSH_HOOK_USAGE_SESSIONS` | 当日贡献用量的会话数（`usage/daily`） |
| `DSH_HOOK_TIMESTAMP` | ISO 时间戳 |

- `run` 里的 `{{变量}}` 占位符会从同一上下文替换，例如 `run: 'echo {{DSH_HOOK_SESSION_ID}} >> log.txt'`。
- 失败告警：fire-and-forget 的 hook 失败本来就是静默的，插件因此同时监视结果流——同一 hook 连续失败 `failedAlertThreshold` 次（`spawn-failed` / `exit-nonzero` / `timeout` / `send-failed`；一次逻辑执行的最终结果计一次，内部重试不另计）后发射合成事件 `hook/failed`，每条失败链只发一次；成功会清零计数并解除去抖。用普通 hook 接告警即可：

```yaml
config:
  failedAlertThreshold: 3   # 可选，默认 3
  hooks:
    - on: 'hook/failed'
      notify: { channel: 'desktop' }
    - on: 'turn/end'
      run: 'node my-hook.mjs'
```

- `turn/end` 的 hook 在运行中子代理计数解析完成后才派发，比其他事件晚一个异步跳——同会话紧随其后的事件（如下一轮 `turn/start`）可能先执行。

`DSH_HOOK_RUNNING_SUBAGENTS` 的典型用法：后台子代理还在运行时抑制回合结束通知，只在本会话回合真正落定时才通知。注意父会话只会收到一次 `turn/end`（此时计数 > 0）；「全部落定」的信号由最后一个子会话自己的 `turn/end`（计数为 `0`）送达：

```yaml
- on: 'turn/end'
  match: { runningSubagents: '^0$' }  # 正则要锚定：裸 '0' 也会匹配 '10'
  run: 'node examples/notify-webhook.mjs'
```

如果只想要「整棵树落定才通知一次」的简单模式，合成事件 `tree/settled` 帮你做了监视：插件跟踪回合结束时仍有运行中子代理的会话，树归零时对该会话发射 `tree/settled`：

```yaml
- on: 'tree/settled'
  notify: { channel: 'webhook', url: 'https://hooks.slack.com/services/…' }
```

已落定但闲置（idle）的 continuable 子代理不计入运行中，不会一直压住通知。落定监视是事件驱动且 best-effort 的：插件重启后监视集合丢失；重查失败会静默放弃该监视（不会补发迟到的通知）。

### usage/daily：跨日 token 日报

`turn/end` 只回答「这个回合花了多少」。要按天看成本，用合成事件 `usage/daily`：插件在内存里按**本地日历日**累计每个 `turn/end` 上报的 token（子代理会话的回合一并计入——同一个账号），日期翻篇后对下一个到达的事件发射一次日报，报告刚结束的那一天。检测纯事件驱动、无定时器、无定时任务。

```yaml
- on: 'usage/daily'
  match: { usageInputTokens: '>0' }     # 可选：跳过没有用量的日子
  run: 'node examples/log-usage.mjs'    # 或 notify: { channel: 'webhook', url: '…' }
```

`DSH_HOOK_USAGE_DAY` 是报告覆盖的日期（`YYYY-MM-DD`）；`DSH_HOOK_USAGE_TURNS` / `DSH_HOOK_USAGE_SESSIONS` 是当日计入的回合数与贡献会话数；token 明细沿用 `turn/end` 的 `DSH_HOOK_USAGE_*` 变量名（`usageInputTokens` / `usageOutputTokens` / `usageCacheReadTokens` / `usageCacheWriteTokens` / `usageReasoningTokens`），语义变为「该日聚合」。

三条边界（按设计，不是 bug）：

- **内存累计**：插件进程重启会丢掉进行中那一天的累计（重启后从新的一天、从零开始）；已发出的日报不受影响。
- **事件驱动而非定时**：一天的用量要等下一个事件到达才报告，所以跨夜后若一直没动静，日报会推迟到下一次有事件时补发；那一天从未有回合上报用量则不发射（空日报是噪声）。
- **零开销**：没有声明任何 `usage/daily` hook 时，插件完全不做累计与跨日检测。

`dsh-hooks dry-run usage/daily` 用「昨天」和非零 token 模拟一次日报，可先验证 match 与命令。

### match 数值比较

对数字字段（`turn`、`step`、`durationMs`、`toolDurationMs`、`usage*`、`runningSubagents`…）可以直接写数值比较，不用绕正则：

```yaml
- on: 'tool/result'
  match: { toolDurationMs: '>10000' }   # 字符串语法：> >= < <= =
  run: 'node examples/notify-slow-tool.mjs'

- on: 'tool/result'
  match:
    toolDurationMs: { gt: 10000, lt: 60000 }   # 对象语法：gt/gte/lt/lte/eq 可组合
  run: 'node examples/notify-slow-tool.mjs'
```

规则：

- 比较语义只对**数字字段**生效；字段是字符串时比较**永不匹配**（不会把字符串转数字强比）。
- 字符串语法以 `>`/`>=`/`<`/`<=`/`=` 开头且后跟数字才算比较（如 `'>10000'`）；其余字符串仍是普通正则。
- 字段缺失照旧视为不匹配。空对象 `{}` **永不匹配**（它没有声明任何条件；失败关闭比"写错过滤器反而匹配一切"安全）。

### 执行选项：enabled / cwd / maxConcurrent / debounceMs

每个 hook 都可以独立微调执行方式：

- **`enabled: false`**：停用该 hook 但保留配置。跳过是静默的——不记执行历史、不计入失败链（`hook/failed` 不会因停用的 hook 触发）。dry-run 会标出 `enabled: false（已停用）`。
- **`cwd: 'session'`**：在会话工作目录（agent 正在工作的项目目录）执行 `run`，方便 hook 脚本直接读写当前项目文件；`cwd` 也接受绝对路径。缺省在插件进程目录执行。
- **`maxConcurrent`**：并发进程上限。超过上限的触发被丢弃并记入执行历史（`skipped`，不触发失败告警）；一次逻辑执行（含其内部重试）始终占用一个名额。
- **`debounceMs`**：去抖窗口。高频事件（`step/end`、`tool/*`…）窗口内的多次触发合并为一次 **trailing** 执行，携带最新一次的上下文；被合并掉的触发完全静默，不会刷日志/历史。窗口结束后的新触发正常执行。

防 `step/end`/`tool/*` spawn 风暴的推荐组合：

```yaml
- on: 'step/end'
  run: 'node examples/log-step.mjs'
  debounceMs: 500       # 半秒内的连续步结束只跑一次
  maxConcurrent: 2      # 兜底：命令变慢时并发不超过 2
```

### 项目作用域（projects / projectHooks / 项目级 hooks 文件）

hooks 默认对整个 profile 生效。有两种按项目收窄的方式，且都不会让不受信任的仓库自动执行命令。

**1. 单条 hook 的 `projects` 字段**（profile 配置内的轻量作用域，适合少量项目规则）：

```yaml
- on: 'turn/end'
  when: 'completed'
  projects:
    - '~/work/myrepo'          # 纯目录：该目录及其任意子目录
    - '/srv/repos/*'           # glob：匹配完整 cwd（单层）
    - '/srv/repos/**'          # 递归，且包含 /srv/repos 自身
  run: 'node scripts/checkout-sync.mjs'
```

- 模式必须是绝对路径（或 `~` / `~/...`）；语法同 Node `path.matchesGlob`（`*`、`**`、`?`、`[...]`、`{a,b}`），Windows 下统一分隔符并忽略大小写。
- 只有会话上下文 `cwd` 命中任一模式时才会触发；其它项目的会话直接忽略该 hook。
- 显式空数组、相对路径、未闭合的 `[` / `{` 会在插件加载 / `dry-run` 加载配置时直接报错，不再静默失效。
- `dry-run` 用 `--cwd <dir>` 或 `--field cwd=<dir>` 模拟会话工作目录来验证范围；Web 设置页的 hooks 编辑器/状态列表只管理 profile 配置的 hooks（`projects` 会在描述中保留并可在高级选项编辑）。

**2. 项目级 hooks 文件 `<cwd>/.dsh/hooks.yml`**（按仓库分组配置，需显式信任）：

```yaml
# profile 的 cordis.patch.yml：显式信任列表；缺省/空 = 不加载任何项目文件
- id: dsh-hooks
  name: dsh-hooks
  config:
    projectHooks:
      - '~/work/myrepo'        # 只信任这些项目根（同样的绝对路径/glob 规则，纯目录含子目录）
      - '/srv/repos/**'
    hooks: []                  # profile 级 hooks 仍最先执行
```

```yaml
# <项目根>/.dsh/hooks.yml —— 顶层可以是数组，或 { hooks: [...] }
hooks:
  - on: 'turn/end'
    when: 'completed'
    run: 'node scripts/checkout-sync.mjs'
```

合并与容错规则：

- 仅当会话 `cwd` 命中 `projectHooks` 信任列表时才读取该目录下的 `.dsh/hooks.yml`；未列出的仓库即使带有该文件也完全不会读取或执行。
- 顺序：profile hooks 在前，项目文件 hooks 按文档顺序追加在后；历史记录中的 `hookIndex` 也按合并后的顺序编号（项目文件 hooks 接在 profile hooks 数量之后）。
- 缺失文件 = 空作用域；插件**从不创建** `.dsh` 目录或 hooks 文件。
- 项目文件走与 profile 配置相同的 schema 校验（事件、`when`、正则、通知渠道、数值选项、`projects`、`inject`），并额外要求每条 hook 必须且只能声明 `run` 或 `notify` 之一。受信任项目文件同样允许 `SessionStart` + `inject: true`（信任边界与命令权限相同）；非法 `inject` 声明（非 `SessionStart`、与 `notify` 共用、无 `run`、`debounceMs > 0`）会让整个项目文件被忽略。无效 YAML 或校验失败只禁用该项目的 hooks，profile hooks 照常运行，并在日志里按文件版本只告警一次。
- 文件按 mtime/size 缓存；修改项目文件后下一次事件自动生效，无需重启。
- 项目文件 hooks 不在 Web 设置页的 hooks 列表/编辑器中显示（编辑器只管理 profile 的 `cordis.patch.yml`），项目文件自身可手动编辑。
- 安全说明：这是有意默认关闭的信任边界——克隆/打开任意仓库本身不会执行任何项目文件里的命令；只有维护者在 profile 的 `projectHooks` 显式列出该项目根（或受控的 glob 范围）后才会加载。

### SessionStart 与上下文注入（inject）

`SessionStart` 在 Agent 创建 / 恢复时触发，与既有 `agent/created` 来自同一个宿主事件。`source` 直接透传宿主 `agent/created` payload 的 `startup` / `resume` / `clear` / `compact`；DSH 0.4.0-rc.1 实际只发出 `startup` 与 `resume`，其余取值已保留，未来宿主发出时无需改插件。子代理创建同样会触发 `SessionStart`；如只想在顶层会话注入，用 `match: { subagent: '^false$' }`（或用 `projects` / `match.cwd` 收窄项目）。会话血缘字段（`subagent`、`parentSessionId`、`delegationDepth`、`sessionCreatedAt`、`agentPreset`）与 `DSH_HOOK_*` 变量在 `SessionStart` 上照常可用。

未设置 `inject: true` 的 `SessionStart` hooks 与其他事件一样保持 fire-and-forget。只有显式的 `SessionStart` + `run` + `inject: true` 才进入注入流程：

```yaml
- on: 'SessionStart'
  match:
    source: '^(startup|resume)$'
    subagent: '^false$'
  inject: true
  timeoutMs: 5000
  run: 'node scripts/session-context.mjs'
```

- **配置约束**：`inject` 默认 `false`；只能用于 `SessionStart` 且必须与 `run` 搭配，不能与 `notify` 共用，也不能设置 `debounceMs > 0`。非法声明会在插件加载 / `dry-run` 加载配置 / 项目文件校验 / Web 设置页保存时明确报错。受信任的项目级 `.dsh/hooks.yml` 同样允许 `inject: true`；未受信任的项目文件不会加载。
- **等待与合并**：存在匹配的 `inject: true` hook 时，插件在 `agent/created` 的串行监听器里按合并后的运行时顺序（profile hooks 在前，受信任项目文件 hooks 在后）**依次等待**每个 hook 结束，只收集退出码为 `0` 且去掉首尾空白后非空的 stdout，最后合并为**一条**消息通过 `agent.inject(message)` 注入。消息正文按 hook 顺序加标题：`[dsh-hooks SessionStart hook #N]` 换行后接该 hook 的 stdout，多个块之间空一行；`#N` 与合并运行时列表 / 历史 `hookIndex` 编号一致。没有任何有效输出时不注入。
- **消息形状**：`{ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'dsh-hooks', form: 'notice', summary } }`（构建后冻结）；`summary` 形如 `SessionStart hook output (2 hooks)`。插件按 DSH `createUserMessage` 的形状自行构造消息，不新增 `dsh-llm` 运行时依赖；运行时探测 `agent.inject`，宿主不提供时只告警并跳过，不影响会话创建。
- **不唤醒空闲 Agent**：使用 `agent.inject()`（不是 `followup()`）——消息进入 DSH 的 next-step 待处理队列，不会自行开启新回合；下一次被 `followup` / `steer` 唤醒并接纳 step 时进入模型上下文。通常首个被接纳 step 的 user-role 批次顺序为：**SessionStart 注入上下文 → 用户 prompt → AGENTS.md 基线 → runtime context**（AGENTS.md 在首个 pre-step 才读取，因此 hook 在创建阶段完成的 checkout 更新可被新会话直接读到）。注入是会话 inbox 里的持久待处理消息：宿主取消且未保留 inbox 时可能丢弃，恢复会话时未消费的注入也可能仍在队列；插件不做跨 `SessionStart` 去重，遵循宿主 inbox 语义。
- **输出上限与失败语义（fail-open）**：每个 inject hook 的 stdout 单独按 UTF-8 字节截断到 16 KiB（在字符边界截断），超限时追加 `…[dsh-hooks] output truncated to 16384 bytes` 标记；`timeoutMs` 默认 10s，超时终止进程树；`retries` 等既有执行选项照常生效。spawn 失败、超时、非零退出、空输出、`agent.inject()` 不可用或抛错都只记录告警/历史，**绝不注入失败输出，也绝不 reject、不阻断 Agent 会话创建**（失败历史/告警仍按普通运行记录）。
- **取消与卸载**：等待期间尊重宿主 `agent/created` 的 `payload.signal`（初始化被取消）以及插件卸载/重载，立即中止子进程并放弃注入（历史记 `skipped`），监听器正常 resolve。
- **安全**：开启 `inject` 后 hook 的 stdout 会成为模型可见的 user-role 上下文，是 prompt injection 面；只配置你信任的脚本，尤其注意受信任项目级 `.dsh/hooks.yml` 里的 `inject`。stdout 会进入会话记录/模型上下文，不要输出 secret；16 KiB 上限按单个 hook 计。`inject: true` 会在 Agent 创建时阻塞直到该 hook 完成，请保持命令快速并显式设置较短的 `timeoutMs`。
- **验证方式**：`dsh-hooks dry-run SessionStart --field source=resume` 默认以 `source=startup` 和会话血缘字段模拟；`--execute` 会等待 inject 命令结束并打印带上限的 stdout 预览，但明确提示没有 live agent 会话、不会真正注入模型。Web 设置页「手动测试」的「执行」会真实运行 hook，同样没有 live agent 会话，不会注入。真实注入只在 DSH 创建/恢复 Agent 时发生。Web 编辑器在事件为 `SessionStart` 且动作为 `run` 时，于「高级选项」提供 `inject` 开关并在保存前校验约束，hook 列表显示「注入」徽章。

### turn/start 的触发内容

会话日志先记录 `turn/start`、后记录该回合的 `user/message`，所以回合开始那一刻还读不到触发文本。插件因此把 `turn/start` 的派发**延迟到本回合首条直接用户消息分类后**，把消息文本注入 `DSH_HOOK_CONTENT`（截断 2000 字符）：

```yaml
- on: 'turn/start'
  match: { content: '部署|发版' }   # 只关心包含关键词的回合
  notify: { channel: 'desktop' }
```

时序说明：

- 有 `turn/start` hook 时才启用延迟；没有的话派发保持原样（立即执行，无内容）。
- 注入文本只认 `source.kind === 'user'` 的直接用户消息；系统注入（agent/plugin 来源）不会完成派发。
- 回合内没有直接用户消息（如目标续跑回合）时，`turn/start` 在 `turn/end` 时**不带内容**派发；新回合开始会先冲掉上一个未认领的 `turn/start`。
- 直接用户回合中，延迟通常只有几毫秒（`user/message` 紧随 `turn/start`），先于任何步骤/工具事件。

## 通用 webhook 示例

除了飞书，`examples/notify-webhook.mjs` 把完整 hook 上下文作为一份 JSON POST 到任意 HTTP 端点——Slack 入站 webhook、Discord、企业微信/钉钉自定义机器人、ntfy、Bark、n8n 都能接：

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    hooks:
      - on: 'turn/end'
        when: 'completed'
        run: 'node examples/notify-webhook.mjs --url https://hooks.slack.com/services/…'
      - on: 'tool/result'        # 工具连续失败时告警
        run: 'node examples/notify-webhook.mjs --slack'
```

URL 也可放在 dsh 进程环境的 `DSH_HOOKS_WEBHOOK_URL`（不要写进配置文件）。`--slack` 把 payload 换成一行摘要的 `{ text }` 格式；`--timeout <ms>` 控制超时（默认 10000，传输失败自动重试一次）。

## 执行历史

每次 hook 触发都会记入内存环形缓冲（默认 500 条），并 best-effort 追加到 `~/.dsh/dsh-hooks/history.jsonl`（权限 0600）——供未来 UI 与调试使用。环形缓冲在启动时从 JSONL 尾部回填（只读最新一段，不整文件读入），Web 面板每次读取时增量同步磁盘上新增的记录（包括其他 dsh 进程的追加，如任务看板 Host），因此重启后历史不会消失。文件超过 2 MB 会被原子压缩，只保留最新一段（保留量取 `tailBytes` 与 `maxBytes` 的较小者）。唯一的并发缺口：若另一进程的追加恰好落在本进程「同步」与「写入」之间的窗口内，游标无法由长度差推导，此时会从文件尾部重建缓冲（尾部窗口远大于环形容量，所以可见记录不会减少）。记录不含 secret（环境变量从不入记录）：

```yaml
- id: dsh-hooks
  name: dsh-hooks
  config:
    history:
      enabled: true        # 可选：持久化到磁盘（默认 true）
      max: 500             # 可选：内存环形缓冲条数
      # path: '…'          # 可选：自定义 JSONL 路径（默认 ~/.dsh/dsh-hooks/history.jsonl）
    hooks: […]
```

每条记录：时间戳、kind（run/notify）、事件、命令、会话、结果（spawned / exit-0 / exit-nonzero / timeout / skipped / sent / send-failed…）、退出码、耗时、stderr 尾部；新记录的 `hookIndex` 标明它由配置里的第几个 hook 产生（旧记录没有该字段）。写盘失败静默吞掉，绝不阻塞 hook。

终端里想边跑边看，用 `tail`（Ctrl+C 退出）：

```sh
dsh-hooks tail                                  # 回放最近 10 条，然后实时跟进
dsh-hooks tail --event turn/end --outcome exit-nonzero   # 只看失败的回合结束
dsh-hooks tail --hook notify-feishu --n 50 --json         # 50 条起，输出原始 JSONL 供 jq
dsh-hooks tail --interval 2000 --file D:/tmp/history.jsonl   # 轮询间隔（默认 500ms）与自定义文件
```

`tail` 的 JSONL 路径取自 profile 配置的 `history.path`（可用 `--file <path>` 直接指定；未配置或配置读不出来时回落到默认路径，不会因为配置文件半途改动而报错）。它只读新增字节、容忍半行（等换行再输出）、文件被截断/轮转时自动从 0 重新跟进；`--interval <ms>` 控制轮询间隔（默认 500）。

## dry-run：验证配置

配置完先用 `dry-run` 模拟事件，看哪些 hook 会触发、哪些被过滤：

```sh
dsh-hooks dry-run turn/end --reason completed --profile web
# ✅ [1] [turn/end when=completed] run: node notify-feishu.mjs
# ⏭ [2] [turn/end when=error] run: … —— when 不匹配（期望 error，实际 completed）
# ⏭ [3] [tool/call] run: … —— 事件不匹配（tool/call ≠ turn/end）
# 共 1 个 hook 会触发。加 --execute 实际执行（真实副作用！）

dsh-hooks dry-run tool/call --tool ssh_exec --execute   # 端到端真跑匹配的 hook
dsh-hooks dry-run SessionStart --field source=resume --field subagent=false   # 模拟恢复会话
```

`--execute` 会**等到匹配的 hook 子进程结束再退出**，并在报告里打印每个 hook 的真实结果（`↳ … —— exit-0 · 退出码 0 · 998ms`，非零退出、超时、spawn 失败同样如实打印，stderr 超长会截断）；等待上限 60 秒，超时会提示仍在运行的 hook 数。这样它可以直接当「通知是否真的送达」的回归工具——如果只想知道会不会触发，不要加 `--execute`。`SessionStart` 的 `inject: true` hook 在 `--execute` 下同样会等待并展示带上限的 stdout 预览，但 dry-run 没有 live agent 会话，报告会明确提示「仅预览，未注入模型上下文」。

**模拟上下文字段**：数字、字符串、布尔三类已文档化的上下文都可以给定值，用来验证对应的 `match`：

```sh
dsh-hooks dry-run turn/end --running-subagents 3
dsh-hooks dry-run turn/end --duration-ms 1250 --usage-input 120000 --usage-output 45000
dsh-hooks dry-run tool/result --tool-duration-ms 15000
dsh-hooks dry-run usage/daily --field usageCacheReadTokens=90000   # 通用写法：--field <名>=<值>
dsh-hooks dry-run user/message --field subagent=true --field parentSessionId=parent-1 \
  --field agentPreset=standard --field source=agent
dsh-hooks dry-run SessionStart --field source=resume --field subagent=true
```

可模拟字段：

- 数字：`turn`、`step`、`delegationDepth`、`sessionCreatedAt`、`durationMs`、`toolDurationMs`、`runningSubagents`、`totalSubagents`、`treeDurationMs`、`usageTurns`、`usageSessions`、`usageInputTokens`、`usageOutputTokens`、`usageCacheReadTokens`、`usageCacheWriteTokens`、`usageReasoningTokens`
- 字符串：`parentSessionId`、`agentPreset`、`source`
- 布尔：`subagent`（`true` / `false`）

非白名单字段或类型不符的值不会被静默丢弃——报告里会列出「已忽略无法模拟的字段」（数字必须是有限数值，字符串必须是字符串，布尔只接受布尔值或 CLI 字面量 `true`/`false`）。

模拟上下文与运行时保持一致：`turn/end` 一定带 `runningSubagents`（默认 0），所以 README 推荐的 `match: { runningSubagents: '^0$' }` 在 dry-run 里也能命中；带会话头的事件（`turn/*`、`step/end`、`tool/*`、`user/message`、`session/title`、`approval/*`、`session/created|disposed`、`SessionStart`、`tree/settled`）默认带顶层会话的 `subagent=false`、`delegationDepth=0`、`sessionCreatedAt`（当前时间），`parentSessionId` / `agentPreset` 默认缺省，可用 `--field` 覆盖来模拟子代理血缘；`user/message` 默认 `source=user`，`session/title` 默认 `source=fallback`，`SessionStart` 默认 `source=startup`（`--field source=resume` 等可覆盖）；`usage/daily` 带「昨天」与非零 token 明细；`hook/failed`、`usage/daily` 与 `agent/*` 不伪造会话头字段（这些事件的真实上下文本来就不带）。`cwd` 默认是当前进程目录，可用 `dsh-hooks dry-run user/message --cwd /path/to/repo` 或 `--field cwd=/path/to/repo` 覆盖（也是 `fields.cwd` / TESTER API 的字符串字段），用来验证 hook 的 `projects` 作用域。

`dry-run` 直接读 profile 的 `cordis.patch.yml`（`id: dsh-hooks` 配置块），配置校验（非法正则等）会在这一步报错。

## Web GUI

安装后，dsh web 的设置面板里会出现「Hooks 设置」分区（英文界面为「Hooks」；与「通用」「插件」平级）；dsh 0.2.2-rc.4 起
插件页也会显示同一个分区（在那里关闭只回到打开前的视图，不会退出设置）。面板文案已本地化（简体中文 / English），
通过 DSH 客户端 locale 服务注册 `dshHooks` 词典并跟随设置里的语言偏好实时切换；其他内置语言回退英文。

- **状态徽章**：插件版本、运行中的 profile、hook 数、历史条数，以及运行诊断（正在执行的 hook 数、失败数——失败徽章可点击，直接打开只看失败的执行历史）
- **profile 选择器**：卡片顶部的下拉框（只列出已有的 profile，运行中的标为「（运行中）」并优先排序），决定编辑器 / 飞书连接 / 保存写到哪个 profile；选择与运行中不同时会提示「只改目标 profile」
- **手动测试**（默认折叠，展开状态记忆于 localStorage）：选事件（19 类）+ reason/tool（reason 下拉给出 `turn/end` 的常见取值）并可在「模拟数字字段」里填入 `runningSubagents` / `durationMs` / usage 输入输出等数值上下文；会话类事件默认带顶层会话的 `subagent=false`、`delegationDepth=0`、`sessionCreatedAt`（`user/message` / `session/title` / `SessionStart` 还带默认 `source`），所以 `match: { subagent: '^false$' }` 这类过滤无需手动填值即可命中，子代理血缘可在接口 `fields` 里覆盖；「模拟」看逐 hook 匹配报告，「执行」真实触发（会二次确认）；切换输入自动清空旧结果，请求失败会就地显示错误。手动测试没有 live agent 会话：`SessionStart` 的 `inject: true` hook 只执行命令，不会真正注入模型上下文
- **通知渠道测试**（默认折叠）：向 webhook（可选 Slack 摘要）/ desktop / feishu 渠道发一条测试通知，显示发送内容预览；已连接飞书时渠道默认选中 feishu
- **飞书通知**：网页内扫码连接飞书——显示二维码（含有效期倒计时、可取消），扫码后自动创建应用、写入凭据与 hook 配置；已连接后显示应用摘要，可一键发送测试卡片、调整卡片截断长度（50–5000 字符，默认 300，带正文预览）、重新扫码换绑或断开连接（内联确认，可勾选一并移除飞书 hooks）。飞书凭据在 `DSH_HOME` 里全 profile 共享，而 hooks 是 profile 级的，所以**已连接但当前 profile 没有任何飞书 hook**时会显示警告，并可**追加**缺少的常用 5 条 hook（保留已有 hook）；状态刷新失败时不会退化成「未连接」表单，避免误触重新扫码覆盖凭据
- **当前 hooks**：只读清单（事件/when/match/run/notify + 超时重试参数，`inject: true` 显示「注入」徽章），一键「复制 YAML」或「历史」（跳到该 hook 的执行记录）；点「编辑」进入表单编辑器，增删改 hook 后写回 `cordis.patch.yml`（自动备份原文件、写前校验正则与 run/notify 二选一，保存即热加载）。高频参数收进每条 hook 的「高级选项」，默认只露出事件 / when / 动作；`SessionStart` + `run` 的 `inject` 开关也在「高级选项」里（仅 `SessionStart` + `run` 允许，保存前校验）。每个 hook 的「动作」下拉可选 `执行命令（run）`、`通知 webhook`、`通知 desktop` 或 `通知 feishu`（用扫码写入的凭据，不需要脚本）
- **执行历史时间线**：位于分区底部、**默认折叠**（展开状态记忆于 localStorage），只在展开时拉取并 5 秒刷新（折叠时不请求 200 条）。展开后可按**事件 / 结果 / 会话 / 只看失败**过滤，也可从某条 hook 的「历史」按钮带入 `hook #N` 过滤（条件同样记忆在 localStorage，附「显示 N / 共 M 条」计数与「清空过滤」）；每条记录显示时间（跨天带日期）、hook 编号、耗时、退出码，长错误可展开，并可把当前视图**导出为 JSONL**（与磁盘上的 `history.jsonl` 同格式，文件名带本地时间戳）——面板一次拉取最近 200 条，过滤在浏览器侧完成

CLI/headless 环境完全不受影响：浏览器半只在 web 加载，核心零 UI 运行时依赖。

## Web profile HTTP 路由

web profile 里（存在共享 webServer 服务时）dsh-hooks 自动注册 `/dsh-hooks/*` 路由，默认仅允许本地回环地址，可通过下述环境变量调整——CLI/headless 环境完全无感：

| 路由 | 方法 | 用途 |
| --- | --- | --- |
| `/dsh-hooks/status` | GET | 插件版本、**运行中的 profile**、**已有 profile 列表**、hook 数、历史条数、**当前 hooks 清单**与运行统计 |
| `/dsh-hooks/history?n=50` | GET | 最近 N 条执行历史（JSON envelope） |
| `/dsh-hooks/test` | POST | 模拟事件评估：`{"event":"tool/call","tool":"ssh_exec","execute":false}` 返回逐 hook 匹配报告；可用 `fields` 覆盖数字 / 字符串 / 布尔上下文（`{"event":"turn/end","fields":{"runningSubagents":2}}`、`{"event":"user/message","fields":{"subagent":true,"parentSessionId":"parent-1","agentPreset":"standard","source":"agent"}}`，未知字段或类型不符返回 400）；`execute: true` 真跑匹配的 hook |
| `/dsh-hooks/notify/test` | POST | 向指定渠道发测试通知：`{"channel":"webhook","url":…,"slack":true}`、`{"channel":"desktop"}` 或 `{"channel":"feishu"}`（用扫码写入的凭据），返回发送内容预览 |
| `/dsh-hooks/hooks/save` | POST | 保存 hook 列表：`{"profile":"web","hooks":[…]}`——校验（事件/when/正则/run-notify 二选一）后写回 cordis.patch.yml，自动备份原文件 |
| `/dsh-hooks/feishu/status` | GET | 飞书连接摘要（app id / 目标均已打码，绝不返回 secret）+ 扫码会话快照 + 截断长度 + 正文预览 |
| `/dsh-hooks/feishu/setup` | POST | 启动扫码会话：`{"profile":"web","resultMaxChars":800}`，返回二维码 URL / PNG data URL / 有效期；进行中时再次请求返回 409 |
| `/dsh-hooks/feishu/cancel` | POST | 取消进行中的扫码会话（中止 registerApp 等待） |
| `/dsh-hooks/feishu/config` | POST | 更新卡片截断长度：`{"resultMaxChars":800}`（50–5000），即时生效，保留凭据 |
| `/dsh-hooks/feishu/test` | POST | 用已存凭据发送测试卡片 |
| `/dsh-hooks/feishu/disconnect` | POST | 断开连接：删除凭据文件，`removeHooks: true` 时一并移除 patch 里的飞书通知 hooks（旧的 `run: …notify-feishu.mjs` 形式与内置通道形式都会移除，带备份） |

所有访问模式下，POST 仍必须使用 `application/json`（防跨站表单 CSRF），且每个请求的 `Host`/`Origin` 主机名都要可信（见下方 [Host / Origin 限制](#配置-host--origin-限制防-dns-rebinding)）。同时 web profile 下会向 agent 注入一段 systemPrompt 公告，说明插件存在与协作方式。

### 配置 HTTP 来源 IP 限制

在**运行 `dsh web` 的进程环境**中设置 `DSH_HOOKS_ALLOWED_IPS`。这不是 `cordis.patch.yml` 的配置字段，不需要修改 hooks 配置。

| 环境变量值 | 行为 |
| --- | --- |
| 未设置、空字符串或只有空白 | 仅允许 `127.0.0.1`、`::1`、`::ffff:127.0.0.1`，保持默认行为 |
| `*` | 不限制来源 IP |
| `192.168.1.100,10.0.0.2` | 只允许逗号分隔列表中的 IP |

变量值首尾空白会被去除。`local`、`all` 不是特殊值；除空值和单独的 `*` 外，其他值都作为 IP 列表匹配。白名单模式**不会额外放行本地连接**，如需保留本地访问，请显式加入 `127.0.0.1,::1`。

匹配时会忽略每项首尾空白、字母大小写及 `::ffff:` 前缀，例如 `192.168.1.100` 可以匹配 `::ffff:192.168.1.100`。不支持域名、端口、CIDR 网段或列表内通配符；无效条目不会自动回退到仅本地或不限制模式。IPv6 采用上述规则处理后的字符串比较，不会统一展开/压缩写法，请使用与服务端所见地址一致的写法。

#### 配置 Host / Origin 限制（防 DNS rebinding）

`DSH_HOOKS_ALLOWED_IPS` 只看 TCP 对端地址，挡不住 DNS rebinding：恶意页面把某个域名解析到 `127.0.0.1` 后，浏览器按「同源」发请求，对端确实是本地地址。因此 `/dsh-hooks/*` 还会校验 `Host`（以及存在时的 `Origin`）主机名，不通过一律 403：

| 情况 | 行为 |
| --- | --- |
| `Host` 是 `localhost` / `127.0.0.1` / `[::1]`（可带端口） | 放行 |
| `Host` 是其他主机名 | 拒绝，除非列在 `DSH_HOOKS_ALLOWED_HOSTS` 中 |
| 请求没有 `Host` 头 | 放行 —— 浏览器一定会带 `Host`，缺失只出现在本机的非浏览器调用 |
| `Origin` 存在且其主机名不被信任 | 拒绝 |

**经隧道 / 反向代理访问时**（例如 `https://dsh.peterbon.top`）代理是从本地回环连进来的，但会转发公网主机名，所以要在 `dsh web` 的进程环境里额外设置 `DSH_HOOKS_ALLOWED_HOSTS`，否则面板会被 403：

| 环境变量值 | 行为 |
| --- | --- |
| 未设置、空字符串 | 只信任回环主机名 |
| `dsh.peterbon.top` | 额外信任该主机名（逗号分隔可列多个；只比对主机名，不含端口） |
| `*` | 不做主机名校验（请先确保外部访问控制可靠） |

#### 直接启动

PowerShell：选择一种设置，在**同一终端**启动服务。

```powershell
# 仅本地（不设置该变量也可以）
$env:DSH_HOOKS_ALLOWED_IPS = ''

# 或：允许指定客户端，并保留本地访问
# $env:DSH_HOOKS_ALLOWED_IPS = '192.168.1.100,127.0.0.1,::1'

# 或：不限制来源 IP（请先确保外部访问控制可靠）
# $env:DSH_HOOKS_ALLOWED_IPS = '*'

dsh web
```

Linux/macOS shell：以下命令三选一。

```sh
DSH_HOOKS_ALLOWED_IPS='' dsh web
DSH_HOOKS_ALLOWED_IPS='192.168.1.100,127.0.0.1,::1' dsh web
DSH_HOOKS_ALLOWED_IPS='*' dsh web
```

修改终端或服务管理器中的环境变量后，需要重新启动对应的 `dsh web` 进程；已运行的进程不会自动继承新值。单独把变量写入 `.env` 不代表已经传入进程，需要由启动器或容器配置明确加载。

#### Docker Compose

将变量加入**实际运行 DSH 的服务**的 `environment`，保留原有镜像、端口、卷等配置。以下 `dsh` 为示例服务名，请替换成自己的服务名：

```yaml
services:
  dsh:
    environment:
      DSH_HOOKS_ALLOWED_IPS: "192.168.1.100,127.0.0.1,::1"
      # 仅本地用 ""；不限制用 "*"（星号必须加引号）
```

修改后重新创建该服务的容器以应用新环境变量，例如 `docker compose up -d --force-recreate dsh`；仅重启已有容器不会更新容器环境配置。若使用 Compose 的 `.env` 文件，也需要在服务中通过 `environment` 引用变量或通过 `env_file` 传入。

#### 代理、安全与验证

- 检查的是 `req.socket.remoteAddress`，不读取 `X-Forwarded-For`、`X-Real-IP` 或 `Forwarded`。Docker/NAT/反向代理下，该地址可能是网关或代理 IP，而不是浏览器所在机器的 IP。
- 放行代理 IP 会放行经该代理转发的所有客户端；本机代理也可能将外部请求转发为回环连接。因此，代理后的客户端限制应在代理层执行。“仅本地”指服务端（或容器内）的回环连接，不等于只允许本机浏览器。
- `*` 会放开读取历史、修改配置、执行 hook 等敏感接口的来源 IP 限制；IP 白名单不是身份认证，请用可信网络或外部认证保护这些接口，不要直接暴露到不可信网络。
- 此变量只影响 `/dsh-hooks/*`，不会改变服务监听地址、端口、防火墙规则或其他插件的权限。

可从允许及不允许的客户端分别请求 `GET /dsh-hooks/status`（主机和端口替换为实际地址）。通过本插件的检查时返回正常状态 JSON；被本插件拒绝时返回 HTTP 403：

```json
{"ok":false,"error":{"code":"forbidden","message":"IP not allowed"}}
```

若白名单配置后仍收到该错误，先确认变量已传入实际服务进程，再检查服务端看到的是客户端 IP 还是代理/网关 IP。若连接超时或被拒绝连接，则还需检查监听地址、端口映射和网络规则。

## 飞书通知示例

两种接入方式任选：**Web GUI 扫码**（推荐，无需终端）或 **setup CLI**——扫码自动创建飞书应用，凭据写入 `~/.dsh/dsh-hooks/feishu-config.json`，并把这 5 条 hook 直接写成**内置通道**。

```yaml
# 扫码/CLI 流程写入的形态：凭据来自扫码结果（或 DSH_HOOKS_FEISHU_* 环境变量），不需要任何脚本
- on: 'turn/end'
  when: completed
  notify: { channel: 'feishu' }

# 脚本方式：留给手动配置/需要在插件之外复用的场景（见下方「方式三」）
- on: 'turn/end'
  when: completed
  run: node "examples/notify-feishu.mjs"
```

内置通道与脚本走**同一条渲染管线**（同一份卡片呈现、同一份凭据解析、同样的截断长度设置），区别只是前者在插件进程内直接发送、少一份脚本副本。卡片正文会自动去掉 markdown 图片、只保留 `🖼 alt` 文字——飞书卡片的图片必须是先用 `im/v1/images` 上传换来的 `img_key`，本地路径或 URL 都会让整张卡片被拒收（400 / 200570）。升级提示：0.14.3 及更早的扫码流程会写 `run: node "~/.dsh/dsh-hooks/notify-feishu.mjs"` 与一份脚本副本，要迁移只需把 hook 换成 `notify: { channel: 'feishu' }`（`--approval` 参数本就是空操作，可直接去掉），之后那份拷贝即可删除。注意内置通道不适用 `timeoutMs`（脚本同样不适用）；重试语义与 webhook 一致：传输失败、5xx、408/429 会重试，配置缺失与 4xx 拒收（例如卡片内容非法）不重试。

### 方式一：Web GUI 扫码

打开 dsh web 设置 → 「Hooks」分区 → 「飞书通知」，在顶部选择 profile（默认运行中的 profile）点「扫码连接飞书」：

1. 面板内显示飞书授权二维码（含有效期倒计时）
2. 用飞书扫码，自动创建名为「DSH 通知机器人」的应用（仅 `im:message:send_as_bot` 权限），扫码者本人为通知接收人
3. 连接完成后显示应用摘要，可「发送测试卡片」验证、直接修改卡片截断长度（50–5000 字符，默认 300，即时生效），「重新连接」可换绑新应用
4. 配置写入即可生效（支持热加载的 profile 无需重启）

### 方式二：setup CLI

```sh
dsh-hooks feishu-setup                 # 默认 profile：web
dsh-hooks feishu-setup --profile work  # 指定其他 profile
dsh-hooks feishu-test                  # 用已存凭据发送测试卡片验证
```

`feishu-setup` 会打印二维码（并在浏览器中打开），等你用飞书扫码后，自动创建名为「DSH 通知机器人」的应用（带消息发送权限）。

两种方式写入的文件相同：

| 文件 | 用途 |
| --- | --- |
| `~/.dsh/dsh-hooks/feishu-config.json` | app id/secret 与你的 open_id（通知目标），权限 0600，严禁提交；`result_max_chars` 控制卡片内容截断长度（默认 300，可在 Web GUI 中修改） |
| `~/.dsh/dsh-hooks/notify-feishu.mjs` | 历史遗留：0.14.3 及更早的扫码流程会写入这份脚本副本；现在扫码直接写内置通道，不再生成。若存在且仍被 hook 引用则继续可用 |
| `~/.dsh/profiles/<profile>/cordis.patch.yml` | dsh-hooks 配置块：`turn/end`（completed/error/aborted）+ `approval/asked` + `agent/error` 卡片 hook |

完成后即可收到卡片通知（回合结束、请求审批、agent 出错）；hooks 走 profile patch 热加载，无需重启 `dsh web`（没有热加载的 profile 才需要）。

![飞书卡片示例](assets/screenshot-1.jpg)

### 方式三：手动配置

不想装脚本、只想手写配置：直接在环境里提供 `DSH_HOOKS_FEISHU_APP_ID` / `DSH_HOOKS_FEISHU_APP_SECRET` / `DSH_HOOKS_FEISHU_TO`（绝不能写进配置文件），然后声明**内置通道**：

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

想自己接线（独立脚本，可在插件之外复用）：见 [`examples/notify-feishu.mjs`](examples/notify-feishu.mjs)——零依赖脚本，通过飞书**应用 API**（不需要群自定义机器人）发送回合完成 / 审批通知。配置示例：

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

两种写法读同一份凭据、走同一条渲染管线；扫码流程写入的是内置通道（不需要脚本），脚本方式便于在插件之外复用（例如别的自动化直接调用）。

## 安全

Hook 会以 dsh 进程的权限执行任意命令，只配置你信任的命令。Secret 放环境变量或 dsh 凭据存储——永远不要写进 `cordis.patch.yml`。开启 `SessionStart` 的 `inject: true` 后，hook 的 stdout 会作为模型可见的 user-role 上下文进入会话，是 prompt injection 面：只允许你信任的 profile 配置与显式信任的项目文件使用 `inject`，不要从不可信来源生成注入内容，也不要在 stdout 输出密钥。

## 设计

遵循 dsh 插件约定：`dsh.bundle.patch` 挂载插件行；插件监听持久 `session/event` firehose 与 agent 生命周期事件；发射是不可逆副作用，补偿而非阻塞（失败仅警告、绝不阻塞 agent 循环；默认不重试，只有显式配置 `retries` 才对非零退出重试）。唯一会等待的路径是显式 opt-in 的 `SessionStart` + `inject: true`（在 Agent 创建时串行等待，但同样 fail-open，失败绝不阻断创建）。

## 开发

```sh
pnpm install
pnpm run check     # typecheck + test + build
```

发布与 CI 运维（Trusted Publishing、安全扫描、踩坑记录）：见 [docs/RELEASING.md](docs/RELEASING.md)。

## License

MIT
