#!/usr/bin/env node
/**
 * MP2-07 adapter for Pi coding-agent SDK 1.2.0.
 * No import-time SDK/model/auth work: tests inject a fake SDK into executeAdapterRequest().
 */
import { createHash } from "node:crypto";
import { makeAdapterDiagnostic } from "./mp2-adapter-diagnostics.mjs";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ADAPTER_VERSION = "mp2-pi-sdk-luna-1.0.0";
export const PROVIDER = "github-copilot";
export const MODEL = "gpt-6-luna";
export const OPENAI_PROVIDER = "openai";
export const OPENAI_MODEL = "gpt-6.1-sol";
export const OPENAI_ADAPTER_VERSION = "mp2-pi-sdk-sol-openai-oauth-1.1.0";
const NUMERIC_LIMITS = { contextEstimateTokens: 16000, maxOutputTokens: 2048, ordinaryToolCalls: 32, graphToolCalls: 16, timeLimitSeconds: 600 };
/** Exact allowlisted provider/model pairs. The OpenAI profile is subscription-OAuth only and live-smoke only. */
export const EVAL_PROFILES = Object.freeze([
  Object.freeze({ provider: PROVIDER, model: MODEL, adapterId: "pi-mindplace-mp2-pi-sdk-luna", adapterVersion: ADAPTER_VERSION, settings: Object.freeze({ ...NUMERIC_LIMITS, thinkingLevel: "off" }), subscription: false, liveSmokeOnly: false }),
  Object.freeze({ provider: OPENAI_PROVIDER, model: OPENAI_MODEL, adapterId: "pi-mindplace-mp2-pi-sdk-sol-openai-oauth", adapterVersion: OPENAI_ADAPTER_VERSION, settings: Object.freeze({ ...NUMERIC_LIMITS, thinkingLevel: "low" }), api: "openai-responses", subscription: true, liveSmokeOnly: true }),
]);
export function profileFor(provider, model) { return EVAL_PROFILES.find(p => p.provider === provider && p.model === model); }
function parseJson(text, label) {
  try { return JSON.parse(text); }
  catch { throw new Error(`Invalid JSON in ${label}.`); }
}
/** Backward-compatible Copilot/off limits; per-profile controls live in profileFor(...).settings. */
export const COMMON_LIMITS = Object.freeze({ ...NUMERIC_LIMITS, thinkingLevel: "off" });
const ORDINARY_NAMES = ["list_files", "search_text", "read_file", "read_diff"];
const GRAPH_NAMES = ["mindplace_query", "mindplace_explain", "mindplace_build"];

/**
 * Provider-restricted CredentialStore over the SDK AuthStorage. Only one provider's OAuth credential is readable/modifiable;
 * list() returns only that provider's {providerId,type}; delete is disabled; other providers are never listed, written, or returned.
 * AuthStorage.read() resolves api_key command values before returning, so it is NEVER called: reads go through inner.modify(fn returning undefined),
 * which in pinned SDK 1.2.0 returns the current value under the lock without writing and without running key resolvers.
 */
export function createRestrictedOAuthStore(inner, providerId) {
  const oauthOnly = (credential) => {
    if (credential !== undefined && credential?.type !== "oauth") throw new Error("Restricted credential store: " + providerId + " credential is not OAuth.");
    return credential;
  };
  return Object.freeze({
    async read(id, options) {
      if (id !== providerId) return undefined;
      let seen;
      await inner.modify(providerId, async (current) => { seen = oauthOnly(current); return undefined; }, options);
      return seen;
    },
    async modify(id, fn, options) {
      if (id !== providerId) throw new Error("Restricted credential store: provider is not permitted.");
      return inner.modify(providerId, async (current) => {
        if (current === undefined) throw new Error("Restricted credential store: no " + providerId + " OAuth credential.");
        oauthOnly(current);
        const next = await fn(current);
        return next === undefined ? undefined : oauthOnly(next);
      }, options);
    },
    async list(options) {
      return (await inner.list(options)).filter(info => info?.providerId === providerId).map(info => ({ providerId: info.providerId, type: info.type }));
    },
    async delete() { throw new Error("Restricted credential store: delete is disabled."); },
  });
}
/** Fails closed unless the runtime is using the provider's subscription OAuth. Returns nonsecret facts only. */
async function verifySubscriptionAuth(runtime, store, providerId) {
  const stored = (await store.list()).find(info => info.providerId === providerId);
  if (stored?.type !== "oauth") throw new Error("Subscription auth required: no stored " + providerId + " OAuth credential (API keys and environment fallback are not permitted).");
  // refreshOnCreate:false leaves the SDK's auth snapshot empty. Populate only this provider's local availability; do not refresh model catalogs over the network.
  if (typeof runtime.refresh !== "function") throw new Error("Subscription auth required: scoped runtime refresh is unavailable.");
  const refreshed = await runtime.refresh({ allowNetwork: false, providers: [providerId] });
  if (refreshed?.aborted || refreshed?.errors?.size) throw new Error("Subscription auth required: scoped availability verification failed.");
  if (runtime.isUsingSubscription?.(providerId) !== true || runtime.isUsingOAuth?.(providerId) !== true) throw new Error("Subscription auth required: runtime is not using " + providerId + " subscription OAuth.");
  const check = await runtime.checkAuth?.(providerId);
  if (check?.type !== "oauth") throw new Error("Subscription auth required: auth check for " + providerId + " did not report OAuth.");
  const status = runtime.getProviderAuthStatus?.(providerId);
  const label = (v) => (typeof v === "string" && /^[A-Za-z0-9 ._()-]{1,64}$/.test(v) ? v : null);
  return { type: "oauth", subscription: true, checkSource: label(check.source), statusConfigured: typeof status?.configured === "boolean" ? status.configured : null, statusSource: label(status?.source) };
}

function inside(root, candidate) {
  const r = relative(resolve(root), resolve(candidate));
  return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r));
}
/** Names generated by the production build that ordinary tools must never see (case/8.3/trailing-dot variants included). */
function isBlockedName(name) {
  const n = name.replace(/[. ]+$/, "").toLowerCase();
  // Conservative: any DOS short-name marker (~digit) is blocked (GRAPH-~1, graph~1, GITIGN~1, ...), as are trailing-dot/space variants.
  return n === "graph-out" || /~\d/.test(n);
}
function blockedRelative(rel) {
  const parts = rel.split(/[\\/]/).filter(p => p && p !== ".");
  return parts.some(isBlockedName) || (parts.length === 1 && parts[0].replace(/[. ]+$/, "").toLowerCase() === ".gitignore") || parts.some(p => p.includes(":"));
}
function safePath(root, value) {
  if (typeof value !== "string" || !value || isAbsolute(value)) throw new Error("Path must be workspace-relative.");
  const candidate = resolve(root, value);
  if (!inside(root, candidate)) throw new Error("Path escapes the fixture workspace.");
  if (blockedRelative(relative(resolve(root), candidate))) throw new Error("Path is not available to evaluation tools.");
  let cursor = resolve(root);
  for (const part of relative(cursor, candidate).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    try { if (lstatSync(cursor).isSymbolicLink()) throw new Error("Symlinks are not accessible to evaluation tools."); } catch (e) { if (e?.code !== "ENOENT") throw e; }
  }
  const resolved = existsSync(candidate) ? realpathSync(candidate) : candidate;
  if (!inside(root, resolved)) throw new Error("Resolved path escapes the fixture workspace.");
  if (blockedRelative(relative(realpathSync(root), resolved))) throw new Error("Path is not available to evaluation tools.");
  return candidate;
}
function content(text) { return [{ type: "text", text }]; }
function toolDefinition(Type, name, label, description, fields, execute) {
  return { name, label, description, parameters: Type.Object(fields), execute: async (_id, params, signal, update, ctx) => execute(params, ctx?.cwd, signal, update) };
}
function makeOrdinaryTools(Type, workspace, observe) {
  const maxReadBytes = 64 * 1024;
  const listFiles = toolDefinition(Type, "list_files", "List files", "List fixture files by relative path. No shell or writes are available.", { path: Type.Optional(Type.String({ description: "Workspace-relative directory, default ." })) }, (p) => {
    const root = resolve(workspace); const base = safePath(root, p.path ?? ".");
    const rows = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(dir, entry.name); if (entry.isSymbolicLink() || blockedRelative(relative(root, full))) continue;
        if (entry.isDirectory()) walk(full); else if (entry.isFile()) rows.push(relative(root, full).split(sep).join("/"));
        if (rows.length >= 2000) return;
      }
    };
    walk(base); observe({ name: "list_files", paths: rows });
    return { content: content(rows.join("\n") || "(no files)") };
  });
  const searchText = toolDefinition(Type, "search_text", "Search text", "Search fixture text for a literal case-insensitive string. Returns matching file paths and lines.", { query: Type.String({ minLength: 1 }), path: Type.Optional(Type.String({ description: "Workspace-relative subtree, default ." })) }, (p) => {
    const root = resolve(workspace); const base = safePath(root, p.path ?? "."); const matches = []; const q = p.query.toLocaleLowerCase();
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(dir, entry.name); if (entry.isSymbolicLink() || blockedRelative(relative(root, full))) continue;
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && matches.length < 200) {
          let text; try { text = readFileSync(full, "utf8"); } catch { continue; }
          if (text.includes("\0")) continue;
          const lines = text.split(/\r?\n/); const rel = relative(root, full).split(sep).join("/");
          lines.forEach((line, i) => { if (line.toLocaleLowerCase().includes(q) && matches.length < 200) matches.push(`${rel}:${i + 1}: ${line}`); });
        }
      }
    };
    walk(base); observe({ name: "search_text", paths: [...new Set(matches.map(line => line.slice(0, line.lastIndexOf(":"))))] });
    return { content: content(matches.join("\n") || "(no matches)") };
  });
  const readFile = (name, description) => toolDefinition(Type, name, name === "read_diff" ? "Read diff" : "Read file", description, { path: Type.String({ description: "Workspace-relative file path" }) }, (p) => {
    const full = safePath(workspace, p.path); const stat = lstatSync(full); if (!stat.isFile()) throw new Error("Path is not a regular file.");
    if (stat.size > maxReadBytes) throw new Error(`File exceeds the ${maxReadBytes}-byte read limit.`);
    const text = readFileSync(full, "utf8"); observe({ name, paths: [relative(workspace, full).split(sep).join("/")] }); return { content: content(text) };
  });
  return [listFiles, searchText, readFile("read_file", "Read one UTF-8 text file inside the fixture workspace."), readFile("read_diff", "Read a supplied patch file inside the fixture workspace; does not execute or apply it.")];
}
/** The production tool objects, unmodified. Importing them has no side effects. */
export async function loadGraphApi() {
  const [build, query, explain] = await Promise.all([import("../src/tools/mindplace-build.ts"), import("../src/tools/mindplace-query.ts"), import("../src/tools/mindplace-explain.ts")]);
  return { MindplaceBuildTool: build.MindplaceBuildTool, MindplaceQueryTool: query.MindplaceQueryTool, MindplaceExplainTool: explain.MindplaceExplainTool };
}
/** Minimal headless ExtensionContext: production build touches the UI only when hasUI is true. */
function headlessContext(workspace) { return Object.freeze({ cwd: resolve(workspace), hasUI: false, ui: undefined }); }
function sha256File(path) { return createHash("sha256").update(readFileSync(path)).digest("hex"); }
function artifactSnapshot(root) {
  const out = join(root, "graph-out"); const ignore = join(root, ".gitignore"); const graph = join(out, "graph.json");
  return { graphOut: existsSync(out), graphJson: existsSync(graph) ? sha256File(graph) : null, gitignore: existsSync(ignore) ? sha256File(ignore) : null };
}
/** graphJsonPresent = exists afterward (true for a read-only query too); graphJsonChanged = content fingerprint differs (an identical rewrite is not observable). */
function sideEffects(before, after) {
  return { createdGraphOut: !before.graphOut && after.graphOut, graphJsonPresent: after.graphJson !== null, graphJsonChanged: before.graphJson !== after.graphJson, createdGitignore: before.gitignore === null && after.gitignore !== null, modifiedGitignore: before.gitignore !== null && after.gitignore !== before.gitignore };
}
/** Run a production tool with its production defaults inside a disposable fixture workspace, recording time and artifact side effects. */
export async function runProductionGraphTool(tool, workspace, params, id = "harness", signal = new AbortController().signal, onUpdate = () => {}) {
  const root = resolve(workspace); const before = artifactSnapshot(root); const started = performance.now();
  const result = await tool.execute(id, params, signal, onUpdate, headlessContext(root));
  const wallMs = performance.now() - started;
  return { result, run: { name: tool.name, wallMs, status: result?.details?.status ?? (result?.details?.skipped ? "skipped" : "unknown"), isError: result?.isError === true, sideEffects: sideEffects(before, artifactSnapshot(root)) } };
}
/** Build through the actual production tool. No-source/empty extraction are legitimate statuses; only execution errors/cancellation throw. */
export async function provisionGraph(graphApi, workspace, params = { force: true }) {
  const { result, run } = await runProductionGraphTool(graphApi.MindplaceBuildTool, workspace, params, "provision");
  if (result?.isError || run.status === "execution_error" || run.status === "cancelled") throw new Error(`Production graph build failed: ${result?.content?.[0]?.text ?? run.status}`);
  return { ...run, text: result?.content?.[0]?.text ?? "" };
}
function hiddenOrUnsafeSegment(value) {
  return value.split(/[\\/]/).filter(Boolean).some(part => part === ".." || (part.startsWith(".") && part !== ".") || part.includes(":") || part.includes("\0") || isBlockedName(part));
}
function confinedGraphParams(tool, workspace, params) {
  const known = Object.keys(tool.parameters?.properties ?? {}); const safe = {};
  for (const key of known) if (params?.[key] !== undefined) safe[key] = params[key];
  if (safe.path !== undefined) {
    if (typeof safe.path !== "string" || hiddenOrUnsafeSegment(safe.path)) throw new Error("Graph path must be a safe, nonhidden path inside the fixture workspace.");
    safe.path = relative(resolve(workspace), safePath(workspace, safe.path)) || ".";
  }
  if (safe.file !== undefined && (typeof safe.file !== "string" || !safe.file || isAbsolute(safe.file) || hiddenOrUnsafeSegment(safe.file))) throw new Error("Graph file filter must be a safe, nonhidden relative path.");
  return safe;
}
function graphTools(workspace, graphApi, observe, runs) {
  const wrap = (tool) => ({ ...tool, execute: async (id, params, signal, update) => {
    const safe = confinedGraphParams(tool, workspace, params);
    const { result, run } = await runProductionGraphTool(tool, workspace, safe, id, signal ?? new AbortController().signal, typeof update === "function" ? update : () => {});
    runs.push(run); observe({ name: tool.name, paths: [] }); return result;
  } });
  return [wrap(graphApi.MindplaceQueryTool), wrap(graphApi.MindplaceExplainTool), wrap(graphApi.MindplaceBuildTool)];
}
/** Pi's estimateTokens(message: AgentMessage) is per message; sum the assembled context and return null (fail closed) on any non-finite value. */
function approximateMessageTokens(estimateTokens, messages) {
  if (!Array.isArray(messages)) return null;
  let total = 0;
  for (const message of messages) { const value = estimateTokens(message); if (!Number.isFinite(value) || value < 0) return null; total += value; }
  return total;
}
class LimitStop extends Error { constructor(kind) { super(`Evaluation ${kind} limit reached before provider request.`); this.name = "LimitStop"; this.kind = kind; } }
function messageUsage(message) {
  if (message?.role !== "assistant" || !message.usage) return null;
  const input = message.usage.input; const output = message.usage.output;
  return Number.isFinite(input) && Number.isFinite(output) ? { input, output } : null;
}

/** Execute one request with injected SDK objects. This is the offline conformance seam. */
async function executeAdapterRequestImpl(request, deps, diagnosticContext = {}) {
  const stage = (value) => { diagnosticContext.stage = value; };
  stage("request_validation");
  if (request?.protocol !== "pi-mindplace-mp2-adapter-v1") throw new Error("Unsupported adapter protocol.");
  const profile = profileFor(request.provider, request.model);
  if (!profile) throw new Error("Adapter only targets github-copilot/gpt-6-luna or openai/gpt-6.1-sol.");
  if (!request.isolation?.home || !request.isolation?.session || !request.isolation?.temp) throw new Error("Isolated home/session/temp directories are required.");
  const settings = request.settings;
  const expected = profile.settings;
  if (!settings || Object.keys(settings).length !== Object.keys(expected).length || Object.keys(expected).some(k => settings[k] !== expected[k])) throw new Error("Request controls differ from the adapter's frozen supported settings.");
  const workspace = resolve(request.workspace); const graphAvailable = request.tools?.graph?.length > 0;
  if (JSON.stringify(request.tools?.ordinary) !== JSON.stringify(ORDINARY_NAMES) || JSON.stringify(request.tools?.graph ?? []) !== JSON.stringify(graphAvailable ? GRAPH_NAMES : [])) throw new Error("Tool allowlists differ from the frozen protocol.");
  if (graphAvailable && !request.graph?.available) throw new Error("Graph treatment requires graph.available.");
  if (!graphAvailable && request.graph?.available) throw new Error("Map-only treatment must not make a graph available.");
  let credentials;
  stage("credential_store");
  if (profile.subscription) {
    const authPath = request.subscriptionAuthPath;
    if (typeof authPath !== "string" || !authPath || authPath.includes("\0") || !isAbsolute(authPath)) throw new Error("OpenAI subscription profile requires an absolute approved subscriptionAuthPath.");
    if (typeof deps.AuthStorage?.create !== "function") throw new Error("SDK AuthStorage is unavailable; refusing to continue without a restricted credential store.");
    credentials = createRestrictedOAuthStore(deps.AuthStorage.create(authPath), profile.provider);
  } else if (request.subscriptionAuthPath !== undefined) throw new Error("subscriptionAuthPath is only valid for the OpenAI subscription profile.");
  stage("runtime_creation");
  const runtime = await deps.ModelRuntime.create({ ...(credentials ? { credentials } : {}), authPath: join(request.isolation.home, "auth.json"), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  stage("oauth_verification");
  const authentication = credentials ? await verifySubscriptionAuth(runtime, credentials, profile.provider) : undefined;
  stage("model_lookup");
  const registeredModel = runtime.getModel(profile.provider, profile.model);
  if (!registeredModel || registeredModel.provider !== profile.provider || registeredModel.id !== profile.model || registeredModel.type === "classifier" || (profile.api && registeredModel.api !== profile.api)) throw new Error("Pinned chat model is absent from this offline Pi SDK catalog; stop before creating a session.");
  const model = { ...registeredModel, maxTokens: settings.maxOutputTokens, samplingParams: { ...(registeredModel.samplingParams ?? {}) } };
  stage("resource_initialization");
  const settingsManager = deps.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false, maxRetries: 0 }, cacheWarming: "off", defaultThinkingLevel: profile.settings.thinkingLevel });
  const commonPrompt = `You are answering a source-navigation task. Use only supplied files and evidence; do not edit files. State uncertainty when source does not support a claim. Cite workspace-relative file paths and symbols.\n\nRepository map (identical in both treatments):\n${request.context.repositoryMap}`;
  const resourceLoader = new deps.DefaultResourceLoader({ cwd: workspace, agentDir: request.isolation.home, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: commonPrompt, appendSystemPrompt: [] });
  // createAgentSession only reloads a loader it created itself; a caller-supplied loader must be reloaded explicitly.
  if (typeof resourceLoader.reload !== "function") throw new Error("Resource loader cannot be reloaded; refusing to start a session.");
  await resourceLoader.reload();
  const observed = { toolCalls: [], inspectedPaths: new Set(), usage: { inputTokens: 0, outputTokens: 0 }, usageSeen: false, contextEstimateTokens: 0, contextAbort: false, toolLimitAbort: false, outputLimitAbort: false, assistantFailure: null };
  const recordPaths = ({ paths }) => { for (const p of paths ?? []) if (typeof p === "string" && !isAbsolute(p) && !p.split(/[\\/]/).includes("..")) observed.inspectedPaths.add(p); };
  const graphToolRuns = [];
  stage("tool_construction");
  const tools = [...makeOrdinaryTools(deps.Type, workspace, recordPaths), ...(graphAvailable ? graphTools(workspace, deps.graphApi, recordPaths, graphToolRuns) : [])];
  const allowlist = graphAvailable ? [...ORDINARY_NAMES, ...GRAPH_NAMES] : ORDINARY_NAMES;
  stage("session_creation");
  const { session } = await deps.createAgentSession({ cwd: workspace, agentDir: request.isolation.home, modelRuntime: runtime, model, thinkingLevel: settings.thinkingLevel, tools: allowlist, noTools: "all", customTools: tools, sessionManager: deps.SessionManager.inMemory(workspace), settingsManager, resourceLoader });
  if (!session?.agent || typeof session.prompt !== "function" || typeof session.subscribe !== "function") throw new Error("SDK returned an invalid AgentSession.");
  stage("active_tool_configuration");
  const active = session.getActiveToolNames().slice().sort();
  if (JSON.stringify(active) !== JSON.stringify([...allowlist].sort())) { session.dispose(); throw new Error("SDK active tools do not exactly match the approved allowlist."); }
  stage("model_system_prompt_configuration");
  if (session.model?.provider !== profile.provider || session.model?.id !== profile.model || session.thinkingLevel !== profile.settings.thinkingLevel || typeof session.systemPrompt !== "string" || !session.systemPrompt.includes(request.context.repositoryMap)) { session.dispose(); throw new Error("SDK session model, thinking level, or system prompt differs from the approved configuration; stopped before any prompt."); }
  const toolLimit = graphAvailable ? settings.graphToolCalls : settings.ordinaryToolCalls;
  const elapsedStart = performance.now(); let ordinaryCalls = 0; let graphCalls = 0;
  const priorBeforeToolCall = session.agent.beforeToolCall;
  session.agent.beforeToolCall = async (ctx, signal) => {
    const name = ctx.toolCall.name; const isGraph = GRAPH_NAMES.includes(name);
    const count = isGraph ? graphCalls : ordinaryCalls; const limit = isGraph ? settings.graphToolCalls : settings.ordinaryToolCalls;
    if (count >= limit) {
      observed.toolLimitAbort = true; session.agent.abort();
      return { block: true, terminate: true, reason: `Evaluation ${isGraph ? "graph" : "ordinary"} tool-call limit reached; stopping this attempt.` };
    }
    if (isGraph) graphCalls++; else ordinaryCalls++;
    return priorBeforeToolCall?.(ctx, signal);
  };
  const priorPrepareRequest = session.agent.prepareRequest;
  session.agent.prepareRequest = async (requestInfo, signal) => {
    const remaining = settings.maxOutputTokens - observed.usage.outputTokens;
    // Pi 1.2 agent-loop calls prepareRequest/transformContext then the provider unconditionally; abort() alone is not a proven pre-provider stop, so also throw to prevent entry to stream code.
    if (remaining <= 0) { observed.outputLimitAbort = true; session.agent.abort(); throw new LimitStop("output-token"); }
    const estimated = approximateMessageTokens(deps.estimateTokens, requestInfo.context.messages);
    observed.contextEstimateTokens = estimated ?? 0;
    if (estimated === null || estimated > settings.contextEstimateTokens) { observed.contextAbort = true; session.agent.abort(); throw new LimitStop("context"); }
    const next = { ...requestInfo.model, maxTokens: Math.min(settings.maxOutputTokens, remaining) };
    await priorPrepareRequest?.(requestInfo, signal);
    return { model: next };
  };
  const priorTransformContext = session.agent.transformContext;
  session.agent.transformContext = async (messages, signal) => {
    const estimate = approximateMessageTokens(deps.estimateTokens, messages); observed.contextEstimateTokens = estimate ?? 0;
    if (estimate === null || estimate > settings.contextEstimateTokens) { observed.contextAbort = true; session.agent.abort(); throw new LimitStop("context"); }
    return priorTransformContext ? priorTransformContext(messages, signal) : messages;
  };
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_end") {
      if (event.message?.role === "assistant" && ["error", "aborted"].includes(event.message.stopReason)) observed.assistantFailure = event.message.stopReason;
      const usage = messageUsage(event.message);
      if (usage) { observed.usageSeen = true; observed.usage.inputTokens += usage.input; observed.usage.outputTokens += usage.output; }
    }
    if (event.type === "tool_execution_start") {
      observed.toolCalls.push({ name: event.toolName, durationMs: null });
      const args = event.args; if (args?.path && typeof args.path === "string" && !isAbsolute(args.path) && !args.path.split(/[\\/]/).includes("..")) observed.inspectedPaths.add(args.path.replace(/\\/g, "/"));
    }
    if (event.type === "tool_execution_end") {
      const call = [...observed.toolCalls].reverse().find(x => x.name === event.toolName && x.durationMs === null);
      if (call && Number.isFinite(event.durationMs)) call.durationMs = event.durationMs;
    }
  });
  let promptError;
  try { stage("prompt_entry"); diagnosticContext.promptEntered = true; await session.prompt(request.taskText, { expandPromptTemplates: false, source: "rpc" }); }
  catch (error) { promptError = error; }
  finally { unsubscribe(); }
  stage("result_collection");
  const sessionWallMs = performance.now() - elapsedStart;
  const answer = session.getLastAssistantText?.() ?? "";
  const stats = session.getSessionStats?.();
  const answerUsage = stats?.tokens;
  if (!observed.usageSeen && answerUsage && Number.isFinite(answerUsage.input) && Number.isFinite(answerUsage.output)) {
    // Session totals are a Pi aggregate and may include non-provider work; only fall back if the event stream supplied no assistant usage at all.
    observed.usageSeen = true; observed.usage.inputTokens = answerUsage.input; observed.usage.outputTokens = answerUsage.output;
  }
  session.dispose();
  if (promptError && !observed.contextAbort && !observed.toolLimitAbort && !observed.outputLimitAbort) { stage("prompt_entry"); throw promptError; }
  return {
    schemaVersion: 1, provider: profile.provider, model: profile.model, adapterVersion: profile.adapterVersion, settings, ...(authentication ? { authentication } : {}),
    answer: answer || (observed.contextAbort ? "Stopped before provider request: estimated prompt context exceeded the configured bound." : observed.toolLimitAbort ? "Stopped after reaching the configured tool-call limit." : observed.outputLimitAbort ? "Stopped before provider request: total output-token limit was exhausted." : ""),
    usage: {
      inputTokens: observed.usageSeen ? observed.usage.inputTokens : null, outputTokens: observed.usageSeen ? observed.usage.outputTokens : null,
      assistantFailure: observed.assistantFailure,
      stopReason: observed.contextAbort ? "context_budget" : observed.toolLimitAbort ? "tool_limit" : observed.outputLimitAbort ? "output_limit" : null,
      toolDeclarationTokens: null, toolPromptTokens: null,
      sessionWallMs, toolCalls: observed.toolCalls.map(x => ({ name: x.name, durationMs: Number.isFinite(x.durationMs) ? x.durationMs : null })),
      graphToolRuns, inspectedPaths: [...observed.inspectedPaths], retrievedTargets: [], wrongTargetDetours: null,
      measurement: "Pi-normalized assistant message usage; provider-origin/provenance is not independently attested. Tool declaration/prompt token splits and rubric target/detour classification are not separately measurable by this SDK adapter.",
      contextEstimateTokens: observed.contextEstimateTokens, contextBudgetTokens: settings.contextEstimateTokens, contextBudgetKind: "Pi estimate, not exact provider tokenization", contextBudgetAbort: observed.contextAbort,
      toolLimit: toolLimit, toolLimitReached: observed.toolLimitAbort, maxOutputTokens: settings.maxOutputTokens, outputLimitReached: observed.outputLimitAbort,
    },
  };
}

/** Optional safe reporter preserves the established rejection semantics. */
export async function executeAdapterRequest(request, deps, reporter) {
  const context = { stage: "request_validation", promptEntered: false };
  try { return await executeAdapterRequestImpl(request, deps, context); }
  catch (error) {
    if (typeof reporter === "function") reporter(makeAdapterDiagnostic(context.stage, context.promptEntered));
    throw error;
  }
}

/** Static provenance only: package.json pin, lockfile entry, and the version of the SDK package actually resolved. Does not hash installed bytes or touch auth/sessions/models. */
export const PI_SDK_NAME = "@earendil-works/pi-coding-agent";
export const PI_SDK_VERSION = "1.2.0";
export function pinnedSdkProvenance(packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")) {
  const pkg = parseJson(readFileSync(join(packageRoot, "package.json"), "utf8"), "package metadata");
  const declared = pkg.dependencies?.[PI_SDK_NAME] ?? pkg.devDependencies?.[PI_SDK_NAME];
  if (declared !== PI_SDK_VERSION) throw new Error(`Declared Pi SDK dependency must be exactly ${PI_SDK_VERSION}.`);
  const entry = parseJson(readFileSync(join(packageRoot, "package-lock.json"), "utf8"), "dependency lockfile").packages?.[`node_modules/${PI_SDK_NAME}`];
  if (!entry || entry.version !== declared || typeof entry.integrity !== "string" || !/^sha512-[A-Za-z0-9+/=]+$/.test(entry.integrity)) throw new Error("Lockfile Pi SDK entry does not match the declared pinned dependency or lacks integrity.");
  return { version: declared, integrity: entry.integrity };
}
export function resolvedSdkVersion(resolveUrl = (name) => import.meta.resolve(name)) {
  let dir = dirname(fileURLToPath(resolveUrl(PI_SDK_NAME)));
  for (let i = 0; i < 12; i++) {
    const file = join(dir, "package.json");
    if (existsSync(file)) { const pkg = parseJson(readFileSync(file, "utf8"), "resolved SDK metadata"); if (pkg.name === PI_SDK_NAME) return pkg.version; }
    const parent = dirname(dir); if (parent === dir) break; dir = parent;
  }
  throw new Error("Resolved Pi SDK package.json not found.");
}
async function loadLiveDependencies() {
  const pinned = pinnedSdkProvenance(); const actual = resolvedSdkVersion();
  if (actual !== pinned.version) throw new Error(`Resolved Pi SDK version ${actual} differs from pinned ${pinned.version}.`);
  const [sdk, typebox, graphApi] = await Promise.all([import("@earendil-works/pi-coding-agent"), import("typebox"), loadGraphApi()]);
  return { ...sdk, Type: typebox.Type, graphApi };
}
/** Pinned-internal seam: AuthStorage is not root-exported in SDK 1.2.0. Loaded by file URL only after the version provenance check; no I/O at import. */
async function loadPinnedAuthStorage() {
  const url = new URL("./core/auth-storage.js", import.meta.resolve(PI_SDK_NAME));
  const mod = await import(url.href);
  if (typeof mod.AuthStorage?.create !== "function") throw new Error("Pinned SDK AuthStorage seam is unavailable.");
  return mod.AuthStorage;
}
export async function main() {
  let stage = "adapter_imports"; let promptEntered = false; let reportedDiagnostic;
  try {
  stage = "request_validation";
  const requestText = await new Promise((resolveText, reject) => {
    let text = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", chunk => text += chunk); process.stdin.on("end", () => resolveText(text)); process.stdin.on("error", reject);
  });
  const request = parseJson(requestText, "adapter request");
  stage = "adapter_imports";
  const deps = await loadLiveDependencies();
  if (profileFor(request.provider, request.model)?.subscription) deps.AuthStorage = await loadPinnedAuthStorage();
  stage = "request_validation";
  const result = await executeAdapterRequest(request, deps, diagnostic => { reportedDiagnostic = diagnostic; promptEntered = diagnostic.promptEntered; stage = diagnostic.stage; });
  stage = "result_collection"; promptEntered = true;
  process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch {
    const diagnostic = reportedDiagnostic ?? makeAdapterDiagnostic(stage, promptEntered);
    process.stdout.write(`${JSON.stringify(diagnostic)}\n`);
    process.exitCode = 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(() => { process.exitCode = 2; });
