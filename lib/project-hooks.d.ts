import { type HookSpec } from './config.js';
export declare const PROJECT_HOOKS_RELATIVE_PATH = ".dsh/hooks.yml";
export interface LoadedProjectHooks {
    hooks: readonly HookSpec[];
    /** Per-hook matcher for the hook's own optional `projects` field. */
    matchers: ReadonlyArray<(cwd: string | undefined) => boolean>;
    /** Absolute path of the project file, when one was found. */
    source?: string;
    /** Validation/read error for an unusable file; `hooks` is empty in that case. */
    error?: string;
}
export interface ProjectHooksLoaderOptions {
    trustedRoots: readonly string[];
    warn?: (message: string) => void;
}
export interface ProjectHooksLoader {
    load(cwd: string | undefined): LoadedProjectHooks;
}
/** Parse and validate one project hooks file (exported for tests). */
export declare function parseProjectHooks(text: string): {
    hooks: HookSpec[];
    matchers: Array<(cwd: string | undefined) => boolean>;
};
/**
 * Create a cached loader bound to one profile's trust list. Constructing it
 * validates the trust patterns (bad patterns throw at plugin apply).
 */
export declare function createProjectHooksLoader(options: ProjectHooksLoaderOptions): ProjectHooksLoader;
