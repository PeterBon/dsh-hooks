/**
 * Project/path scope helpers shared by hook-level `projects` globs and the
 * top-level `projectHooks` trust list.
 *
 * Patterns are absolute paths (or `~/...`) using Node's glob syntax
 * (`path.posix.matchesGlob`). A plain directory path without glob magic also
 * matches every descendant; glob patterns match the full session cwd.
 * Malformed patterns fail loudly at config load instead of silently disabling
 * a hook.
 */
import { homedir } from 'node:os';
import { posix } from 'node:path';
const GLOB_MAGIC = /[*?[\]{}]/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
function normalizeSeparators(input) {
    return input.trim().replace(/\\/g, '/');
}
function expandHome(input) {
    const home = normalizeSeparators(homedir());
    if (input === '~')
        return home;
    if (input.startsWith('~/'))
        return `${home}/${input.slice(2)}`;
    return input;
}
/** Normalize a path/pattern for matching (slashes, `~`, trailing slash, Windows case). */
export function normalizeProjectPath(input) {
    let value = expandHome(normalizeSeparators(input));
    const unc = value.startsWith('//');
    // Linear slash collapse (a regex here is flagged as super-linear on
    // user-controlled paths with many repeated slashes).
    let collapsed = '';
    let previousSlash = false;
    for (const char of value) {
        const slash = char === '/';
        if (!slash || !previousSlash)
            collapsed += char;
        previousSlash = slash;
    }
    value = collapsed;
    if (unc)
        value = `/${value}`;
    let end = value.length;
    while (end > 1 && value.charCodeAt(end - 1) === 47)
        end -= 1;
    value = value.slice(0, end);
    if (value === '')
        value = '/';
    return process.platform === 'win32' ? value.toLowerCase() : value;
}
function assertValidPattern(raw, label) {
    if (typeof raw !== 'string' || raw.trim() === '') {
        throw new Error(`${label}：路径模式必须是非空字符串`);
    }
    if (CONTROL_CHARS.test(raw)) {
        throw new Error(`${label}：路径模式包含控制字符：${JSON.stringify(raw)}`);
    }
    const slash = normalizeSeparators(raw);
    const absolute = slash === '~' ||
        slash.startsWith('~/') ||
        slash.startsWith('/') ||
        /^[A-Za-z]:\//.test(slash);
    if (!absolute) {
        throw new Error(`${label}：路径模式必须是绝对路径（或以 ~/ 开头）：${raw}`);
    }
    let brackets = 0;
    let braces = 0;
    for (const char of slash) {
        if (char === '[')
            brackets += 1;
        else if (char === ']') {
            if (brackets === 0)
                throw new Error(`${label}：路径模式中的 ] 没有匹配的 [：${raw}`);
            brackets -= 1;
        }
        else if (char === '{')
            braces += 1;
        else if (char === '}') {
            if (braces === 0)
                throw new Error(`${label}：路径模式中的 } 没有匹配的 {：${raw}`);
            braces -= 1;
        }
    }
    if (brackets !== 0)
        throw new Error(`${label}：路径模式中的 [ 没有闭合：${raw}`);
    if (braces !== 0)
        throw new Error(`${label}：路径模式中的 { 没有闭合：${raw}`);
}
/**
 * Compile a list of absolute path glob patterns into a matcher over a session
 * cwd. An empty list matches nothing. Throws on malformed patterns.
 */
export function compileProjectMatcher(patterns, label = 'projects') {
    const compiled = patterns.map((raw) => {
        assertValidPattern(raw, label);
        const normalized = normalizeProjectPath(raw);
        // Node's matchesGlob requires a child for `dir/**`; also accept the
        // directory itself so `dir/**` behaves like the plain-directory form.
        const base = normalized.endsWith('/**') ? normalized.slice(0, -3) : undefined;
        return { normalized, base, hasMagic: GLOB_MAGIC.test(normalized) };
    });
    return (cwd) => {
        if (cwd === undefined || cwd.trim() === '')
            return false;
        const normalizedCwd = normalizeProjectPath(cwd);
        return compiled.some(({ normalized, base, hasMagic }) => {
            if (hasMagic) {
                if (posix.matchesGlob(normalizedCwd, normalized))
                    return true;
                return base !== undefined && base !== '' && posix.matchesGlob(normalizedCwd, base);
            }
            // A plain directory pattern covers the directory and everything beneath it.
            return normalizedCwd === normalized || normalizedCwd.startsWith(normalized === '/' ? '/' : `${normalized}/`);
        });
    };
}
/**
 * Compile the optional per-hook `projects` filter. Unlike the trust list, an
 * absent `projects` field means "every project"; an explicitly empty array is
 * rejected as a likely authoring mistake.
 */
export function compileHookProjectMatchers(hooks, label = 'dsh-hooks') {
    return hooks.map((hook, index) => {
        if (hook.projects === undefined)
            return () => true;
        if (!Array.isArray(hook.projects) || hook.projects.length === 0) {
            throw new Error(`${label} hook #${index + 1}：projects 必须是非空路径数组（不写 = 适用于所有项目）`);
        }
        return compileProjectMatcher(hook.projects, `${label} hook #${index + 1} projects`);
    });
}
