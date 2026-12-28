window.__ModuleLoader__.load({
	id: "dsh-hooks",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/client/api.ts
		/**
		* Sent by the API client when the request itself failed (offline, DNS, …).
		* The UI maps this sentinel to its localized `error.network` copy; transport
		* failures must not bake a language into the framework-free client.
		*/
		const NETWORK_ERROR = "network-error";
		async function getJson(path, fetchFn) {
			try {
				const response = await fetchFn(path, { headers: { accept: "application/json" } });
				if (!response.ok) {
					console.warn(`[dsh-hooks-ui] GET ${path} → HTTP ${response.status}`);
					return null;
				}
				const envelope = await response.json();
				if (!envelope.ok) {
					console.warn(`[dsh-hooks-ui] GET ${path} → ${envelope.error?.message ?? "unknown error"}`);
					return null;
				}
				return envelope.value ?? null;
			} catch (error) {
				console.warn(`[dsh-hooks-ui] GET ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
				return null;
			}
		}
		async function fetchStatus(fetchFn = fetch) {
			return getJson("/dsh-hooks/status", fetchFn);
		}
		async function fetchHistory(n = 50, fetchFn = fetch) {
			return getJson(`/dsh-hooks/history?n=${Math.max(1, Math.min(500, Math.floor(n)))}`, fetchFn);
		}
		/** Outcomes a hook run can end in (kept in sync with the host record type). */
		const HISTORY_OUTCOMES = [
			"spawned",
			"exit-0",
			"exit-nonzero",
			"timeout",
			"spawn-failed",
			"skipped",
			"sent",
			"send-failed"
		];
		/**
		* Apply the panel's filters to a batch of records. The three conditions are
		* AND-ed; an empty filter keeps everything (the timeline's default view).
		*/
		function filterHistory(records, filter) {
			const session = filter.session?.trim().toLowerCase();
			return records.filter((record) => {
				if (filter.event !== void 0 && filter.event !== "" && record.event !== filter.event) return false;
				if (filter.outcome !== void 0 && filter.outcome !== "" && record.outcome !== filter.outcome) return false;
				if (filter.failed === true) {
					const tone = outcomeTone(record.outcome);
					if (tone !== "bad" && tone !== "warn") return false;
				}
				if (filter.hookIndex !== void 0 && record.hookIndex !== filter.hookIndex) return false;
				if (session !== void 0 && session !== "") {
					const id = record.sessionId?.toLowerCase() ?? "";
					const name = record.sessionName?.toLowerCase() ?? "";
					if (!id.includes(session) && !name.includes(session)) return false;
				}
				return true;
			});
		}
		/** Serialize records as JSONL — byte-compatible with the on-disk history log. */
		function historyToJsonl(records) {
			if (records.length === 0) return "";
			return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
		}
		/** Download file name for a history export, stamped with local time. */
		function historyExportName(now = /* @__PURE__ */ new Date()) {
			const pad = (n) => String(n).padStart(2, "0");
			return `dsh-hooks-history-${`${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`}.jsonl`;
		}
		/**
		* Same POST as {@link postTest}, but keeps the failure reason so the panel can
		* show it instead of silently dropping the run.
		*/
		async function postTestDetailed(body, fetchFn = fetch) {
			try {
				const response = await fetchFn("/dsh-hooks/test", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json"
					},
					body: JSON.stringify(body)
				});
				const envelope = await response.json();
				if (!response.ok || !envelope.ok) {
					const message = envelope.error?.message ?? `HTTP ${response.status}`;
					console.warn(`[dsh-hooks-ui] POST /dsh-hooks/test → ${message}`);
					return {
						ok: false,
						error: message
					};
				}
				return {
					ok: true,
					result: envelope.value ?? {}
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.warn(`[dsh-hooks-ui] POST /dsh-hooks/test failed: ${message}`);
				return {
					ok: false,
					error: NETWORK_ERROR
				};
			}
		}
		/** POST a JSON action and surface the envelope result (error message included). */
		async function postFeishu(path, body, fetchFn) {
			try {
				const response = await fetchFn(path, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json"
					},
					body: JSON.stringify(body)
				});
				const envelope = await response.json();
				if (!response.ok || !envelope.ok) return {
					ok: false,
					error: envelope.error?.message ?? `HTTP ${response.status}`
				};
				const value = envelope.value ?? {};
				return {
					ok: true,
					setup: value.setup,
					message: typeof value.message === "string" ? value.message : void 0,
					resultMaxChars: typeof value.resultMaxChars === "number" ? value.resultMaxChars : void 0
				};
			} catch (error) {
				console.warn(`[dsh-hooks-ui] POST ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
				return {
					ok: false,
					error: NETWORK_ERROR
				};
			}
		}
		async function fetchFeishuStatus(fetchFn = fetch) {
			return getJson("/dsh-hooks/feishu/status", fetchFn);
		}
		async function postFeishuSetup(profile, resultMaxChars, fetchFn = fetch) {
			const body = { profile };
			if (resultMaxChars !== void 0) body.resultMaxChars = resultMaxChars;
			return postFeishu("/dsh-hooks/feishu/setup", body, fetchFn);
		}
		async function postFeishuConfig(resultMaxChars, fetchFn = fetch) {
			return postFeishu("/dsh-hooks/feishu/config", { resultMaxChars }, fetchFn);
		}
		async function postFeishuCancel(fetchFn = fetch) {
			return postFeishu("/dsh-hooks/feishu/cancel", {}, fetchFn);
		}
		async function postFeishuTest(fetchFn = fetch) {
			return postFeishu("/dsh-hooks/feishu/test", {}, fetchFn);
		}
		/** POST a JSON action; returns the envelope value plus its error message. */
		async function postValue(path, body, fetchFn) {
			try {
				const response = await fetchFn(path, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json"
					},
					body: JSON.stringify(body)
				});
				const envelope = await response.json();
				if (!response.ok || !envelope.ok) return {
					ok: false,
					error: envelope.error?.message ?? `HTTP ${response.status}`
				};
				const value = envelope.value ?? {};
				return {
					ok: true,
					message: typeof value.message === "string" ? value.message : void 0,
					preview: typeof value.preview === "string" ? value.preview : void 0,
					hookCount: typeof value.hookCount === "number" ? value.hookCount : void 0,
					patchFile: typeof value.patchFile === "string" ? value.patchFile : void 0,
					backupPath: typeof value.backupPath === "string" ? value.backupPath : void 0,
					disconnected: typeof value.disconnected === "boolean" ? value.disconnected : void 0,
					existed: typeof value.existed === "boolean" ? value.existed : void 0,
					removedHooks: typeof value.removedHooks === "boolean" ? value.removedHooks : void 0
				};
			} catch (error) {
				console.warn(`[dsh-hooks-ui] POST ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
				return {
					ok: false,
					error: NETWORK_ERROR
				};
			}
		}
		async function postNotifyTest(channel, url, slack, fetchFn = fetch) {
			const body = { channel };
			if (url !== void 0 && url !== "") body.url = url;
			if (slack) body.slack = true;
			return postValue("/dsh-hooks/notify/test", body, fetchFn);
		}
		async function postHooksSave(profile, hooks, fetchFn = fetch) {
			return postValue("/dsh-hooks/hooks/save", {
				profile,
				hooks
			}, fetchFn);
		}
		async function postFeishuDisconnect(profile, removeHooks, fetchFn = fetch) {
			return postValue("/dsh-hooks/feishu/disconnect", {
				profile,
				removeHooks
			}, fetchFn);
		}
		/**
		* Timestamp for the history timeline: `HH:MM:SS` when the record is from today,
		* otherwise `MM-DD HH:MM` (with the year when it is not the current one).
		* The bare `HH:MM:SS` made records from previous days indistinguishable.
		*/
		function formatHistoryTime(ts, now = /* @__PURE__ */ new Date()) {
			const date = new Date(ts);
			const p = (value) => String(value).padStart(2, "0");
			const time = `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
			if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return time;
			return `${date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}-`}${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
		}
		/** Compact duration for timeline metadata: `120ms`, `1.2s`, `2m05s`. */
		function formatDuration(ms) {
			if (!Number.isFinite(ms) || ms < 0) return "—";
			if (ms < 1e3) return `${Math.round(ms)}ms`;
			if (ms < 6e4) return `${(ms / 1e3).toFixed(1)}s`;
			const minutes = Math.floor(ms / 6e4);
			const seconds = Math.round(ms % 6e4 / 1e3);
			return `${minutes}m${String(seconds).padStart(2, "0")}s`;
		}
		/** Outcome code → dictionary key; unknown codes are shown verbatim. */
		const OUTCOME_LABEL_KEYS = {
			spawned: "outcome.spawned",
			"spawn-failed": "outcome.spawn-failed",
			timeout: "outcome.timeout",
			"exit-0": "outcome.exit-0",
			"exit-nonzero": "outcome.exit-nonzero",
			sent: "outcome.sent",
			"send-failed": "outcome.send-failed"
		};
		function outcomeLabel(outcome, t) {
			const key = OUTCOME_LABEL_KEYS[outcome];
			return key === void 0 ? outcome : t(key);
		}
		const OUTCOME_TONES = {
			"exit-0": "ok",
			sent: "ok",
			"exit-nonzero": "bad",
			"spawn-failed": "bad",
			"send-failed": "bad",
			timeout: "warn",
			spawned: "neutral"
		};
		function outcomeTone(outcome) {
			return OUTCOME_TONES[outcome] ?? "neutral";
		}
		//#endregion
		//#region src/client/settings-card.tsx
		/**
		* The dsh-hooks settings card: status badges (incl. live runner stats), a
		* manual event tester, notify-channel quick tests, the Feishu connect flow
		* (QR scan + truncation editor with preview + test card + disconnect), the
		* hook list / editor (saves back to cordis.patch.yml with a backup), and a
		* collapsed-by-default execution-history timeline at the bottom — all
		* served by the core plugin's /dsh-hooks/* routes. Degrades gracefully:
		* fetch failures show an inline notice with a retry button, never a crash.
		* Registered into the shell's `settings.section` slot.
		*/
		const EVENTS = [
			"turn/start",
			"turn/end",
			"tree/settled",
			"step/end",
			"tool/call",
			"tool/result",
			"user/message",
			"approval/asked",
			"approval/decided",
			"session/title",
			"session/created",
			"session/disposed",
			"agent/created",
			"agent/disposed",
			"agent/error",
			"agent/status",
			"hook/failed",
			"usage/daily",
			"SessionStart"
		];
		const TURN_END_REASONS = [
			"completed",
			"error",
			"aborted",
			"blocked",
			"max-tokens",
			"interrupted"
		];
		const DEFAULT_TRUNCATE = 300;
		function loadStored(key, fallback) {
			try {
				return localStorage.getItem(key) ?? fallback;
			} catch {
				return fallback;
			}
		}
		function storeValue(key, value) {
			try {
				localStorage.setItem(key, value);
			} catch {}
		}
		/** Boolean panel state persisted across reloads (`'1'` / `'0'`). */
		function useStoredBool(key, fallback = false) {
			const [open, setOpen] = (0, react.useState)(() => loadStored(key, fallback ? "1" : "0") === "1");
			const update = (next) => {
				setOpen(next);
				storeValue(key, next ? "1" : "0");
			};
			return [open, update];
		}
		/** Serialize one hook as a cordis.patch.yml snippet for copy-paste. */
		function hookToYaml(hook) {
			const q = (s) => `'${s.replace(/'/g, "''")}'`;
			const lines = [`- on: ${q(hook.on)}`];
			if (hook.when !== void 0 && hook.when !== "") lines.push(`  when: ${q(hook.when)}`);
			if (hook.projects !== void 0 && hook.projects.length > 0) {
				lines.push("  projects:");
				for (const pattern of hook.projects) lines.push(`    - ${q(pattern)}`);
			}
			if (hook.match !== void 0 && Object.keys(hook.match).length > 0) {
				lines.push("  match:");
				for (const [field, pattern] of Object.entries(hook.match)) lines.push(`    ${field}: ${q(pattern)}`);
			}
			if (hook.notify !== void 0 && hook.notify !== null) {
				lines.push("  notify:");
				lines.push(`    channel: ${q(hook.notify.channel)}`);
				if (hook.notify.url !== void 0 && hook.notify.url !== "") lines.push(`    url: ${q(hook.notify.url)}`);
				if (hook.notify.slack === true) lines.push("    slack: true");
			} else if (hook.run !== void 0 && hook.run !== "") lines.push(`  run: ${q(hook.run)}`);
			if (hook.inject === true) lines.push("  inject: true");
			if (hook.timeoutMs !== void 0 && hook.timeoutMs !== 1e4) lines.push(`  timeoutMs: ${hook.timeoutMs}`);
			if (hook.retries !== void 0 && hook.retries !== 0) lines.push(`  retries: ${hook.retries}`);
			if (hook.retryDelayMs !== void 0 && hook.retryDelayMs !== 500) lines.push(`  retryDelayMs: ${hook.retryDelayMs}`);
			if (hook.enabled === false) lines.push("  enabled: false");
			if (hook.cwd !== void 0 && hook.cwd !== "") lines.push(`  cwd: ${q(hook.cwd)}`);
			if (hook.maxConcurrent !== void 0) lines.push(`  maxConcurrent: ${hook.maxConcurrent}`);
			if (hook.debounceMs !== void 0) lines.push(`  debounceMs: ${hook.debounceMs}`);
			return lines.join("\n");
		}
		async function copyText(text) {
			try {
				await navigator.clipboard.writeText(text);
				return true;
			} catch {
				try {
					const area = document.createElement("textarea");
					area.value = text;
					document.body.appendChild(area);
					area.select();
					const ok = document.execCommand("copy");
					document.body.removeChild(area);
					return ok;
				} catch {
					return false;
				}
			}
		}
		function parseNum(value) {
			const text = value.trim();
			if (text === "") return void 0;
			const parsed = Number(text);
			return Number.isFinite(parsed) ? parsed : void 0;
		}
		function toWire(draft) {
			return {
				on: draft.on,
				when: draft.when === "" ? void 0 : draft.when,
				match: draft.match !== void 0 && Object.keys(draft.match).length > 0 ? draft.match : void 0,
				projects: draft.projects !== void 0 && draft.projects.length > 0 ? draft.projects : void 0,
				run: draft.notify === void 0 || draft.notify === null ? draft.run?.trim() || void 0 : void 0,
				inject: draft.inject === true ? true : void 0,
				notify: draft.notify ?? null,
				timeoutMs: draft.timeoutMs,
				retries: draft.retries,
				retryDelayMs: draft.retryDelayMs,
				enabled: draft.enabled === false ? false : void 0,
				cwd: draft.cwd === "" ? void 0 : draft.cwd,
				maxConcurrent: draft.maxConcurrent,
				debounceMs: draft.debounceMs
			};
		}
		const NEW_HOOK = {
			on: "turn/end",
			when: "completed",
			run: ""
		};
		/**
		* The list the Feishu connect flow installs (`setupHooks` in `feishu.ts`):
		* five built-in `feishu` channel notifications. Mirrored here so the panel can
		* offer it as a one-click repair when the running profile has none — the state
		* that "connected" alone does not reveal.
		*/
		const DEFAULT_FEISHU_HOOKS = [
			{
				on: "turn/end",
				when: "completed",
				notify: { channel: "feishu" }
			},
			{
				on: "turn/end",
				when: "error",
				notify: { channel: "feishu" }
			},
			{
				on: "turn/end",
				when: "aborted",
				notify: { channel: "feishu" }
			},
			{
				on: "approval/asked",
				notify: { channel: "feishu" }
			},
			{
				on: "agent/error",
				notify: { channel: "feishu" }
			}
		];
		/** Editable draft from the read-only status descriptor. */
		function descriptorToDraft(hook) {
			return {
				on: hook.on,
				when: hook.when,
				match: hook.match !== void 0 ? { ...hook.match } : void 0,
				projects: hook.projects !== void 0 ? [...hook.projects] : void 0,
				run: hook.run,
				inject: hook.inject === true ? true : void 0,
				notify: hook.notify === void 0 ? null : {
					channel: hook.notify.channel,
					url: hook.notify.url,
					slack: hook.notify.slack
				},
				timeoutMs: hook.timeoutMs,
				retries: hook.retries,
				retryDelayMs: hook.retryDelayMs,
				enabled: hook.enabled,
				cwd: hook.cwd,
				maxConcurrent: hook.maxConcurrent,
				debounceMs: hook.debounceMs
			};
		}
		/** One-line summary of the non-default advanced values, for the collapsed row. */
		function advancedSummary(hook, t) {
			const parts = [];
			if (hook.enabled === false) parts.push(t("advanced.disabled"));
			if (hook.inject === true) parts.push(t("advanced.inject"));
			if (hook.timeoutMs !== void 0 && hook.timeoutMs !== 1e4) parts.push(`timeout ${hook.timeoutMs}ms`);
			if (hook.retries !== void 0 && hook.retries !== 0) parts.push(t("advanced.retries", { count: hook.retries }));
			if (hook.retryDelayMs !== void 0 && hook.retryDelayMs !== 500) parts.push(t("advanced.interval", { ms: hook.retryDelayMs }));
			if (hook.cwd !== void 0 && hook.cwd !== "") parts.push(`cwd ${hook.cwd}`);
			if (hook.projects !== void 0 && hook.projects.length > 0) parts.push(`projects ${hook.projects.join(", ")}`);
			if (hook.maxConcurrent !== void 0) parts.push(t("advanced.maxConcurrent", { count: hook.maxConcurrent }));
			if (hook.debounceMs !== void 0 && hook.debounceMs > 0) parts.push(t("advanced.debounce", { ms: hook.debounceMs }));
			return parts.length === 0 ? t("advanced.default") : t("advanced.wrapped", { parts: parts.join(" · ") });
		}
		/** Settings-slot component; the shell's slot machinery supplies the props. */
		function HooksSettingsCard({ t }) {
			const [status, setStatus] = (0, react.useState)(null);
			const [history, setHistory] = (0, react.useState)(null);
			const [historyLoaded, setHistoryLoaded] = (0, react.useState)(false);
			const [historyError, setHistoryError] = (0, react.useState)(false);
			const [historyOpen, setHistoryOpen] = useStoredBool("dsh-hooks.historyOpen");
			const [loadError, setLoadError] = (0, react.useState)(false);
			const [historyFilter, setHistoryFilterState] = (0, react.useState)(() => {
				const hookIndex = Number(loadStored("dsh-hooks.historyHook", ""));
				return {
					event: loadStored("dsh-hooks.historyEvent", ""),
					outcome: loadStored("dsh-hooks.historyOutcome", ""),
					session: loadStored("dsh-hooks.historySession", ""),
					failed: loadStored("dsh-hooks.historyFailed", "0") === "1",
					hookIndex: Number.isInteger(hookIndex) && hookIndex > 0 ? hookIndex : void 0
				};
			});
			const setHistoryFilter = (patch) => {
				setHistoryFilterState((current) => {
					const next = {
						...current,
						...patch
					};
					storeValue("dsh-hooks.historyEvent", next.event ?? "");
					storeValue("dsh-hooks.historyOutcome", next.outcome ?? "");
					storeValue("dsh-hooks.historySession", next.session ?? "");
					storeValue("dsh-hooks.historyFailed", next.failed === true ? "1" : "0");
					storeValue("dsh-hooks.historyHook", next.hookIndex !== void 0 ? String(next.hookIndex) : "");
					return next;
				});
			};
			const visibleHistory = history === null ? null : filterHistory(history, historyFilter);
			const historyFiltered = (historyFilter.event ?? "") !== "" || (historyFilter.outcome ?? "") !== "" || (historyFilter.session ?? "") !== "" || historyFilter.failed === true || historyFilter.hookIndex !== void 0;
			const [event, setEvent] = (0, react.useState)("turn/end");
			const [reason, setReason] = (0, react.useState)("completed");
			const [tool, setTool] = (0, react.useState)("");
			const [testResult, setTestResult] = (0, react.useState)(null);
			const [testError, setTestError] = (0, react.useState)(null);
			const [testBusy, setTestBusy] = (0, react.useState)(false);
			const [testOpen, setTestOpen] = useStoredBool("dsh-hooks.testOpen");
			const [notifyTestOpen, setNotifyTestOpen] = useStoredBool("dsh-hooks.notifyTestOpen");
			const [mockFields, setMockFields] = (0, react.useState)({
				runningSubagents: "",
				durationMs: "",
				usageInputTokens: "",
				usageOutputTokens: ""
			});
			const [notifyChannel, setNotifyChannel] = (0, react.useState)("webhook");
			const [notifyChannelPinned, setNotifyChannelPinned] = (0, react.useState)(false);
			const [notifyUrl, setNotifyUrl] = (0, react.useState)("");
			const [notifySlack, setNotifySlack] = (0, react.useState)(false);
			const [notifyResult, setNotifyResult] = (0, react.useState)(null);
			const [notifyBusy, setNotifyBusy] = (0, react.useState)(false);
			const [feishu, setFeishu] = (0, react.useState)(null);
			const [feishuRefreshError, setFeishuRefreshError] = (0, react.useState)(false);
			const [feishuBusy, setFeishuBusy] = (0, react.useState)(false);
			const [profile, setProfile] = (0, react.useState)(() => loadStored("dsh-hooks.profile", "web"));
			const [setupTruncate, setSetupTruncate] = (0, react.useState)(String(DEFAULT_TRUNCATE));
			const [truncateDraft, setTruncateDraft] = (0, react.useState)(null);
			const [configMessage, setConfigMessage] = (0, react.useState)(null);
			const [reconnecting, setReconnecting] = (0, react.useState)(false);
			const [feishuError, setFeishuError] = (0, react.useState)(null);
			const [testMessage, setTestMessage] = (0, react.useState)(null);
			const [countdown, setCountdown] = (0, react.useState)(null);
			const [disconnectOpen, setDisconnectOpen] = (0, react.useState)(false);
			const [disconnectRemoveHooks, setDisconnectRemoveHooks] = (0, react.useState)(true);
			/** Map the transport-failure sentinel to localized copy; server text is shown as returned. */
			const errorText = (message, fallbackKey) => message === void 0 || message === "" ? t(fallbackKey) : message === "network-error" ? t("error.network") : message;
			const [editing, setEditing] = (0, react.useState)(false);
			const [draftHooks, setDraftHooks] = (0, react.useState)([]);
			const [saveMessage, setSaveMessage] = (0, react.useState)(null);
			const [saveBusy, setSaveBusy] = (0, react.useState)(false);
			const [copiedIndex, setCopiedIndex] = (0, react.useState)(null);
			const refresh = (0, react.useCallback)(async () => {
				if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
				const [statusInfo, feishuInfo, records] = await Promise.all([
					fetchStatus(),
					fetchFeishuStatus(),
					historyOpen ? fetchHistory(200) : Promise.resolve(null)
				]);
				setStatus((current) => statusInfo ?? current);
				setFeishu((current) => feishuInfo ?? current);
				setFeishuRefreshError(feishuInfo === null);
				setLoadError(statusInfo === null && (!historyOpen || records === null));
				if (historyOpen) {
					setHistoryLoaded(true);
					setHistoryError(records === null);
					if (records !== null) setHistory(records);
				}
			}, [historyOpen]);
			(0, react.useEffect)(() => {
				refresh();
				const timer = setInterval(() => void refresh(), 5e3);
				return () => clearInterval(timer);
			}, [refresh]);
			const pending = feishu?.setup?.status === "pending";
			(0, react.useEffect)(() => {
				if (!pending) return;
				const poll = setInterval(() => void refresh(), 2e3);
				const tick = setInterval(() => {
					setCountdown(remainingSeconds(feishu?.setup?.expiresAtMs));
				}, 1e3);
				return () => {
					clearInterval(poll);
					clearInterval(tick);
				};
			}, [
				pending,
				feishu?.setup?.expiresAtMs,
				refresh
			]);
			(0, react.useEffect)(() => {
				setTestResult(null);
				setTestError(null);
			}, [
				event,
				reason,
				tool,
				mockFields
			]);
			(0, react.useEffect)(() => {
				if (notifyChannelPinned) return;
				if (feishu?.configured === true) setNotifyChannel("feishu");
				else setNotifyChannel((current) => current === "feishu" ? "webhook" : current);
			}, [feishu?.configured, notifyChannelPinned]);
			/** Numeric overrides the user actually filled in (empty inputs are skipped). */
			const testFields = () => {
				const fields = {};
				for (const [key, raw] of Object.entries(mockFields)) {
					const text = raw.trim();
					if (text === "") continue;
					const value = Number(text);
					if (Number.isFinite(value)) fields[key] = value;
				}
				return Object.keys(fields).length > 0 ? fields : void 0;
			};
			const runTest = async (execute) => {
				if (testBusy) return;
				if (execute && !window.confirm(t("test.confirmExecute"))) return;
				setTestBusy(true);
				setTestError(null);
				const result = await postTestDetailed({
					event,
					reason: event === "turn/end" && reason !== "" ? reason : void 0,
					tool: tool !== "" ? tool : void 0,
					fields: testFields(),
					execute
				});
				setTestBusy(false);
				if (!result.ok) {
					setTestResult(null);
					setTestError(errorText(result.error, "error.requestFailed"));
					return;
				}
				setTestResult(result.result);
				if (execute) refresh();
			};
			/** Download the filtered timeline as JSONL (same shape as the on-disk log). */
			const exportHistory = () => {
				const records = visibleHistory ?? [];
				if (records.length === 0) return;
				const name = historyExportName();
				const blob = new Blob([historyToJsonl(records)], { type: "application/x-ndjson" });
				const url = URL.createObjectURL(blob);
				try {
					const anchor = document.createElement("a");
					anchor.href = url;
					anchor.download = name;
					anchor.click();
				} finally {
					setTimeout(() => URL.revokeObjectURL(url), 0);
				}
			};
			const sendNotifyTest = async () => {
				if (notifyBusy) return;
				setNotifyBusy(true);
				setNotifyResult(null);
				const result = await postNotifyTest(notifyChannel, notifyUrl.trim() || void 0, notifySlack);
				setNotifyBusy(false);
				if (!result.ok) setNotifyResult({
					ok: false,
					text: errorText(result.error, "error.sendFailed")
				});
				else setNotifyResult({
					ok: true,
					text: t("notify.sent"),
					preview: result.preview
				});
			};
			/** Profile whose hooks are live — the editor target the user actually means. */
			const runningProfile = (status?.profile ?? "").trim();
			/** Selectable targets: running profile first, then every existing profile. */
			const profileOptions = () => {
				const names = /* @__PURE__ */ new Set();
				if (runningProfile !== "") names.add(runningProfile);
				for (const name of status?.profiles ?? []) names.add(name);
				if (profile.trim() !== "") names.add(profile.trim());
				return [...names].sort((a, b) => {
					if (a === runningProfile) return -1;
					if (b === runningProfile) return 1;
					return a.localeCompare(b);
				});
			};
			const chooseProfile = (name) => {
				setProfile(name);
				storeValue("dsh-hooks.profile", name);
			};
			(0, react.useEffect)(() => {
				if (runningProfile === "") return;
				if (loadStored("dsh-hooks.profile", "") !== "") return;
				setProfile(runningProfile);
				storeValue("dsh-hooks.profile", runningProfile);
			}, [runningProfile]);
			/** Live hooks that really deliver through Feishu. */
			const feishuHookCount = status?.hooks.filter((hook) => hook.notify?.channel === "feishu").length ?? 0;
			/**
			* Reminder under the profile inputs. Hooks (and the patch file they live in)
			* are per-profile while the Feishu credentials are shared under DSH_HOME, so
			* the panel must say which profile it is looking at — otherwise a connected
			* Feishu plus a `web` target silently leaves the running profile untouched.
			*/
			const profileHint = () => {
				const target = profile.trim();
				if (runningProfile === "") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "dh-feishu-hint",
					children: t("profile.hintScope")
				});
				if (target !== "" && target !== runningProfile) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dh-feishu-warn",
					children: [
						t("profile.diffPrefix"),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: runningProfile }),
						t("profile.diffMiddle"),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: target }),
						t("profile.diffSuffix", { target })
					]
				});
				return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "dh-feishu-hint",
					children: t("profile.hintRunning", { profile: runningProfile })
				});
			};
			/**
			* Append the default Feishu hooks that are missing from the running profile.
			* Appending (instead of replacing the list) keeps the user's existing run /
			* webhook hooks intact — the old button overwrote them with the five
			* defaults.
			*/
			const writeFeishuHooks = async () => {
				if (feishuBusy) return;
				const target = runningProfile !== "" ? runningProfile : profile.trim() !== "" ? profile.trim() : "web";
				const source = target === runningProfile ? (status?.hooks ?? []).map(descriptorToDraft) : [];
				const missing = DEFAULT_FEISHU_HOOKS.filter((candidate) => !source.some((hook) => hook.on === candidate.on && (hook.when ?? "") === (candidate.when ?? "") && hook.notify?.channel === "feishu"));
				if (missing.length === 0) {
					setConfigMessage({
						ok: true,
						text: t("feishu.addedHooks")
					});
					return;
				}
				setFeishuBusy(true);
				setConfigMessage(null);
				const result = await postHooksSave(target, [...source, ...missing]);
				setFeishuBusy(false);
				if (!result.ok) {
					setConfigMessage({
						ok: false,
						text: errorText(result.error, "error.writeFailed")
					});
					return;
				}
				setConfigMessage({
					ok: true,
					text: t("feishu.addedSuccess", {
						added: missing.length,
						total: result.hookCount ?? source.length + missing.length,
						profile: target
					})
				});
				refresh();
			};
			const connectFeishu = async () => {
				if (feishuBusy) return;
				setFeishuError(null);
				setTestMessage(null);
				setConfigMessage(null);
				setCountdown(null);
				const parsed = Number(setupTruncate);
				setFeishuBusy(true);
				const result = await postFeishuSetup(profile.trim() !== "" ? profile.trim() : "web", Number.isFinite(parsed) ? parsed : void 0);
				setFeishuBusy(false);
				if (!result.ok) {
					setFeishuError(errorText(result.error, "error.startScanFailed"));
					return;
				}
				if (result.setup !== void 0) {
					setFeishu({
						configured: false,
						appId: null,
						targetKind: null,
						target: null,
						setup: result.setup,
						resultMaxChars: Number.isFinite(parsed) ? parsed : DEFAULT_TRUNCATE,
						preview: ""
					});
					setFeishuRefreshError(false);
					setCountdown(remainingSeconds(result.setup.expiresAtMs));
				}
			};
			const cancelFeishu = async () => {
				if (feishuBusy) return;
				setFeishuBusy(true);
				await postFeishuCancel();
				setFeishuBusy(false);
				refresh();
			};
			const sendTestCard = async () => {
				if (feishuBusy) return;
				setTestMessage(null);
				setFeishuError(null);
				setFeishuBusy(true);
				const result = await postFeishuTest();
				setFeishuBusy(false);
				if (!result.ok) setFeishuError(errorText(result.error, "error.sendFailed"));
				else setTestMessage(t("feishu.testSent"));
			};
			const saveTruncate = async () => {
				if (feishuBusy) return;
				const raw = truncateDraft ?? String(feishu?.resultMaxChars ?? DEFAULT_TRUNCATE);
				if (raw.trim() === "") {
					setConfigMessage({
						ok: false,
						text: t("feishu.enterNumber")
					});
					return;
				}
				const value = Number(raw);
				if (!Number.isFinite(value)) {
					setConfigMessage({
						ok: false,
						text: t("feishu.enterNumber")
					});
					return;
				}
				setFeishuBusy(true);
				const result = await postFeishuConfig(value);
				setFeishuBusy(false);
				if (!result.ok) {
					setConfigMessage({
						ok: false,
						text: errorText(result.error, "error.saveFailed")
					});
					return;
				}
				setTruncateDraft(null);
				setConfigMessage({
					ok: true,
					text: t("feishu.truncateSaved", { chars: result.resultMaxChars ?? value })
				});
				refresh();
			};
			const disconnectFeishu = async () => {
				if (feishuBusy) return;
				setFeishuError(null);
				setFeishuBusy(true);
				const result = await postFeishuDisconnect(profile.trim() !== "" ? profile.trim() : "web", disconnectRemoveHooks);
				setFeishuBusy(false);
				if (!result.ok) setFeishuError(errorText(result.error, "error.disconnectFailed"));
				else {
					setConfigMessage({
						ok: true,
						text: t("feishu.disconnected")
					});
					setDisconnectOpen(false);
				}
				refresh();
			};
			const startEdit = () => {
				if (editing) {
					setEditing(false);
					setDraftHooks([]);
					setSaveMessage(null);
					return;
				}
				setDraftHooks((status?.hooks ?? []).map(descriptorToDraft));
				setSaveMessage(null);
				setEditing(true);
			};
			const patchDraft = (index, patch) => {
				setDraftHooks((list) => list.map((hook, i) => i === index ? {
					...hook,
					...patch
				} : hook));
			};
			const patchAction = (index, channel) => {
				setDraftHooks((list) => list.map((hook, i) => {
					if (i !== index) return hook;
					if (channel === "") return {
						...hook,
						notify: null,
						run: hook.run ?? ""
					};
					if (channel === "feishu") return {
						...hook,
						notify: { channel: "feishu" },
						run: void 0,
						inject: void 0
					};
					return {
						...hook,
						notify: {
							channel,
							url: hook.notify?.url,
							slack: hook.notify?.slack
						},
						run: void 0,
						inject: void 0
					};
				}));
			};
			const patchMatchKey = (index, oldKey, newKey) => {
				setDraftHooks((list) => list.map((hook, i) => {
					if (i !== index || hook.match === void 0) return hook;
					const match = { ...hook.match };
					if (oldKey !== newKey) {
						delete match[oldKey];
						if (newKey !== "") match[newKey] = hook.match[oldKey];
					}
					return {
						...hook,
						match
					};
				}));
			};
			const patchMatchValue = (index, field, value) => {
				setDraftHooks((list) => list.map((hook, i) => i === index ? {
					...hook,
					match: {
						...hook.match ?? {},
						[field]: value
					}
				} : hook));
			};
			const removeMatch = (index, field) => {
				setDraftHooks((list) => list.map((hook, i) => {
					if (i !== index || hook.match === void 0) return hook;
					const match = { ...hook.match };
					delete match[field];
					return {
						...hook,
						match
					};
				}));
			};
			const addMatch = (index) => {
				setDraftHooks((list) => list.map((hook, i) => {
					if (i !== index) return hook;
					const match = { ...hook.match ?? {} };
					let n = Object.keys(match).length + 1;
					let key = `field${n}`;
					while (key in match) key = `field${++n}`;
					match[key] = "";
					return {
						...hook,
						match
					};
				}));
			};
			const removeDraft = (index) => {
				setDraftHooks((list) => list.filter((_, i) => i !== index));
			};
			const saveHooks = async () => {
				if (saveBusy) return;
				const wire = draftHooks.map(toWire);
				for (const [i, hook] of wire.entries()) {
					if ((hook.run === void 0 || hook.run === "") && (hook.notify === void 0 || hook.notify === null)) {
						setSaveMessage({
							ok: false,
							text: t("hooks.saveNeedAction", { index: i + 1 })
						});
						return;
					}
					if (hook.inject === true && (hook.on !== "SessionStart" || hook.notify !== void 0 && hook.notify !== null)) {
						setSaveMessage({
							ok: false,
							text: t("hooks.saveInjectInvalid", { index: i + 1 })
						});
						return;
					}
				}
				setSaveBusy(true);
				const target = profile.trim() !== "" ? profile.trim() : "web";
				const result = await postHooksSave(target, wire);
				setSaveBusy(false);
				if (!result.ok) {
					setSaveMessage({
						ok: false,
						text: errorText(result.error, "error.saveFailed")
					});
					return;
				}
				const detail = result.patchFile !== void 0 ? `${t("hooks.writeFile", { file: result.patchFile })}${result.backupPath !== void 0 ? `\n${t("hooks.backupFile", { file: result.backupPath })}` : ""}` : void 0;
				setSaveMessage({
					ok: true,
					text: t("hooks.saveSuccess", {
						count: result.hookCount ?? wire.length,
						profile: target
					}),
					detail
				});
				setEditing(false);
				setDraftHooks([]);
				refresh();
			};
			/** Open the timeline filtered to one hook (records now carry `hookIndex`). */
			const openHookHistory = (hookIndex) => {
				setHistoryFilter({
					event: "",
					outcome: "",
					session: "",
					failed: false,
					hookIndex
				});
				setHistoryOpen(true);
				scrollToHistory();
			};
			/** Header failure badge → timeline filtered to failures and timeouts. */
			const showFailures = () => {
				setHistoryFilter({
					event: "",
					outcome: "",
					session: "",
					failed: true,
					hookIndex: void 0
				});
				setHistoryOpen(true);
				scrollToHistory();
			};
			function scrollToHistory() {
				setTimeout(() => {
					document.getElementById("dsh-hooks-history")?.scrollIntoView({
						block: "nearest",
						behavior: "smooth"
					});
				}, 60);
			}
			const copyHookYaml = async (hook, index) => {
				if (await copyText(hookToYaml(hook))) {
					setCopiedIndex(index);
					setTimeout(() => setCopiedIndex((current) => current === index ? null : current), 1500);
				}
			};
			const truncateValue = truncateDraft ?? String(feishu?.resultMaxChars ?? DEFAULT_TRUNCATE);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dh-card",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "dh-card-head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dh-card-title",
							children: "dsh-hooks"
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dh-badges",
							children: status !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: "dh-badge",
									children: ["v", status.version]
								}),
								status.profile !== void 0 && status.profile !== "" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: "dh-badge",
									children: [status.profile, " profile"]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dh-badge",
									children: t("badge.hooks", { count: status.hookCount })
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dh-badge",
									children: t("badge.records", { count: status.historyCount })
								}),
								status.stats.inFlight > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dh-badge",
									children: t("badge.running", { count: status.stats.inFlight })
								}),
								status.stats.recentFailures > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dh-badge dh-badge-bad dh-badge-button",
									title: t("badge.failuresTitle"),
									onClick: showFailures,
									children: t("badge.failures", { count: status.stats.recentFailures })
								})
							] })
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dh-profile",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dh-field dh-field-narrow",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dh-field-label",
								children: t("profile.label")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								className: "dh-select",
								value: profile,
								title: t("profile.selectTitle"),
								onChange: (e) => chooseProfile(e.target.value),
								children: [profile === "" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: "",
									disabled: true,
									children: t("profile.selectPlaceholder")
								}), profileOptions().map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: name,
									children: name === runningProfile ? t("profile.runningSuffix", { name }) : name
								}, name))]
							})]
						}), profileHint()]
					}),
					loadError && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dh-error-banner",
						role: "alert",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("error.routeUnreachable") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dh-button dh-error-retry",
							onClick: () => {
								setLoadError(false);
								refresh();
							},
							children: t("common.retry")
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: "dh-section",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dh-section-head",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("h3", {
									className: "dh-section-title",
									children: [t("hooks.title"), status !== null ? ` · ${status.hookCount}` : ""]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dh-button dh-toggle",
									onClick: startEdit,
									children: editing ? t("hooks.cancelEdit") : t("hooks.edit")
								})]
							}),
							!editing && saveMessage !== null && saveMessage.ok && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dh-test-line dh-test-line-match",
								role: "status",
								children: [saveMessage.text, saveMessage.detail !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dh-save-detail",
									children: saveMessage.detail
								})]
							}),
							editing ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dh-hook-editor",
								children: [
									draftHooks.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dh-empty",
										children: t("hooks.emptyEditor")
									}),
									draftHooks.map((hook, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dh-hook dh-hook-editing",
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dh-test-row",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
														className: "dh-field",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: "dh-field-label",
															children: t("hooks.eventLabel")
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
															className: "dh-select",
															value: hook.on,
															onChange: (e) => patchDraft(index, {
																on: e.target.value,
																when: e.target.value === "turn/end" ? hook.when : void 0,
																inject: e.target.value === "SessionStart" ? hook.inject : void 0
															}),
															children: EVENTS.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																value: name,
																children: name
															}, name))
														})]
													}),
													hook.on === "turn/end" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
														className: "dh-field",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: "dh-field-label",
															children: t("hooks.whenLabel")
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
															className: "dh-select",
															value: hook.when ?? "",
															onChange: (e) => patchDraft(index, { when: e.target.value === "" ? void 0 : e.target.value }),
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																value: "",
																children: t("hooks.whenAll")
															}), TURN_END_REASONS.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																value: name,
																children: name
															}, name))]
														})]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
														className: "dh-field",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: "dh-field-label",
															children: t("hooks.actionLabel")
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
															className: "dh-select",
															value: hook.notify !== void 0 && hook.notify !== null ? hook.notify.channel : "",
															onChange: (e) => patchAction(index, e.target.value),
															children: [
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																	value: "",
																	children: t("hooks.actionRun")
																}),
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																	value: "webhook",
																	children: t("hooks.actionWebhook")
																}),
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																	value: "desktop",
																	children: t("hooks.actionDesktop")
																}),
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																	value: "feishu",
																	children: t("hooks.actionFeishu")
																})
															]
														})]
													})
												]
											}),
											hook.notify !== void 0 && hook.notify !== null ? hook.notify.channel === "webhook" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dh-test-row",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
													className: "dh-field",
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dh-field-label",
														children: t("hooks.urlLabel")
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														className: "dh-input",
														value: hook.notify.url ?? "",
														onChange: (e) => patchDraft(index, { notify: {
															...hook.notify,
															url: e.target.value
														} }),
														placeholder: "https://hooks.slack.com/…"
													})]
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
													className: "dh-check",
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														type: "checkbox",
														checked: hook.notify.slack === true,
														onChange: (e) => patchDraft(index, { notify: {
															...hook.notify,
															slack: e.target.checked
														} })
													}), t("hooks.slackSummary")]
												})]
											}) : hook.notify.channel === "feishu" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "dh-feishu-hint",
												children: t("hooks.feishuHint")
											}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "dh-feishu-hint",
												children: t("hooks.desktopHint")
											}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												className: "dh-input",
												value: hook.run ?? "",
												onChange: (e) => patchDraft(index, { run: e.target.value }),
												placeholder: "node notify-feishu.mjs"
											}),
											Object.entries(hook.match ?? {}).map(([field, pattern], mi) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dh-test-row",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														className: "dh-input dh-match-key",
														value: field,
														onChange: (e) => patchMatchKey(index, field, e.target.value),
														placeholder: t("hooks.matchKeyPlaceholder")
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														className: "dh-input",
														value: pattern,
														onChange: (e) => patchMatchValue(index, field, e.target.value),
														placeholder: t("hooks.matchValuePlaceholder")
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dh-button",
														"aria-label": t("hooks.removeMatchAria", { field }),
														onClick: () => removeMatch(index, field),
														children: "×"
													})
												]
											}, mi)),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dh-test-row dh-hook-actions",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dh-button dh-button-small",
														onClick: () => addMatch(index),
														children: t("hooks.addMatch")
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
														className: "dh-feishu-hint",
														children: [t("hooks.advancedPrefix"), advancedSummary(hook, t)]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dh-button dh-button-small dh-button-danger",
														onClick: () => removeDraft(index),
														children: t("hooks.delete")
													})
												]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
												className: "dh-advanced",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: t("hooks.advancedOptions") }),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "dh-test-row",
														children: [
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
																className: "dh-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dh-field-label",
																	children: "timeoutMs"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																	className: "dh-input",
																	type: "number",
																	value: hook.timeoutMs ?? "",
																	onChange: (e) => patchDraft(index, { timeoutMs: parseNum(e.target.value) }),
																	placeholder: "10000"
																})]
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
																className: "dh-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dh-field-label",
																	children: "retries"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																	className: "dh-input",
																	type: "number",
																	value: hook.retries ?? "",
																	onChange: (e) => patchDraft(index, { retries: parseNum(e.target.value) }),
																	placeholder: "0"
																})]
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
																className: "dh-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dh-field-label",
																	children: "retryDelayMs"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																	className: "dh-input",
																	type: "number",
																	value: hook.retryDelayMs ?? "",
																	onChange: (e) => patchDraft(index, { retryDelayMs: parseNum(e.target.value) }),
																	placeholder: "500"
																})]
															})
														]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "dh-test-row",
														children: [
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
																className: "dh-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dh-field-label",
																	children: "enabled"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
																	className: "dh-select",
																	value: hook.enabled === false ? "false" : "true",
																	onChange: (e) => patchDraft(index, { enabled: e.target.value === "true" }),
																	children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																		value: "true",
																		children: t("hooks.enable")
																	}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																		value: "false",
																		children: t("hooks.disable")
																	})]
																})]
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
																className: "dh-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dh-field-label",
																	children: "cwd"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																	className: "dh-input",
																	value: hook.cwd ?? "",
																	onChange: (e) => patchDraft(index, { cwd: e.target.value }),
																	placeholder: t("hooks.cwdPlaceholder")
																})]
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
																className: "dh-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dh-field-label",
																	children: "maxConcurrent"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																	className: "dh-input",
																	type: "number",
																	value: hook.maxConcurrent ?? "",
																	onChange: (e) => patchDraft(index, { maxConcurrent: parseNum(e.target.value) }),
																	placeholder: t("hooks.maxConcurrentPlaceholder")
																})]
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
																className: "dh-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "dh-field-label",
																	children: "debounceMs"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																	className: "dh-input",
																	type: "number",
																	value: hook.debounceMs ?? "",
																	onChange: (e) => patchDraft(index, { debounceMs: parseNum(e.target.value) }),
																	placeholder: "0"
																})]
															})
														]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
														className: "dh-test-row",
														children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
															className: "dh-field",
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "dh-field-label",
																children: "projects"
															}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																className: "dh-input",
																defaultValue: (hook.projects ?? []).join(", "),
																onChange: (e) => {
																	const projects = e.target.value.split(",").map((part) => part.trim()).filter((part) => part !== "");
																	patchDraft(index, { projects: projects.length > 0 ? projects : void 0 });
																},
																placeholder: "~/work/*, /path/to/repo"
															})]
														})
													}),
													hook.on === "SessionStart" && (hook.notify === void 0 || hook.notify === null) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
														className: "dh-test-row",
														children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
															className: "dh-check",
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																type: "checkbox",
																checked: hook.inject === true,
																onChange: (e) => patchDraft(index, { inject: e.target.checked ? true : void 0 })
															}), t("hooks.injectLabel")]
														})
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
														className: "dh-feishu-hint",
														children: t("hooks.injectHint")
													})] })
												]
											})
										]
									}, index)),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dh-buttons",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dh-button",
											onClick: () => setDraftHooks((list) => [...list, { ...NEW_HOOK }]),
											children: t("hooks.add")
										})
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dh-buttons",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dh-button dh-button-primary",
											disabled: saveBusy,
											onClick: () => void saveHooks(),
											children: saveBusy ? t("hooks.saving") : t("hooks.save")
										})
									}),
									saveMessage !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: saveMessage.ok ? "dh-test-line dh-test-line-match" : "dh-feishu-error",
										role: "status",
										children: [saveMessage.text, saveMessage.detail !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-save-detail",
											children: saveMessage.detail
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dh-feishu-hint",
										children: t("hooks.saveHint")
									})
								]
							}) : status === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dh-empty",
								children: t("hooks.loading")
							}) : status.hooks.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dh-empty",
								children: t("hooks.empty")
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dh-hook-list",
								children: status.hooks.map((hook) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: `dh-hook${hook.enabled === false ? " dh-hook-disabled" : ""}`,
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-hook-head",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
													className: "dh-hook-event",
													children: [
														"[",
														hook.index,
														"] ",
														hook.on,
														hook.when !== void 0 && hook.when !== "" ? ` · ${hook.when}` : ""
													]
												}),
												hook.enabled === false && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dh-badge dh-badge-neutral",
													children: t("hooks.disabledBadge")
												}),
												hook.inject === true && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dh-badge dh-badge-neutral",
													children: t("hooks.injectBadge")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dh-hook-action",
													title: hook.run ?? `notify:${hook.notify?.channel}`,
													children: hook.run !== void 0 && hook.run !== "" ? `run: ${hook.run}` : `notify: ${hook.notify?.channel ?? "?"}${hook.notify?.url ? ` ${hook.notify.url}` : ""}${hook.notify?.slack ? " (slack)" : ""}`
												})
											]
										}),
										hook.match !== void 0 && Object.keys(hook.match).length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-hook-match",
											children: Object.entries(hook.match).map(([field, pattern]) => /^([<>]=?|=)\s*-?\d/.test(pattern) ? `${field} ${pattern}` : `${field} =~ /${pattern}/`).join(t("hooks.matchSeparator"))
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-hook-meta",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dh-button dh-button-small",
													onClick: () => void copyHookYaml(hook, hook.index),
													children: copiedIndex === hook.index ? t("hooks.copied") : t("hooks.copyYaml")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dh-button dh-button-small",
													onClick: () => openHookHistory(hook.index),
													children: t("hooks.history")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
													className: "dh-feishu-hint",
													children: [
														"timeout ",
														hook.timeoutMs ?? 1e4,
														"ms · retries ",
														hook.retries ?? 0,
														hook.cwd !== void 0 && hook.cwd !== "" ? ` · cwd: ${hook.cwd}` : "",
														hook.projects !== void 0 && hook.projects.length > 0 ? ` · projects: ${hook.projects.join(", ")}` : "",
														hook.maxConcurrent !== void 0 ? t("hooks.metaConcurrency", { count: hook.maxConcurrent }) : "",
														hook.debounceMs !== void 0 && hook.debounceMs > 0 ? t("hooks.metaDebounce", { ms: hook.debounceMs }) : ""
													]
												})
											]
										})
									]
								}, hook.index))
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: "dh-section",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
							className: "dh-section-title",
							children: t("feishu.title")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dh-feishu",
							children: [
								feishuRefreshError && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-error-banner",
									role: "alert",
									children: [feishu !== null ? t("feishu.refreshFailedStale") : t("feishu.refreshFailed"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dh-button dh-error-retry",
										onClick: () => void refresh(),
										children: t("common.retry")
									})]
								}),
								feishu === null ? feishuRefreshError ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dh-empty",
									children: t("feishu.loading")
								}) : pending ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-feishu-qr",
									children: [
										feishu.setup?.qrDataUrl !== void 0 && feishu.setup?.qrDataUrl !== "" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("img", {
											className: "dh-feishu-qr-img",
											src: feishu.setup.qrDataUrl,
											alt: t("feishu.qrAlt")
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
											className: "dh-feishu-link",
											href: feishu.setup?.qrUrl,
											target: "_blank",
											rel: "noreferrer",
											children: t("feishu.openAuthLink")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-feishu-line",
											children: [t("feishu.scanPrompt"), countdown !== null && countdown > 0 ? t("feishu.scanValid", { seconds: countdown }) : ""]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-buttons",
											children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dh-button",
												disabled: feishuBusy,
												onClick: () => void cancelFeishu(),
												children: t("common.cancel")
											})
										})
									]
								}) : feishu.configured && !reconnecting ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-feishu-status",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-feishu-line dh-feishu-ok",
											children: [t("feishu.connected", { appId: feishu.appId ?? "?" }), feishu.targetKind !== null && feishu.target !== null ? t("feishu.receiverSuffix", {
												kind: feishu.targetKind,
												target: feishu.target
											}) : ""]
										}),
										status !== null && feishuHookCount === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-feishu-warn",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [t("feishu.noHooksWarning", { profile: runningProfile !== "" ? runningProfile : t("feishu.unknownProfile") }), status.hookCount > 0 ? t("feishu.noHooksHint") : ""] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dh-button dh-button-primary",
												disabled: feishuBusy,
												onClick: () => void writeFeishuHooks(),
												children: t("feishu.addDefaultHooks")
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-feishu-row",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
												className: "dh-field dh-field-narrow",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dh-field-label",
													children: t("feishu.truncateLabel")
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
													className: "dh-input",
													type: "number",
													min: 50,
													max: 5e3,
													value: truncateValue,
													onChange: (e) => setTruncateDraft(e.target.value)
												})]
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dh-button",
												disabled: feishuBusy,
												onClick: () => void saveTruncate(),
												children: t("feishu.save")
											})]
										}),
										feishu.preview !== void 0 && feishu.preview !== "" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-feishu-preview",
											title: t("feishu.previewTitle"),
											children: t("feishu.previewLabel", { preview: feishu.preview })
										}),
										disconnectOpen ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-feishu-warn",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { children: t("feishu.disconnectConfirm") }),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
													className: "dh-check",
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														type: "checkbox",
														checked: disconnectRemoveHooks,
														onChange: (e) => setDisconnectRemoveHooks(e.target.checked)
													}), t("feishu.disconnectRemoveHooks")]
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													className: "dh-buttons",
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dh-button dh-button-danger",
														disabled: feishuBusy,
														onClick: () => void disconnectFeishu(),
														children: feishuBusy ? t("feishu.disconnecting") : t("feishu.confirmDisconnect")
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: "dh-button",
														onClick: () => setDisconnectOpen(false),
														children: t("common.cancel")
													})]
												})
											]
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-buttons",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dh-button dh-button-primary",
													disabled: feishuBusy,
													onClick: () => void sendTestCard(),
													children: feishuBusy ? t("feishu.processing") : t("feishu.sendTestCard")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dh-button",
													onClick: () => setReconnecting(true),
													children: t("feishu.reconnect")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dh-button dh-button-danger",
													onClick: () => setDisconnectOpen(true),
													children: t("feishu.disconnect")
												})
											]
										}),
										testMessage !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-feishu-line dh-feishu-ok",
											role: "status",
											children: testMessage
										}),
										feishuError !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-feishu-error",
											role: "alert",
											children: feishuError
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-feishu-hint",
											children: t("feishu.hintTruncateReconnect")
										})
									]
								}) : feishu.setup?.status === "failed" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-feishu-status",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dh-feishu-error",
										role: "alert",
										children: t("feishu.connectFailed", { error: feishu.setup.error ?? t("feishu.unknownError") })
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dh-buttons",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dh-button dh-button-primary",
											disabled: feishuBusy,
											onClick: () => void connectFeishu(),
											children: feishuBusy ? t("feishu.starting") : t("common.retry")
										})
									})]
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-feishu-form",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-test-row",
											children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
												className: "dh-field dh-field-narrow",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dh-field-label",
													children: t("feishu.truncateLabelShort")
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
													className: "dh-input",
													type: "number",
													min: 50,
													max: 5e3,
													value: setupTruncate,
													onChange: (e) => setSetupTruncate(e.target.value)
												})]
											})
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-buttons",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dh-button dh-button-primary",
												disabled: feishuBusy,
												onClick: () => void connectFeishu(),
												children: feishuBusy ? t("feishu.startingScan") : t("feishu.scanConnect")
											}), reconnecting && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dh-button",
												onClick: () => setReconnecting(false),
												children: t("feishu.back")
											})]
										}),
										feishuError !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-feishu-error",
											role: "alert",
											children: feishuError
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dh-feishu-hint",
											children: t("feishu.formHint")
										})
									]
								}),
								configMessage !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: configMessage.ok ? "dh-feishu-line dh-feishu-ok" : "dh-feishu-error",
									role: "status",
									children: configMessage.text
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: "dh-section",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dh-section-head",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: "dh-section-title",
								children: t("test.title")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dh-button dh-toggle",
								"aria-expanded": testOpen,
								onClick: () => setTestOpen(!testOpen),
								children: testOpen ? t("actions.collapse") : t("actions.expand")
							})]
						}), testOpen && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dh-test-form",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-test-row",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
											className: "dh-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dh-field-label",
												children: t("hooks.eventLabel")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
												className: "dh-select",
												value: event,
												onChange: (e) => setEvent(e.target.value),
												children: EVENTS.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
													value: name,
													children: name
												}, name))
											})]
										}),
										event === "turn/end" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
											className: "dh-field",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dh-field-label",
													children: "reason"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
													className: "dh-input",
													list: "dh-turn-end-reasons",
													value: reason,
													onChange: (e) => setReason(e.target.value),
													placeholder: "completed"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("datalist", {
													id: "dh-turn-end-reasons",
													children: TURN_END_REASONS.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", { value: name }, name))
												})
											]
										}),
										(event === "tool/call" || event === "tool/result") && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
											className: "dh-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dh-field-label",
												children: t("test.toolLabel")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												className: "dh-input",
												value: tool,
												onChange: (e) => setTool(e.target.value),
												placeholder: "pwsh"
											})]
										})
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
									className: "dh-advanced",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: t("test.mockSummary") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dh-test-row",
										children: [
											[
												"runningSubagents",
												"runningSubagents",
												"0"
											],
											[
												"durationMs",
												"durationMs",
												"1200"
											],
											[
												"usageInputTokens",
												t("test.mockUsageInput"),
												"120000"
											],
											[
												"usageOutputTokens",
												t("test.mockUsageOutput"),
												"45000"
											]
										].map(([key, label, placeholder]) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
											className: "dh-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dh-field-label",
												children: label
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												className: "dh-input",
												value: mockFields[key],
												inputMode: "numeric",
												onChange: (e) => setMockFields((current) => ({
													...current,
													[key]: e.target.value
												})),
												placeholder
											})]
										}, key))
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-buttons",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dh-button",
										disabled: testBusy,
										onClick: () => void runTest(false),
										children: testBusy ? t("test.simulating") : t("test.simulate")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dh-button dh-button-primary",
										disabled: testBusy,
										onClick: () => void runTest(true),
										children: t("test.execute")
									})]
								}),
								testError !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dh-error-banner",
									role: "alert",
									children: t("test.failed", { error: testError })
								}),
								testResult !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-test-results",
									role: "status",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-test-line",
											children: [t("test.summary", {
												event: testResult.event,
												matched: testResult.matched,
												total: testResult.total
											}), testResult.executed ? t("test.executedSuffix") : ""]
										}),
										testResult.fields !== void 0 && Object.keys(testResult.fields).length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dh-feishu-hint",
											children: [t("test.simulatedFields"), Object.entries(testResult.fields).map(([key, value]) => `${key}=${value}`).join(" · ")]
										}),
										testResult.lines.map((line) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: `dh-test-line ${line.matched ? "dh-test-line-match" : "dh-test-line-skip"}`,
											children: [
												line.matched ? "✅" : "⏭",
												" [",
												line.index,
												"] ",
												line.summary,
												!line.matched && line.why !== "" ? ` —— ${line.why}` : ""
											]
										}, line.index))
									]
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: "dh-section",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dh-section-head",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: "dh-section-title",
								children: t("notify.title")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dh-button dh-toggle",
								"aria-expanded": notifyTestOpen,
								onClick: () => setNotifyTestOpen(!notifyTestOpen),
								children: notifyTestOpen ? t("actions.collapse") : t("actions.expand")
							})]
						}), notifyTestOpen && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dh-test-form",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dh-test-row",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: "dh-field",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dh-field-label",
											children: t("notify.channelLabel")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
											className: "dh-select",
											value: notifyChannel,
											onChange: (e) => {
												setNotifyChannel(e.target.value);
												setNotifyChannelPinned(true);
											},
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
													value: "webhook",
													children: t("notify.channelWebhook")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
													value: "desktop",
													children: t("notify.channelDesktop")
												}),
												feishu?.configured === true && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
													value: "feishu",
													children: t("notify.channelFeishu")
												})
											]
										})]
									}), notifyChannel === "webhook" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: "dh-field",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dh-field-label",
											children: t("hooks.urlLabel")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											className: "dh-input",
											value: notifyUrl,
											onChange: (e) => setNotifyUrl(e.target.value),
											placeholder: "https://hooks.slack.com/…"
										})]
									})]
								}),
								notifyChannel === "webhook" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
									className: "dh-check",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "checkbox",
										checked: notifySlack,
										onChange: (e) => setNotifySlack(e.target.checked)
									}), t("notify.slackStyle")]
								}),
								notifyChannel === "feishu" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dh-feishu-hint",
									children: t("notify.feishuHint")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dh-buttons",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dh-button dh-button-primary",
										disabled: notifyBusy,
										onClick: () => void sendNotifyTest(),
										children: notifyBusy ? t("notify.sending") : t("notify.send")
									})
								}),
								notifyResult !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									role: "status",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: notifyResult.ok ? "dh-test-line dh-test-line-match" : "dh-feishu-error",
										children: notifyResult.text
									}), notifyResult.ok && notifyResult.preview !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dh-feishu-hint",
										children: [t("notify.preview"), notifyResult.preview]
									})]
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: "dh-section",
						id: "dsh-hooks-history",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dh-section-head",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("h3", {
									className: "dh-section-title",
									children: [t("history.title"), status !== null ? t("history.titleTotal", { count: status.historyCount }) : ""]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dh-button dh-toggle",
									onClick: () => setHistoryOpen(!historyOpen),
									"aria-expanded": historyOpen,
									children: historyOpen ? t("actions.collapse") : t("actions.expand")
								})]
							}),
							historyOpen && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dh-test-row dh-history-filters",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: "dh-field",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dh-field-label",
											children: t("hooks.eventLabel")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
											className: "dh-select",
											value: historyFilter.event ?? "",
											onChange: (e) => setHistoryFilter({ event: e.target.value }),
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: "",
												children: t("history.all")
											}), EVENTS.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: name,
												children: name
											}, name))]
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: "dh-field",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dh-field-label",
											children: t("history.outcomeLabel")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
											className: "dh-select",
											value: historyFilter.outcome ?? "",
											onChange: (e) => setHistoryFilter({ outcome: e.target.value }),
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: "",
												children: t("history.all")
											}), HISTORY_OUTCOMES.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: name,
												children: outcomeLabel(name, t)
											}, name))]
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: "dh-field",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dh-field-label",
											children: t("history.sessionLabel")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											className: "dh-input",
											value: historyFilter.session ?? "",
											onChange: (e) => setHistoryFilter({ session: e.target.value }),
											placeholder: t("history.sessionPlaceholder")
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: "dh-check",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											type: "checkbox",
											checked: historyFilter.failed === true,
											onChange: (e) => setHistoryFilter({ failed: e.target.checked })
										}), t("history.onlyFailed")]
									}),
									historyFilter.hookIndex !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: "dh-filter-chip",
										children: [
											"hook #",
											historyFilter.hookIndex,
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												"aria-label": t("history.clearHookFilterAria"),
												onClick: () => setHistoryFilter({ hookIndex: void 0 }),
												children: "×"
											})
										]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dh-buttons",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dh-button",
											disabled: !historyFiltered,
											onClick: () => setHistoryFilter({
												event: "",
												outcome: "",
												session: "",
												failed: false,
												hookIndex: void 0
											}),
											children: t("history.clearFilters")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dh-button",
											disabled: (visibleHistory ?? []).length === 0,
											onClick: exportHistory,
											children: t("history.exportJsonl")
										})]
									})
								]
							}),
							historyOpen && historyError && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dh-error-banner",
								role: "alert",
								children: [history !== null ? t("history.refreshFailedStale") : t("history.refreshFailed"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dh-button dh-error-retry",
									onClick: () => void refresh(),
									children: t("common.retry")
								})]
							}),
							historyOpen && history !== null && history.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dh-history-count",
								children: [t("history.count", {
									shown: visibleHistory?.length ?? 0,
									total: history.length
								}), historyFiltered ? t("history.filteredSuffix") : ""]
							}),
							historyOpen && (history === null ? historyError ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dh-empty",
								children: t("hooks.loading")
							}) : history.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dh-empty",
								children: t("history.empty")
							}) : (visibleHistory ?? []).length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dh-empty",
								children: t("history.noMatches")
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dh-timeline",
								children: [...visibleHistory ?? []].reverse().map((record, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dh-record",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dh-record-main",
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dh-record-top",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dh-record-time",
														children: formatHistoryTime(record.ts)
													}),
													record.hookIndex !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
														className: "dh-record-hook",
														children: ["#", record.hookIndex]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dh-record-event",
														children: record.event
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: `dh-outcome ${outcomeClass(record.outcome)}`,
														children: outcomeLabel(record.outcome, t)
													})
												]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "dh-record-command",
												title: record.command,
												children: record.command
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "dh-record-meta",
												children: [
													record.sessionName !== void 0 && record.sessionName !== "" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "dh-record-session",
														children: record.sessionName
													}),
													record.durationMs !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("history.duration", { duration: formatDuration(record.durationMs) }) }),
													record.exitCode !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("history.exitCode", { code: record.exitCode }) })
												]
											}),
											record.error !== void 0 && record.error !== "" && (record.error.length > 120 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
												className: "dh-record-error-details",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: t("history.errorDetails", { count: record.error.length }) }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
													className: "dh-record-error",
													children: record.error
												})]
											}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "dh-record-error",
												children: record.error
											}))
										]
									})
								}, `${record.ts}-${index}`))
							}))
						]
					})
				]
			});
		}
		/** Seconds until the QR expires, or null when unknown/expired. */
		function remainingSeconds(expiresAtMs) {
			if (expiresAtMs === void 0) return null;
			return Math.max(0, Math.round((expiresAtMs - Date.now()) / 1e3));
		}
		function outcomeClass(outcome) {
			switch (outcomeTone(outcome)) {
				case "ok": return "dh-outcome-ok";
				case "bad": return "dh-outcome-bad";
				case "warn": return "dh-outcome-warn";
				default: return "dh-outcome-neutral";
			}
		}
		//#endregion
		//#region src/client/i18n.ts
		const DSH_HOOKS_LOCALE_NS = "dshHooks";
		const dshHooksZh = {
			"nav.label": "Hooks 设置",
			"common.retry": "重试",
			"common.cancel": "取消",
			"error.network": "网络请求失败",
			"error.requestFailed": "请求失败",
			"error.saveFailed": "保存失败",
			"error.sendFailed": "发送失败",
			"error.startScanFailed": "启动扫码失败",
			"error.disconnectFailed": "断开失败",
			"error.writeFailed": "写入失败",
			"error.routeUnreachable": "无法访问 /dsh-hooks/* 路由：请确认 dsh-hooks 核心插件已安装且已在本 profile 生效。",
			"badge.hooks": "{count} 个 hook",
			"badge.records": "{count} 条记录",
			"badge.running": "{count} 个运行中",
			"badge.failures": "{count} 次失败",
			"badge.failuresTitle": "只看失败和超时记录",
			"profile.label": "profile（写入目标）",
			"profile.selectTitle": "只列出已有的 profile；运行中的 profile 会标注",
			"profile.selectPlaceholder": "请选择 profile",
			"profile.runningSuffix": "{name}（运行中）",
			"profile.hintScope": "hooks 与 cordis.patch.yml 都是 profile 级的。",
			"profile.diffPrefix": "运行中的 profile 是 ",
			"profile.diffMiddle": "，当前目标是 ",
			"profile.diffSuffix": "：保存只会改 {target} 的配置，运行中 profile 的会话不会推送。",
			"profile.hintRunning": "运行中的 profile：{profile}（hooks 是 profile 级的；飞书凭据在 DSH_HOME 里共享）",
			"hooks.title": "当前 hooks",
			"hooks.edit": "编辑",
			"hooks.cancelEdit": "取消编辑",
			"hooks.emptyEditor": "还没有 hook，点「新增 hook」开始。",
			"hooks.empty": "暂无 hook，点「编辑」添加。",
			"hooks.loading": "加载中…",
			"hooks.eventLabel": "事件",
			"hooks.whenLabel": "when（可选）",
			"hooks.whenAll": "全部原因",
			"hooks.actionLabel": "动作",
			"hooks.actionRun": "执行命令（run）",
			"hooks.actionWebhook": "通知 webhook",
			"hooks.actionDesktop": "通知 desktop",
			"hooks.actionFeishu": "通知 feishu",
			"hooks.urlLabel": "URL（留空用 DSH_HOOKS_WEBHOOK_URL）",
			"hooks.slackSummary": "Slack 单行摘要",
			"hooks.feishuHint": "feishu：通过「飞书通知」里连接的凭据发送卡片（未连接时会发送失败）。",
			"hooks.desktopHint": "desktop：弹出系统桌面通知（内容为事件摘要）。",
			"hooks.matchKeyPlaceholder": "字段（tool）",
			"hooks.matchValuePlaceholder": "正则或数值比较（^(rm|git|ssh) / >10000）",
			"hooks.removeMatchAria": "删除匹配字段 {field}",
			"hooks.addMatch": "+ 添加匹配字段",
			"hooks.advancedPrefix": "高级：",
			"hooks.delete": "删除",
			"hooks.advancedOptions": "高级选项",
			"hooks.enable": "启用",
			"hooks.disable": "停用",
			"hooks.cwdPlaceholder": "session 或绝对路径",
			"hooks.maxConcurrentPlaceholder": "不限",
			"hooks.add": "+ 新增 hook",
			"hooks.saving": "保存中…",
			"hooks.save": "保存到 cordis.patch.yml",
			"hooks.saveHint": "保存后写回配置文件并自动备份原文件；支持热加载的 profile 无需重启。",
			"hooks.disabledBadge": "已停用",
			"hooks.injectBadge": "注入",
			"hooks.injectLabel": "inject（stdout 注入模型上下文）",
			"hooks.injectHint": "仅 SessionStart + run：等待命令结束，把 stdout 合并为一条待处理上下文注入下一次请求（默认关闭；失败/超时/空输出不阻断会话）。",
			"hooks.saveInjectInvalid": "hook #{index}：inject 仅支持 SessionStart + run（不能与 notify 一起使用）",
			"hooks.matchSeparator": "，",
			"hooks.copied": "已复制 ✓",
			"hooks.copyYaml": "复制 YAML",
			"hooks.history": "历史",
			"hooks.metaConcurrency": " · 并发≤{count}",
			"hooks.metaDebounce": " · 去抖 {ms}ms",
			"hooks.saveNeedAction": "hook #{index}：请填写 run 命令或选择通知渠道",
			"hooks.saveSuccess": "✅ 已保存 {count} 个 hook 到 {profile} profile（原文件已备份；支持热加载的 profile 立即生效）。",
			"hooks.writeFile": "写入 {file}",
			"hooks.backupFile": "备份 {file}",
			"advanced.default": "（默认）",
			"advanced.wrapped": "（{parts}）",
			"advanced.disabled": "已停用",
			"advanced.inject": "注入上下文",
			"advanced.retries": "重试 {count}",
			"advanced.interval": "间隔 {ms}ms",
			"advanced.maxConcurrent": "并发 ≤{count}",
			"advanced.debounce": "去抖 {ms}ms",
			"feishu.title": "飞书通知",
			"feishu.refreshFailed": "飞书状态刷新失败。",
			"feishu.refreshFailedStale": "飞书状态刷新失败，当前显示的是上次成功的数据。",
			"feishu.loading": "正在读取飞书连接状态…",
			"feishu.qrAlt": "飞书扫码授权二维码",
			"feishu.openAuthLink": "在浏览器中打开飞书授权链接",
			"feishu.scanPrompt": "请用飞书扫码",
			"feishu.scanValid": "（{seconds}s 内有效）",
			"feishu.connected": "✅ 已连接 · 应用 {appId}",
			"feishu.receiverSuffix": "（接收者 {kind}: {target}）",
			"feishu.noHooksWarning": "飞书已连接，但当前 profile（{profile}）里没有 hook 走飞书渠道，会话结束不会推送。",
			"feishu.noHooksHint": "可在「当前 hooks」里把通知渠道改成 feishu，或直接改 cordis.patch.yml。",
			"feishu.unknownProfile": "未知",
			"feishu.addDefaultHooks": "补齐常用 5 条飞书 hook",
			"feishu.truncateLabel": "卡片截断长度（50–5000 字符）",
			"feishu.truncateLabelShort": "卡片截断长度（50–5000）",
			"feishu.save": "保存",
			"feishu.previewTitle": "按当前截断长度生成的卡片正文预览",
			"feishu.previewLabel": "卡片预览：{preview}",
			"feishu.disconnectConfirm": "确定断开飞书连接？将删除本机凭据文件。",
			"feishu.disconnectRemoveHooks": "同时从 cordis.patch.yml 移除飞书通知 hooks（推荐）",
			"feishu.disconnecting": "断开中…",
			"feishu.confirmDisconnect": "确认断开",
			"feishu.processing": "处理中…",
			"feishu.sendTestCard": "发送测试卡片",
			"feishu.reconnect": "重新连接",
			"feishu.disconnect": "断开连接",
			"feishu.hintTruncateReconnect": "截断长度即时生效；重新扫码会覆盖现有应用凭据与本 profile 的飞书 hooks。",
			"feishu.connectFailed": "连接失败：{error}",
			"feishu.unknownError": "未知错误",
			"feishu.starting": "启动中…",
			"feishu.startingScan": "启动扫码…",
			"feishu.scanConnect": "扫码连接飞书",
			"feishu.back": "返回",
			"feishu.formHint": "将创建名为「DSH 通知机器人」的飞书应用（仅 im:message:send_as_bot 权限），扫码者本人接收通知卡片；配置写入 ~/.dsh/profiles/<profile>/cordis.patch.yml（支持热加载的 profile 立即生效）。",
			"feishu.addedHooks": "当前 profile 已经具备这 5 条常用飞书 hook，无需写入。",
			"feishu.addedSuccess": "✅ 已补上 {added} 条飞书 hook（共 {total} 条）到 {profile} profile（原文件已备份）。",
			"feishu.truncateSaved": "已保存：卡片内容最长 {chars} 字符",
			"feishu.disconnected": "已断开",
			"feishu.testSent": "已发送",
			"feishu.enterNumber": "请输入数字",
			"test.title": "手动测试",
			"actions.collapse": "收起 ▲",
			"actions.expand": "展开 ▼",
			"test.toolLabel": "tool（可选）",
			"test.mockSummary": "模拟数字字段（可选）",
			"test.mockUsageInput": "usage 输入",
			"test.mockUsageOutput": "usage 输出",
			"test.simulating": "模拟中…",
			"test.simulate": "模拟（看匹配）",
			"test.execute": "执行（真实触发）",
			"test.confirmExecute": "将真实触发匹配的 hook（执行命令或发送通知，有实际副作用），继续？",
			"test.failed": "测试失败：{error}",
			"test.summary": "{event}：{matched}/{total} 个 hook 触发",
			"test.executedSuffix": "（已执行）",
			"test.simulatedFields": "模拟上下文：",
			"notify.title": "通知渠道测试",
			"notify.channelLabel": "渠道",
			"notify.channelWebhook": "webhook（HTTP JSON）",
			"notify.channelDesktop": "desktop（系统通知）",
			"notify.channelFeishu": "feishu（飞书卡片）",
			"notify.slackStyle": "Slack 风格单行摘要",
			"notify.feishuHint": "使用「飞书通知」里连接的凭据发送卡片；未连接时这里会报错。",
			"notify.sending": "发送中…",
			"notify.send": "发送测试通知",
			"notify.sent": "已发送",
			"notify.preview": "发送内容：",
			"history.title": "执行历史",
			"history.titleTotal": " · 共 {count} 条",
			"history.outcomeLabel": "结果",
			"history.all": "全部",
			"history.sessionLabel": "会话（可选）",
			"history.sessionPlaceholder": "id 或名称片段",
			"history.onlyFailed": "只看失败",
			"history.clearHookFilterAria": "清除 hook 过滤",
			"history.clearFilters": "清空过滤",
			"history.exportJsonl": "导出 JSONL",
			"history.refreshFailed": "历史刷新失败。",
			"history.refreshFailedStale": "历史刷新失败，显示的是上次成功的数据。",
			"history.count": "显示 {shown} / 最近 {total} 条（最多 200 条）",
			"history.filteredSuffix": " · 已过滤",
			"history.empty": "暂无记录",
			"history.noMatches": "没有符合过滤条件的记录",
			"history.duration": "耗时 {duration}",
			"history.exitCode": "退出码 {code}",
			"history.errorDetails": "查看错误详情（{count} 字符）",
			"outcome.spawned": "已启动",
			"outcome.spawn-failed": "启动失败",
			"outcome.timeout": "超时",
			"outcome.exit-0": "成功",
			"outcome.exit-nonzero": "失败",
			"outcome.sent": "已发送",
			"outcome.send-failed": "发送失败"
		};
		const dshHooksEn = {
			"nav.label": "Hooks",
			"common.retry": "Retry",
			"common.cancel": "Cancel",
			"error.network": "Network request failed",
			"error.requestFailed": "Request failed",
			"error.saveFailed": "Save failed",
			"error.sendFailed": "Send failed",
			"error.startScanFailed": "Failed to start QR connection",
			"error.disconnectFailed": "Disconnect failed",
			"error.writeFailed": "Write failed",
			"error.routeUnreachable": "Cannot reach the /dsh-hooks/* routes: make sure the dsh-hooks core plugin is installed and active in this profile.",
			"badge.hooks": "Hooks: {count}",
			"badge.records": "History: {count}",
			"badge.running": "Running: {count}",
			"badge.failures": "Failures: {count}",
			"badge.failuresTitle": "Show only failed and timed-out runs",
			"profile.label": "Profile (write target)",
			"profile.selectTitle": "Lists existing profiles only; the running profile is marked",
			"profile.selectPlaceholder": "Select a profile",
			"profile.runningSuffix": "{name} (running)",
			"profile.hintScope": "Hooks and cordis.patch.yml are both profile-level.",
			"profile.diffPrefix": "Running profile: ",
			"profile.diffMiddle": ", current target: ",
			"profile.diffSuffix": ": saving only changes the {target} config; sessions in the running profile will not be pushed.",
			"profile.hintRunning": "Running profile: {profile} (hooks are profile-level; Feishu credentials are shared under DSH_HOME)",
			"hooks.title": "Current hooks",
			"hooks.edit": "Edit",
			"hooks.cancelEdit": "Cancel editing",
			"hooks.emptyEditor": "No hooks yet. Click \"Add hook\" to start.",
			"hooks.empty": "No hooks yet. Click \"Edit\" to add one.",
			"hooks.loading": "Loading…",
			"hooks.eventLabel": "Event",
			"hooks.whenLabel": "when (optional)",
			"hooks.whenAll": "Any reason",
			"hooks.actionLabel": "Action",
			"hooks.actionRun": "Run command (run)",
			"hooks.actionWebhook": "Notify webhook",
			"hooks.actionDesktop": "Notify desktop",
			"hooks.actionFeishu": "Notify feishu",
			"hooks.urlLabel": "URL (blank uses DSH_HOOKS_WEBHOOK_URL)",
			"hooks.slackSummary": "Slack single-line summary",
			"hooks.feishuHint": "feishu: sends a card using the credentials connected under \"Feishu notifications\" (fails if not connected).",
			"hooks.desktopHint": "desktop: shows a system desktop notification (an event summary).",
			"hooks.matchKeyPlaceholder": "Field (tool)",
			"hooks.matchValuePlaceholder": "Regex or numeric comparison (^(rm|git|ssh) / >10000)",
			"hooks.removeMatchAria": "Remove match field {field}",
			"hooks.addMatch": "+ Add match field",
			"hooks.advancedPrefix": "Advanced: ",
			"hooks.delete": "Delete",
			"hooks.advancedOptions": "Advanced options",
			"hooks.enable": "Enabled",
			"hooks.disable": "Disabled",
			"hooks.cwdPlaceholder": "session or absolute path",
			"hooks.maxConcurrentPlaceholder": "unlimited",
			"hooks.add": "+ Add hook",
			"hooks.saving": "Saving…",
			"hooks.save": "Save to cordis.patch.yml",
			"hooks.saveHint": "Saves back to the config file and backs up the original automatically; profiles with hot reload need no restart.",
			"hooks.disabledBadge": "disabled",
			"hooks.injectBadge": "inject",
			"hooks.injectLabel": "inject (deliver stdout as model context)",
			"hooks.injectHint": "SessionStart + run only: waits for the command and injects its combined stdout as pending model context for the next request (off by default; failures, timeouts and empty output never block the session).",
			"hooks.saveInjectInvalid": "hook #{index}: inject is only supported on SessionStart + run (not notify)",
			"hooks.matchSeparator": ", ",
			"hooks.copied": "Copied ✓",
			"hooks.copyYaml": "Copy YAML",
			"hooks.history": "History",
			"hooks.metaConcurrency": " · concurrency ≤ {count}",
			"hooks.metaDebounce": " · debounce {ms}ms",
			"hooks.saveNeedAction": "hook #{index}: enter a run command or choose a notification channel",
			"hooks.saveSuccess": "✅ Saved {count} hooks to profile {profile} (original file backed up; hot-reloading profiles apply immediately).",
			"hooks.writeFile": "Written to {file}",
			"hooks.backupFile": "Backup {file}",
			"advanced.default": "(default)",
			"advanced.wrapped": "({parts})",
			"advanced.disabled": "disabled",
			"advanced.inject": "inject context",
			"advanced.retries": "retries {count}",
			"advanced.interval": "interval {ms}ms",
			"advanced.maxConcurrent": "concurrency ≤ {count}",
			"advanced.debounce": "debounce {ms}ms",
			"feishu.title": "Feishu notifications",
			"feishu.refreshFailed": "Failed to refresh Feishu status.",
			"feishu.refreshFailedStale": "Failed to refresh Feishu status; showing the last successful data.",
			"feishu.loading": "Loading Feishu connection status…",
			"feishu.qrAlt": "Feishu authorization QR code",
			"feishu.openAuthLink": "Open the Feishu authorization link in the browser",
			"feishu.scanPrompt": "Scan with Feishu",
			"feishu.scanValid": " (valid for {seconds}s)",
			"feishu.connected": "✅ Connected · app {appId}",
			"feishu.receiverSuffix": " (recipient {kind}: {target})",
			"feishu.noHooksWarning": "Feishu is connected, but no hook in the current profile ({profile}) uses the Feishu channel; turn-end notifications will not be pushed.",
			"feishu.noHooksHint": "Change a hook's notification channel to feishu under \"Current hooks\", or edit cordis.patch.yml directly.",
			"feishu.unknownProfile": "unknown",
			"feishu.addDefaultHooks": "Add the 5 common Feishu hooks",
			"feishu.truncateLabel": "Card truncation length (50–5000 chars)",
			"feishu.truncateLabelShort": "Card truncation length (50–5000)",
			"feishu.save": "Save",
			"feishu.previewTitle": "Card body preview at the current truncation length",
			"feishu.previewLabel": "Card preview: {preview}",
			"feishu.disconnectConfirm": "Disconnect Feishu? This deletes the local credentials file.",
			"feishu.disconnectRemoveHooks": "Also remove Feishu notification hooks from cordis.patch.yml (recommended)",
			"feishu.disconnecting": "Disconnecting…",
			"feishu.confirmDisconnect": "Confirm disconnect",
			"feishu.processing": "Processing…",
			"feishu.sendTestCard": "Send test card",
			"feishu.reconnect": "Reconnect",
			"feishu.disconnect": "Disconnect",
			"feishu.hintTruncateReconnect": "Truncation length applies immediately; re-scanning overwrites the existing app credentials and this profile's Feishu hooks.",
			"feishu.connectFailed": "Connection failed: {error}",
			"feishu.unknownError": "Unknown error",
			"feishu.starting": "Starting…",
			"feishu.startingScan": "Starting QR…",
			"feishu.scanConnect": "Connect Feishu by QR",
			"feishu.back": "Back",
			"feishu.formHint": "Creates a Feishu app named \"DSH Notify Bot\" (with only the im:message:send_as_bot permission); the person scanning receives notification cards. Config is written to ~/.dsh/profiles/<profile>/cordis.patch.yml (applies immediately for hot-reloading profiles).",
			"feishu.addedHooks": "This profile already has all 5 common Feishu hooks; nothing to add.",
			"feishu.addedSuccess": "✅ Added {added} Feishu hooks ({total} total) to profile {profile} (original file backed up).",
			"feishu.truncateSaved": "Saved: card body capped at {chars} characters",
			"feishu.disconnected": "Disconnected",
			"feishu.testSent": "Sent",
			"feishu.enterNumber": "Enter a number",
			"test.title": "Manual test",
			"actions.collapse": "Collapse ▲",
			"actions.expand": "Expand ▼",
			"test.toolLabel": "tool (optional)",
			"test.mockSummary": "Simulated numeric fields (optional)",
			"test.mockUsageInput": "usage input",
			"test.mockUsageOutput": "usage output",
			"test.simulating": "Simulating…",
			"test.simulate": "Simulate (check matches)",
			"test.execute": "Execute (really trigger)",
			"test.confirmExecute": "This will really trigger matching hooks (running commands or sending notifications, with real side effects). Continue?",
			"test.failed": "Test failed: {error}",
			"test.summary": "{event}: {matched}/{total} hook(s) triggered",
			"test.executedSuffix": " (executed)",
			"test.simulatedFields": "Simulated context: ",
			"notify.title": "Notification channel test",
			"notify.channelLabel": "Channel",
			"notify.channelWebhook": "webhook (HTTP JSON)",
			"notify.channelDesktop": "desktop (system notification)",
			"notify.channelFeishu": "feishu (Feishu card)",
			"notify.slackStyle": "Slack-style single-line summary",
			"notify.feishuHint": "Sends a card using the credentials connected under \"Feishu notifications\"; fails if not connected.",
			"notify.sending": "Sending…",
			"notify.send": "Send test notification",
			"notify.sent": "Sent",
			"notify.preview": "Payload: ",
			"history.title": "Execution history",
			"history.titleTotal": " · {count} total",
			"history.outcomeLabel": "Outcome",
			"history.all": "All",
			"history.sessionLabel": "Session (optional)",
			"history.sessionPlaceholder": "ID or name fragment",
			"history.onlyFailed": "Failures only",
			"history.clearHookFilterAria": "Clear hook filter",
			"history.clearFilters": "Clear filters",
			"history.exportJsonl": "Export JSONL",
			"history.refreshFailed": "Failed to refresh history.",
			"history.refreshFailedStale": "Failed to refresh history; showing the last successful data.",
			"history.count": "Showing {shown} of the latest {total} (max 200)",
			"history.filteredSuffix": " · filtered",
			"history.empty": "No records yet",
			"history.noMatches": "No records match the filters",
			"history.duration": "Duration {duration}",
			"history.exitCode": "Exit code {code}",
			"history.errorDetails": "Show error details ({count} chars)",
			"outcome.spawned": "Started",
			"outcome.spawn-failed": "Start failed",
			"outcome.timeout": "Timeout",
			"outcome.exit-0": "Success",
			"outcome.exit-nonzero": "Failed",
			"outcome.sent": "Sent",
			"outcome.send-failed": "Send failed"
		};
		//#endregion
		//#region src/client/settings-card.module.css?inline
		var settings_card_module_default = ":root {\n  --dsh-hooks-border: #6e748047;\n  --dsh-hooks-muted: #5f6672;\n  --dsh-hooks-accent: #2f6fe0;\n  --dsh-hooks-accent-hover: #275fc7;\n  --dsh-hooks-ok: #1f7d47;\n  --dsh-hooks-bad: #c22f2a;\n  --dsh-hooks-warn: #8a5a00;\n}\n\nbody[data-ds-dark-theme] {\n  --dsh-hooks-border: #969caa4d;\n  --dsh-hooks-muted: #a2a9b4;\n  --dsh-hooks-accent: #7aa7ff;\n  --dsh-hooks-accent-hover: #93b7ff;\n  --dsh-hooks-ok: #5fd18f;\n  --dsh-hooks-bad: #ff857d;\n  --dsh-hooks-warn: #e8b85e;\n}\n\n.dh-card {\n  flex-direction: column;\n  gap: 14px;\n  padding: 12px 4px;\n  font-size: 13px;\n  line-height: 1.5;\n  display: flex;\n}\n\n.dh-card-head {\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 10px;\n  display: flex;\n}\n\n.dh-card-title {\n  white-space: nowrap;\n  font-size: 14px;\n  font-weight: 600;\n}\n\n.dh-badges {\n  flex-wrap: wrap;\n  gap: 6px;\n  display: flex;\n}\n\n.dh-badge-button {\n  font: inherit;\n  cursor: pointer;\n  border: 0;\n  font-size: 11px;\n}\n\n.dh-badge-button:hover {\n  filter: brightness(1.08);\n}\n\n.dh-badge-neutral {\n  background: #80849033;\n}\n\n.dh-badge {\n  color: var(--dsh-hooks-muted);\n  white-space: nowrap;\n  background: #80849029;\n  border-radius: 9px;\n  padding: 1px 7px;\n  font-size: 11px;\n}\n\n.dh-section-title {\n  color: var(--dsh-hooks-muted);\n  letter-spacing: .02em;\n  margin: 0 0 8px;\n  font-size: 13px;\n  font-weight: 600;\n}\n\n.dh-section {\n  border-top: 1px solid var(--dsh-hooks-border);\n  padding-top: 12px;\n}\n\n.dh-section:first-of-type {\n  border-top: 0;\n  padding-top: 0;\n}\n\n.dh-section-head {\n  justify-content: space-between;\n  align-items: center;\n  gap: 8px;\n  margin: 0 0 8px;\n  display: flex;\n}\n\n.dh-section-head .dh-section-title {\n  margin: 0;\n}\n\n.dh-toggle {\n  padding: 2px 10px;\n  font-size: 12px;\n}\n\n.dh-profile {\n  flex-direction: column;\n  gap: 6px;\n  display: flex;\n}\n\n.dh-profile > .dh-field {\n  max-width: 280px;\n}\n\n.dh-field-narrow {\n  flex: 0 0 150px;\n}\n\n.dh-feishu-row {\n  align-items: flex-end;\n  gap: 8px;\n  display: flex;\n}\n\n.dh-timeline {\n  flex-direction: column;\n  gap: 6px;\n  display: flex;\n}\n\n.dh-record {\n  border: 1px solid var(--dsh-hooks-border);\n  border-radius: 6px;\n  gap: 8px;\n  padding: 7px 9px;\n  display: flex;\n}\n\n.dh-record-main {\n  flex: 1;\n  min-width: 0;\n}\n\n.dh-record-top {\n  align-items: baseline;\n  gap: 6px;\n  display: flex;\n}\n\n.dh-record-time {\n  color: var(--dsh-hooks-muted);\n  white-space: nowrap;\n  font-size: 12px;\n}\n\n.dh-record-event {\n  white-space: nowrap;\n  text-overflow: ellipsis;\n  font-weight: 600;\n  overflow: hidden;\n}\n\n.dh-record-command {\n  color: var(--dsh-hooks-muted);\n  white-space: nowrap;\n  text-overflow: ellipsis;\n  text-align: left;\n  direction: rtl;\n  font-size: 12px;\n  overflow: hidden;\n}\n\n.dh-outcome {\n  white-space: nowrap;\n  border-radius: 9px;\n  align-self: flex-start;\n  padding: 1px 7px;\n  font-size: 12px;\n}\n\n.dh-outcome-ok {\n  color: var(--dsh-hooks-ok);\n  background: #3fb56b29;\n}\n\n.dh-outcome-bad {\n  color: var(--dsh-hooks-bad);\n  background: #e5534b29;\n}\n\n.dh-outcome-warn {\n  color: var(--dsh-hooks-warn);\n  background: #d9a13c29;\n}\n\n.dh-outcome-neutral {\n  color: var(--dsh-hooks-muted);\n  background: #80849029;\n}\n\n.dh-record-error {\n  color: var(--dsh-hooks-bad);\n  white-space: pre-wrap;\n  word-break: break-all;\n  margin-top: 4px;\n  font-size: 12px;\n}\n\n.dh-empty {\n  color: var(--dsh-hooks-muted);\n  padding: 6px 2px;\n  font-size: 12px;\n}\n\n.dh-history-filters {\n  flex-wrap: wrap;\n  align-items: flex-end;\n  margin-bottom: 6px;\n}\n\n.dh-history-filters .dh-buttons {\n  flex: none;\n}\n\n.dh-history-count {\n  color: var(--dsh-hooks-muted);\n  padding: 0 2px 6px;\n  font-size: 12px;\n}\n\n.dh-history-filters .dh-check {\n  padding-bottom: 6px;\n}\n\n.dh-filter-chip {\n  color: var(--dsh-hooks-accent);\n  background: #2f6fe024;\n  border-radius: 9px;\n  align-self: center;\n  align-items: center;\n  gap: 4px;\n  margin-bottom: 6px;\n  padding: 2px 8px;\n  font-size: 12px;\n  display: inline-flex;\n}\n\n.dh-filter-chip button {\n  color: inherit;\n  font: inherit;\n  cursor: pointer;\n  background: none;\n  border: 0;\n  padding: 0 2px;\n}\n\n.dh-record-session {\n  color: var(--dsh-hooks-muted);\n  white-space: nowrap;\n  text-overflow: ellipsis;\n  max-width: 100%;\n  font-size: 12px;\n  overflow: hidden;\n}\n\n.dh-record-hook {\n  color: var(--dsh-hooks-accent);\n  white-space: nowrap;\n  font-size: 12px;\n}\n\n.dh-record-meta {\n  color: var(--dsh-hooks-muted);\n  flex-wrap: wrap;\n  align-items: baseline;\n  gap: 8px;\n  margin-top: 2px;\n  font-size: 12px;\n  display: flex;\n}\n\n.dh-record-error-details > summary {\n  color: var(--dsh-hooks-bad);\n  cursor: pointer;\n  margin-top: 4px;\n  font-size: 12px;\n}\n\n.dh-test-form {\n  flex-direction: column;\n  gap: 8px;\n  display: flex;\n}\n\n.dh-test-row {\n  gap: 8px;\n  display: flex;\n}\n\n.dh-field {\n  flex-direction: column;\n  flex: 1;\n  gap: 3px;\n  min-width: 0;\n  display: flex;\n}\n\n.dh-field-label {\n  color: var(--dsh-hooks-muted);\n  font-size: 12px;\n}\n\n.dh-input, .dh-select {\n  border: 1px solid var(--dsh-hooks-border);\n  color: inherit;\n  box-sizing: border-box;\n  background: #8084901f;\n  border-radius: 5px;\n  outline: none;\n  width: 100%;\n  padding: 5px 8px;\n  font-size: 12px;\n}\n\nbody[data-ds-dark-theme] .dh-select {\n  color-scheme: dark;\n}\n\n.dh-select option {\n  background-color: var(--dsw-specific-menu, transparent);\n  color: inherit;\n}\n\n.dh-input:focus, .dh-select:focus {\n  border-color: var(--dsh-hooks-accent);\n}\n\n.dh-buttons {\n  gap: 8px;\n  display: flex;\n}\n\n.dh-button {\n  border: 1px solid var(--dsh-hooks-border);\n  color: inherit;\n  cursor: pointer;\n  background: #8084901f;\n  border-radius: 5px;\n  padding: 5px 12px;\n  font-size: 12px;\n}\n\n.dh-button:hover {\n  background: #80849038;\n}\n\n.dh-button:focus-visible {\n  outline: 2px solid var(--dsh-hooks-accent);\n  outline-offset: 1px;\n}\n\n.dh-button:disabled {\n  opacity: .5;\n  cursor: not-allowed;\n}\n\n.dh-button-primary {\n  background: var(--dsh-hooks-accent);\n  border-color: var(--dsh-hooks-accent);\n  color: #fff;\n}\n\nbody[data-ds-dark-theme] .dh-button-primary {\n  color: #10131a;\n}\n\n.dh-button-primary:hover {\n  background: var(--dsh-hooks-accent-hover);\n  border-color: var(--dsh-hooks-accent-hover);\n}\n\n.dh-test-results {\n  flex-direction: column;\n  gap: 4px;\n  display: flex;\n}\n\n.dh-test-line {\n  word-break: break-all;\n  border-radius: 5px;\n  padding: 4px 8px;\n  font-size: 12px;\n}\n\n.dh-test-line-match {\n  color: var(--dsh-hooks-ok);\n  background: #3fb56b24;\n}\n\n.dh-test-line-skip {\n  color: var(--dsh-hooks-muted);\n  background: #8084901a;\n}\n\n.dh-error-banner {\n  color: var(--dsh-hooks-bad);\n  background: #e5534b1f;\n  border: 1px solid #e5534b66;\n  border-radius: 6px;\n  padding: 8px 10px;\n  font-size: 12px;\n}\n\n.dh-feishu {\n  flex-direction: column;\n  gap: 8px;\n  display: flex;\n}\n\n.dh-feishu-form, .dh-feishu-status, .dh-feishu-qr {\n  flex-direction: column;\n  align-items: flex-start;\n  gap: 8px;\n  display: flex;\n}\n\n.dh-feishu-qr-img {\n  border: 1px solid var(--dsh-hooks-border);\n  box-sizing: border-box;\n  background: #fff;\n  border-radius: 8px;\n  width: 220px;\n  height: 220px;\n  padding: 6px;\n}\n\n.dh-feishu-line {\n  font-size: 12px;\n}\n\n.dh-feishu-ok {\n  color: var(--dsh-hooks-ok);\n}\n\n.dh-feishu-error {\n  color: var(--dsh-hooks-bad);\n  word-break: break-all;\n  font-size: 12px;\n}\n\n.dh-feishu-hint {\n  color: var(--dsh-hooks-muted);\n  font-size: 12px;\n}\n\n.dh-feishu-warn {\n  color: var(--dsh-hooks-warn);\n  background: #d9a13c1f;\n  border: 1px solid #d9a13c66;\n  border-radius: 6px;\n  flex-direction: column;\n  align-items: flex-start;\n  gap: 6px;\n  padding: 8px 10px;\n  font-size: 12px;\n  line-height: 1.5;\n  display: flex;\n}\n\n.dh-feishu-link {\n  color: var(--dsh-hooks-accent);\n  font-size: 12px;\n}\n\n.dh-badge-bad {\n  color: var(--dsh-hooks-bad);\n  background: #e5534b29;\n}\n\n.dh-error-retry {\n  flex-shrink: 0;\n  margin-left: 8px;\n  padding: 2px 10px;\n  font-size: 11px;\n}\n\n.dh-check {\n  color: var(--dsh-hooks-muted);\n  align-items: center;\n  gap: 6px;\n  font-size: 12px;\n  display: flex;\n}\n\n.dh-button-small {\n  padding: 2px 8px;\n  font-size: 11px;\n}\n\n.dh-button-danger {\n  color: var(--dsh-hooks-bad);\n  border-color: #e5534b80;\n}\n\n.dh-button-danger:hover {\n  background: #e5534b24;\n}\n\n.dh-hook-list, .dh-hook-editor {\n  flex-direction: column;\n  gap: 6px;\n  display: flex;\n}\n\n.dh-hook {\n  border: 1px solid var(--dsh-hooks-border);\n  border-radius: 6px;\n  flex-direction: column;\n  gap: 4px;\n  padding: 7px 9px;\n  display: flex;\n}\n\n.dh-hook-editing {\n  border-color: #4d8df766;\n  gap: 8px;\n  padding: 9px;\n}\n\n.dh-hook-head {\n  align-items: baseline;\n  gap: 8px;\n  min-width: 0;\n  display: flex;\n}\n\n.dh-hook-event {\n  white-space: nowrap;\n  font-size: 12px;\n  font-weight: 600;\n}\n\n.dh-hook-action {\n  color: var(--dsh-hooks-muted);\n  white-space: nowrap;\n  text-overflow: ellipsis;\n  text-align: left;\n  direction: rtl;\n  flex: 1;\n  min-width: 0;\n  font-size: 12px;\n  overflow: hidden;\n}\n\n.dh-hook-match {\n  color: var(--dsh-hooks-accent);\n  word-break: break-all;\n  font-size: 12px;\n}\n\n.dh-hook-meta {\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  display: flex;\n}\n\n.dh-hook-meta > .dh-button {\n  white-space: nowrap;\n  flex: none;\n}\n\n.dh-match-key {\n  flex: 0 0 130px;\n}\n\n.dh-feishu-preview {\n  color: var(--dsh-hooks-muted);\n  border-left: 2px solid var(--dsh-hooks-border);\n  word-break: break-all;\n  max-height: 120px;\n  padding: 4px 8px;\n  font-size: 12px;\n  overflow: hidden;\n}\n\n.dh-hook-disabled {\n  opacity: .6;\n}\n\n.dh-hook-actions {\n  flex-wrap: wrap;\n  align-items: center;\n}\n\n.dh-hook-actions .dh-feishu-hint {\n  flex: auto;\n  min-width: 0;\n}\n\n.dh-advanced {\n  margin-top: 4px;\n}\n\n.dh-advanced > summary {\n  cursor: pointer;\n  color: var(--dsh-hooks-muted);\n  font-size: 12px;\n}\n\n.dh-advanced[open] > summary {\n  margin-bottom: 6px;\n}\n\n.dh-advanced .dh-test-row + .dh-test-row {\n  margin-top: 6px;\n}\n\n.dh-save-detail {\n  color: var(--dsh-hooks-muted);\n  white-space: pre-wrap;\n  word-break: break-all;\n  margin-top: 4px;\n  font-size: 12px;\n}\n";
		//#endregion
		//#region src/client/index.ts
		const name = "dsh-hooks";
		/** Required services: the slot registry must be up before this plugin applies. */
		const inject = ["slots", "locale"];
		const STYLE_ID = "dsh-hooks-ui-style";
		/** Single-application guard: first apply wins; later calls become no-ops. */
		let applied = false;
		function apply(ctx) {
			if (typeof document === "undefined") return;
			if (applied) return;
			applied = true;
			injectCardStyle();
			try {
				ctx.effect(() => {
					const disposeZh = ctx.locale.register(DSH_HOOKS_LOCALE_NS, "zh", dshHooksZh);
					const disposeEn = ctx.locale.register(DSH_HOOKS_LOCALE_NS, "en", dshHooksEn);
					return () => {
						disposeZh();
						disposeEn();
					};
				}, "dsh-hooks-ui: dictionaries");
			} catch (error) {
				console.error("[dsh-hooks-ui] locale registration failed:", error);
			}
			try {
				const t = ctx.locale.bind(DSH_HOOKS_LOCALE_NS);
				ctx.slots.inject("settings.section", () => {
					const unregister = ctx.slots.register({
						name: "settings.section",
						id: "dsh-hooks",
						order: 100,
						label: () => t("nav.label"),
						locale: DSH_HOOKS_LOCALE_NS
					}, HooksSettingsCard);
					return () => {
						unregister();
					};
				});
			} catch (error) {
				console.error("[dsh-hooks-ui] slot registration failed:", error);
			}
			ctx.effect(() => () => {
				applied = false;
				document.getElementById(STYLE_ID)?.remove();
			}, "dsh-hooks-ui: card");
		}
		/** Inject the card stylesheet once (bundled as a string via .css?inline). */
		function injectCardStyle() {
			if (document.getElementById(STYLE_ID) !== null) return;
			const style = document.createElement("style");
			style.id = STYLE_ID;
			style.textContent = settings_card_module_default;
			document.head.appendChild(style);
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});
