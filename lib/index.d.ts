import type { Context } from '@deepseek-ai/cordis';
import './types.js';
import { Config } from './config.js';
import { clearTurnTracking } from './events.js';
export declare const name = "dsh-hooks";
/** Minimal structural contract of one live agent owned by the `agents` service. */
interface AgentLike {
    id: string;
    status: string;
    /** The agent's live Session; its durable header carries the parent link. */
    session?: {
        header?: {
            parentSession?: unknown;
        };
    };
}
/** Minimal structural contract of the optional `agents` service. */
interface AgentsLike {
    get(id: string): AgentLike | undefined;
    list(): AgentLike[];
}
/** Minimal structural contract of the optional `subagents` service. */
interface SubagentsLike {
    listDescendants(rootSessionId: string): Promise<Array<{
        id?: string;
        kind?: string;
    }>>;
}
/** Snapshot of one session's subagent tree: live-running plus total descendants. */
export interface SubagentTreeStats {
    /** Descendants whose live agent status is `running`. */
    running: number;
    /** Total descendants in the durable tree (running, idle, or settled). */
    total: number;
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
export declare function inspectSubagentTree(agents: AgentsLike, subagents: SubagentsLike | undefined, sessionId: string | undefined): Promise<SubagentTreeStats>;
/**
 * Count live agents still running in one session's descendant subagent tree
 * (the `running` half of {@link inspectSubagentTree}).
 */
export declare function countRunningSubagents(agents: AgentsLike, subagents: SubagentsLike | undefined, sessionId: string | undefined): Promise<number>;
export declare const inject: readonly ['sessions'];
export { Config };
export { hookMatches, matchFilters } from './events.js';
export { createHistorySink } from './history.js';
/**
 * Model-facing announcement, installed only when the system-prompt service
 * exists (web profile). Tells agents the plugin exists and how to cooperate.
 */
export declare const DSH_HOOKS_GUIDANCE = "\u672C\u673A\u5DF2\u5B89\u88C5 dsh-hooks \u63D2\u4EF6\uFF08DeepSeek Harness \u914D\u7F6E\u9A71\u52A8\u751F\u547D\u5468\u671F hooks\uFF09\uFF1A\u53EF\u5728 profile \u7684 cordis.patch.yml \u58F0\u660E\u300C\u4E8B\u4EF6 \u2192 \u547D\u4EE4/\u901A\u77E5\u300D\u7684 hook\uFF08turn/start\u3001turn/end\u3001tree/settled\u3001step/end\u3001tool/call\u3001tool/result\u3001user/message\u3001approval/asked\u3001approval/decided\u3001session/title\u3001session/created\u3001session/disposed\u3001agent/created\u3001agent/disposed\u3001agent/error\u3001agent/status\u3001hook/failed\u3001usage/daily\u3001SessionStart \u5171 19 \u7C7B\u4E8B\u4EF6\uFF09\uFF0C\u652F\u6301 when \u539F\u56E0\u8FC7\u6EE4\u3001match \u5B57\u6BB5\u6B63\u5219/\u6570\u503C\u6BD4\u8F83\u8FC7\u6EE4\uFF08\u5982 '>10000'\uFF09\u3001projects \u9879\u76EE\u8DEF\u5F84\u4F5C\u7528\u57DF\uFF08\u7EDD\u5BF9\u8DEF\u5F84 glob\uFF09\u3001\u53D7\u4FE1\u4EFB\u9879\u76EE\u7EA7 .dsh/hooks.yml\uFF08profile \u7684 projectHooks \u663E\u5F0F\u6388\u6743\uFF09\u3001stdin JSON \u8F93\u5165\u3001opt-in \u91CD\u8BD5\u3001\u6267\u884C\u9009\u9879\uFF08enabled \u505C\u7528 / cwd \u5DE5\u4F5C\u76EE\u5F55 / maxConcurrent + debounceMs \u9632\u9AD8\u9891\u98CE\u66B4\uFF09\u3001SessionStart \u7684 inject: true\uFF08\u5728 agent \u521B\u5EFA\u65F6\u7B49\u5F85\u547D\u4EE4\u5E76\u628A stdout \u5408\u5E76\u4E3A\u5F85\u5904\u7406\u4E0A\u4E0B\u6587\u6CE8\u5165\u6A21\u578B\uFF0Copt-in\uFF0C\u5931\u8D25/\u8D85\u65F6\u4E0D\u963B\u65AD\u4F1A\u8BDD\uFF09\u3001\u5185\u7F6E webhook/desktop/feishu \u901A\u77E5\u6E20\u9053\uFF1B\u6267\u884C\u5386\u53F2\u8BB0\u5F55\u4E8E ~/.dsh/dsh-hooks/history.jsonl\uFF0C`dsh-hooks tail` \u53EF\u5B9E\u65F6\u8DDF\u8E2A\u3001`dsh-hooks dry-run <event>` \u53EF\u6A21\u62DF\u4E8B\u4EF6\uFF08\u542B runningSubagents/usage \u7B49\u6570\u503C\u5B57\u6BB5\u3001cwd\uFF09\u9A8C\u8BC1\u914D\u7F6E\u3002\u7528\u6237\u63D0\u5230\u300Chooks / \u94A9\u5B50 / \u751F\u547D\u5468\u671F / \u901A\u77E5\u914D\u7F6E\u300D\u65F6\u5373\u6307\u672C\u63D2\u4EF6\uFF0C\u8BF7\u636E\u6B64\u534F\u4F5C\u3002";
/** Built-in English counterpart of {@link DSH_HOOKS_GUIDANCE}. */
export declare const DSH_HOOKS_GUIDANCE_EN = "The dsh-hooks plugin is installed on this machine (DeepSeek Harness config-driven lifecycle hooks): hooks are declared in the profile's cordis.patch.yml as event -> command/notification (19 events: turn/start, turn/end, tree/settled, step/end, tool/call, tool/result, user/message, approval/asked, approval/decided, session/title, session/created, session/disposed, agent/created, agent/disposed, agent/error, agent/status, hook/failed, usage/daily, SessionStart), supporting `when` reason filters, `match` field regex/numeric comparison filters (e.g. '>10000'), `projects` path-scope globs, trusted project-level .dsh/hooks.yml files (explicitly allowlisted via the profile's projectHooks), stdin JSON input, opt-in retries, execution options (enabled to disable / cwd working directory / maxConcurrent + debounceMs against high-frequency storms), SessionStart hooks with `inject: true` (await the command at agent creation and deliver combined stdout as pending model context; opt-in, failures/timeouts never block the session), and built-in webhook/desktop/feishu notification channels. Execution history is recorded in ~/.dsh/dsh-hooks/history.jsonl; `dsh-hooks tail` follows it live and `dsh-hooks dry-run <event>` simulates events (including numeric fields such as runningSubagents and usage, and cwd) to validate configuration. When the user mentions \"hooks\", lifecycle hooks, or notification configuration, they mean this plugin \u2014 cooperate accordingly.";
/** Built-in guidance texts selectable through `config.guidance`. */
export declare const DSH_HOOKS_GUIDANCE_TEXTS: {
    readonly zh: "本机已安装 dsh-hooks 插件（DeepSeek Harness 配置驱动生命周期 hooks）：可在 profile 的 cordis.patch.yml 声明「事件 → 命令/通知」的 hook（turn/start、turn/end、tree/settled、step/end、tool/call、tool/result、user/message、approval/asked、approval/decided、session/title、session/created、session/disposed、agent/created、agent/disposed、agent/error、agent/status、hook/failed、usage/daily、SessionStart 共 19 类事件），支持 when 原因过滤、match 字段正则/数值比较过滤（如 '>10000'）、projects 项目路径作用域（绝对路径 glob）、受信任项目级 .dsh/hooks.yml（profile 的 projectHooks 显式授权）、stdin JSON 输入、opt-in 重试、执行选项（enabled 停用 / cwd 工作目录 / maxConcurrent + debounceMs 防高频风暴）、SessionStart 的 inject: true（在 agent 创建时等待命令并把 stdout 合并为待处理上下文注入模型，opt-in，失败/超时不阻断会话）、内置 webhook/desktop/feishu 通知渠道；执行历史记录于 ~/.dsh/dsh-hooks/history.jsonl，`dsh-hooks tail` 可实时跟踪、`dsh-hooks dry-run <event>` 可模拟事件（含 runningSubagents/usage 等数值字段、cwd）验证配置。用户提到「hooks / 钩子 / 生命周期 / 通知配置」时即指本插件，请据此协作。";
    readonly en: "The dsh-hooks plugin is installed on this machine (DeepSeek Harness config-driven lifecycle hooks): hooks are declared in the profile's cordis.patch.yml as event -> command/notification (19 events: turn/start, turn/end, tree/settled, step/end, tool/call, tool/result, user/message, approval/asked, approval/decided, session/title, session/created, session/disposed, agent/created, agent/disposed, agent/error, agent/status, hook/failed, usage/daily, SessionStart), supporting `when` reason filters, `match` field regex/numeric comparison filters (e.g. '>10000'), `projects` path-scope globs, trusted project-level .dsh/hooks.yml files (explicitly allowlisted via the profile's projectHooks), stdin JSON input, opt-in retries, execution options (enabled to disable / cwd working directory / maxConcurrent + debounceMs against high-frequency storms), SessionStart hooks with `inject: true` (await the command at agent creation and deliver combined stdout as pending model context; opt-in, failures/timeouts never block the session), and built-in webhook/desktop/feishu notification channels. Execution history is recorded in ~/.dsh/dsh-hooks/history.jsonl; `dsh-hooks tail` follows it live and `dsh-hooks dry-run <event>` simulates events (including numeric fields such as runningSubagents and usage, and cwd) to validate configuration. When the user mentions \"hooks\", lifecycle hooks, or notification configuration, they mean this plugin — cooperate accordingly.";
};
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
export declare function resolveGuidance(guidance: Config['guidance']): string | undefined;
export declare function apply(ctx: Context, config?: Config): void;
export declare const _internals: {
    clearTurnTracking: typeof clearTurnTracking;
    countRunningSubagents: typeof countRunningSubagents;
    inspectSubagentTree: typeof inspectSubagentTree;
};
