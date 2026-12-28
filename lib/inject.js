/**
 * SessionStart context injection helpers.
 *
 * A hook with `inject: true` runs during DSH's serial `agent/created` listener;
 * its stdout is merged in hook order and delivered through `agent.inject()` as
 * one pending user-role context message. The message mirrors DSH's
 * `createUserMessage` shape (`{ id, role, content, source }`) without adding a
 * runtime dependency on `@deepseek-ai/dsh-llm`, so older supported DSH hosts
 * keep loading the plugin unchanged.
 */
import { randomUUID } from 'node:crypto';
import { capCaptureText } from './runner.js';
/** Model-facing output cap per SessionStart hook (UTF-8 bytes). */
export const MAX_INJECT_BYTES = 16 * 1024;
/** One-line summary bound documented by DSH's `form: 'notice'` context source. */
const MAX_SUMMARY_CHARS = 120;
export const INJECT_TRUNCATION_NOTICE = `\n…[dsh-hooks] output truncated to ${MAX_INJECT_BYTES} bytes`;
function deepFreeze(value) {
    if (value !== null && typeof value === 'object') {
        for (const child of Object.values(value))
            deepFreeze(child);
        Object.freeze(value);
    }
    return value;
}
/** Trim and cap one hook's stdout for model-facing injection. */
export function capInjectOutput(stdout, maxBytes = MAX_INJECT_BYTES) {
    const trimmed = stdout.trim();
    if (Buffer.byteLength(trimmed, 'utf8') <= maxBytes)
        return { text: trimmed, truncated: false };
    return { text: `${capCaptureText(trimmed, maxBytes)}${INJECT_TRUNCATION_NOTICE}`, truncated: true };
}
/** Merge the successful hooks' outputs in hook order into one model-facing text. */
export function buildInjectedText(blocks) {
    return blocks.map(({ index, text }) => `[dsh-hooks SessionStart hook #${index}]\n${text}`).join('\n\n');
}
/** Build the frozen user-role message handed to `agent.inject()`. */
export function createHookContextMessage(text, hookCount) {
    const summary = `SessionStart hook output (${hookCount} hook${hookCount === 1 ? '' : 's'})`.slice(0, MAX_SUMMARY_CHARS);
    return deepFreeze({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'dsh-hooks', form: 'notice', summary },
    });
}
