import Schema from '@deepseek-ai/schemastery';
/** Hookable event kinds. v1 is emit-only: no waterfall/interception events. */
export const HOOK_EVENTS = [
    'turn/start',
    'turn/end',
    'tree/settled',
    'step/end',
    'tool/call',
    'tool/result',
    'user/message',
    'approval/asked',
    'approval/decided',
    'session/title',
    'session/created',
    'session/disposed',
    'agent/created',
    'agent/disposed',
    'agent/error',
    'agent/status',
    'hook/failed',
    'usage/daily',
    'SessionStart',
];
/**
 * Validate the opt-in model-context injection switch. Returns a user-facing
 * error message, or null when the hook is valid (or `inject` is not enabled).
 */
export function validateHookInject(hook, label) {
    if (hook.inject === undefined || hook.inject === false)
        return null;
    if (typeof hook.inject !== 'boolean')
        return `${label}：inject 必须是布尔值`;
    if (hook.on !== 'SessionStart')
        return `${label}：inject 只支持 SessionStart 事件`;
    if (hook.notify !== undefined && hook.notify !== null) {
        return `${label}：inject 只能与 run 一起使用，不能用于 notify`;
    }
    if (typeof hook.run !== 'string' || hook.run.trim() === '') {
        return `${label}：inject: true 需要同时声明 run 命令`;
    }
    if (hook.debounceMs !== undefined && hook.debounceMs > 0) {
        return `${label}：inject: true 不支持 debounceMs`;
    }
    return null;
}
/** `turn/end` reason kinds (from @deepseek-ai/dsh-session TurnEndReasonMap). */
export const TURN_END_REASONS = [
    'completed',
    'error',
    'aborted',
    'blocked',
    'max-tokens',
    'interrupted',
    // Added by dsh 0.2: only fork-seed construction carries this marker (the
    // agent loop never emits it), so a `when: forked` hook fires only while
    // replaying a fork seed.
    'forked',
];
// Explicit structural annotation: the inferred Schema type names the
// cosmokit transitive dependency, which is not portable across pnpm
// installations. Annotating with the schemastery callable shape keeps the
// declaration self-contained.
export const Config = Schema.object({
    hooks: Schema.array(Schema.object({
        on: Schema.union([...HOOK_EVENTS]).description('触发事件：turn/start | turn/end | tree/settled | step/end | tool/call | tool/result | user/message | approval/asked | approval/decided | session/title | session/created | session/disposed | agent/created | agent/disposed | agent/error | agent/status | hook/failed | usage/daily | SessionStart'),
        when: Schema.union([...TURN_END_REASONS]).description('可选过滤：对 turn/end 匹配结束原因（completed/error/aborted/blocked/max-tokens/interrupted/forked；forked 仅重放 fork seed 时出现）；其他事件忽略该字段'),
        match: Schema.dict(Schema.union([
            Schema.regExp(),
            Schema.object({
                gt: Schema.number(),
                gte: Schema.number(),
                lt: Schema.number(),
                lte: Schema.number(),
                eq: Schema.number(),
            }).description('数值比较（可组合，全部满足才匹配；要求上下文字段为数字）'),
        ])).description('可选通用过滤：字段 → 正则或数值比较，全部匹配才触发。正则匹配字段的字符串表示；数值比较支持对象语法 { gt: 10000 } 或字符串语法 \'>10000\'（gt/gte/lt/lte/eq），只对数字字段生效，非数字字段永不匹配。字段为上下文键（tool/sessionName/sessionId/error/source/cwd/content/reason/turn/durationMs/runningSubagents/…），上下文中不存在的字段视为不匹配'),
        projects: Schema.array(Schema.string()).default(undefined).description('可选项目作用域：绝对路径 glob 列表（支持 ~/...；纯目录路径同时匹配其子目录）。仅当会话工作目录 cwd 命中任一模式时触发；不写 = 适用于所有项目，空数组或非法模式会在加载时明确报错'),
        run: Schema.string().description('触发时通过系统 shell 执行的命令（与 notify 二选一）'),
        inject: Schema.boolean()
            .default(false)
            .description('可选（仅 SessionStart + run）：true 时等待命令结束，把 stdout 合并为一条待处理上下文注入会话（agent.inject，在下一次被接纳的 step 进入模型）；默认 false 保持 fire-and-forget；失败/超时/空输出不阻断会话创建且不注入'),
        notify: Schema.union([
            Schema.object({
                channel: Schema.union(['webhook', 'desktop', 'feishu'])
                    .required()
                    .description('通知渠道：webhook 发 HTTP JSON；desktop 发系统桌面通知；feishu 用扫码流程写入的凭据（或 DSH_HOOKS_FEISHU_* 环境变量）直接发飞书卡片，无需外部脚本'),
                url: Schema.string().description('webhook 渠道的目标 URL（缺省时用环境变量 DSH_HOOKS_WEBHOOK_URL）'),
                slack: Schema.boolean().default(false).description('webhook 渠道：改为发送 Slack 风格 { text } 单行摘要'),
            }),
            Schema.const(null),
        ])
            .default(null)
            .description('内置通知（与 run 二选一）：配置驱动发送，无需外部脚本'),
        input: Schema.union(['env', 'stdin'])
            .default('env')
            .description('上下文传递方式：env 只传 DSH_HOOK_* 环境变量（默认）；stdin 额外把完整上下文 JSON 写入命令标准输入'),
        timeoutMs: Schema.number().default(10000).description('单次执行超时（毫秒）'),
        retries: Schema.natural().default(0).description('重试次数（默认 0 不重试）：run 重试非零退出码（spawn 失败与超时不重试）；notify 的 webhook 渠道重试传输失败与 HTTP 408/429/5xx（desktop 渠道不重试）'),
        retryDelayMs: Schema.natural().default(500).description('重试基础间隔（毫秒），每次翻倍'),
        enabled: Schema.boolean()
            .default(true)
            .description('停用开关：false 保留配置但跳过派发（静默跳过，不计失败；默认 true）'),
        cwd: Schema.union([Schema.const('session'), Schema.string()]).description('执行工作目录：session 在会话工作目录执行；绝对路径在指定目录执行；缺省用插件进程目录（只作用于 run）'),
        maxConcurrent: Schema.natural().description('该 hook 允许的最大并发进程数；超过上限的触发被丢弃（历史记 skipped）。缺省不限（0 同样视为不限）'),
        debounceMs: Schema.natural().description('去抖窗口（毫秒）：高频事件（step/end、tool/* 等）窗口内的多次触发合并为一次 trailing 执行，携带最新上下文。缺省 0 = 不去抖'),
    }).description('一个事件 → 命令/通知的 hook 声明'))
        .default([])
        .description('事件触发时执行的外部命令列表；按声明顺序触发'),
    history: Schema.union([
        Schema.object({
            enabled: Schema.boolean().default(true).description('是否把执行历史持久化到磁盘（默认 true）'),
            path: Schema.string().description('JSONL 文件路径（默认 ~/.dsh/dsh-hooks/history.jsonl，权限 0600）'),
            max: Schema.natural().default(500).description('内存环形缓冲条数（默认 500）'),
        }),
        Schema.const(null),
    ])
        .default(null)
        .description('hook 执行历史：内存环形缓冲 + 可选 JSONL 持久化日志（供 UI/调试使用，严格 best-effort）'),
    projectHooks: Schema.array(Schema.string())
        .default([])
        .description('显式信任的项目根目录 glob 列表：仅当会话 cwd 命中时加载 <cwd>/.dsh/hooks.yml（项目级 hooks，合并到 profile hooks 之后）；默认空 = 不加载任何项目文件，避免打开不受信任仓库就执行命令'),
    guidance: Schema.union([Schema.boolean(), Schema.string()])
        .default(true)
        .description('注入系统提示的模型协作指引：缺省 / true / "zh" 用内置中文；"en" 用内置英文；false 或空字符串关闭（不注册 section）；其他非空字符串作为自定义指引原样注入'),
    failedAlertThreshold: Schema.natural()
        .default(3)
        .description('同一 hook 连续失败达到该次数时发射 hook/failed 合成事件（spawn-failed/exit-nonzero/timeout/send-failed 计失败；一次逻辑执行的最终结果计一次，内部重试不另计；成功清零，触发后去抖）'),
}).description('dsh-hooks 配置：声明式生命周期 hooks');
