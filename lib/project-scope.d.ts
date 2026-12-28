import type { HookSpec } from './config.js';
/** Normalize a path/pattern for matching (slashes, `~`, trailing slash, Windows case). */
export declare function normalizeProjectPath(input: string): string;
/**
 * Compile a list of absolute path glob patterns into a matcher over a session
 * cwd. An empty list matches nothing. Throws on malformed patterns.
 */
export declare function compileProjectMatcher(patterns: readonly string[], label?: string): (cwd: string | undefined) => boolean;
/**
 * Compile the optional per-hook `projects` filter. Unlike the trust list, an
 * absent `projects` field means "every project"; an explicitly empty array is
 * rejected as a likely authoring mistake.
 */
export declare function compileHookProjectMatchers(hooks: readonly HookSpec[], label?: string): Array<(cwd: string | undefined) => boolean>;
