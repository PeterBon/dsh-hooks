/** Model-facing output cap per SessionStart hook (UTF-8 bytes). */
export declare const MAX_INJECT_BYTES: number;
export declare const INJECT_TRUNCATION_NOTICE = "\n\u2026[dsh-hooks] output truncated to 16384 bytes";
export interface InjectOutputBlock {
    /** 1-based runtime hook index in the merged profile + project list. */
    index: number;
    /** Captured stdout (already trimmed by the caller). */
    text: string;
}
export interface HookContextMessage {
    readonly id: string;
    readonly role: 'user';
    readonly content: readonly [{
        readonly type: 'text';
        readonly text: string;
    }];
    readonly source: {
        readonly kind: 'dsh-hooks';
        readonly form: 'notice';
        readonly summary: string;
    };
}
/** Trim and cap one hook's stdout for model-facing injection. */
export declare function capInjectOutput(stdout: string, maxBytes?: number): {
    text: string;
    truncated: boolean;
};
/** Merge the successful hooks' outputs in hook order into one model-facing text. */
export declare function buildInjectedText(blocks: readonly InjectOutputBlock[]): string;
/** Build the frozen user-role message handed to `agent.inject()`. */
export declare function createHookContextMessage(text: string, hookCount: number): HookContextMessage;
