import { afterEach, describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync, utimesSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import extension from "../index.ts";
import { MindplaceQueryTool } from "../src/tools/mindplace-query.ts";
import { MindplaceExplainTool } from "../src/tools/mindplace-explain.ts";
import { KnowledgeGraph } from "../src/graph.ts";
import { detect } from "../src/detect.ts";
import { makeGraphMetadata, getFreshnessCounters, resetFreshnessCounters } from "../src/graph-file.ts";
import { estimateQueryTokens, query as productionQuery, formatQueryResult as productionFormat } from "../src/query.ts";
import type { ExtractionResult } from "../src/types.ts";
// @ts-expect-error The executable evaluation harness is standalone JavaScript outside the TS source include.
const mp2Eval: any = await import("../scripts/mp2-eval.mjs");
// @ts-expect-error Standalone SDK adapter is exercised with an injected fake SDK, never the real registry/auth/transport.
const mp2Adapter: any = await import("../scripts/mp2-pi-sdk-adapter.mjs");
// @ts-expect-error Standalone schema validator used to verify whitelist-only diagnostics.
const mp2Diagnostics: any = await import("../scripts/mp2-adapter-diagnostics.mjs");

const roots: string[] = [];
function root(): string { const path = mkdtempSync(join(tmpdir(), "mindplace-tools-")); roots.push(path); return path; }
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });
function mp2Request(treatment: "map_only" | "graph_optional", base: string): any {
 const graphAvailable = treatment === "graph_optional";
 return {
  protocol: "pi-mindplace-mp2-adapter-v1", taskId: "fake-task", repetition: 1, taskText: "Trace the call chain.", workspace: join(base, "workspace"),
  provider: "github-copilot", model: "gpt-6-luna", settings: { ...mp2Adapter.COMMON_LIMITS }, timeLimitSeconds: 600,
  context: { repositoryMap: "same map context" }, isolation: { home: join(base, "home"), session: join(base, "session"), temp: join(base, "temp") },
  tools: { ordinary: ["list_files", "search_text", "read_file", "read_diff"], graph: graphAvailable ? ["mindplace_query", "mindplace_explain", "mindplace_build"] : [], graphUseRequired: false },
  graph: { available: graphAvailable },
 };
}
const stubTool = (name: string) => ({ name, parameters: { properties: {} }, execute: async () => ({ content: [{ type: "text", text: "" }] }) });
function fakeAdapterDependencies({ estimate = 20, blockAfterTools = false, exhaustOutput = false, noUsage = false }: { estimate?: number; blockAfterTools?: boolean; exhaustOutput?: boolean; noUsage?: boolean } = {}): any {
 const state: any = { sessions: [], runtimes: [], authLookups: 0, prompts: 0, providerCalls: 0 };
 const Type = { Object: (x: unknown) => x, Optional: (x: unknown) => x, String: (x: unknown) => x, Number: (x: unknown) => x, Boolean: (x: unknown) => x };
 class DefaultResourceLoader { options: any; reloads = 0; constructor(options: any) { this.options = options; } async reload() { this.reloads++; } }
 const deps = {
  Type, DefaultResourceLoader, estimateTokens: (message: any) => { assert.equal(typeof message?.role, "string", "Pi estimateTokens takes one AgentMessage, not an array"); return estimate; },
  ModelRuntime: { async create(options: any) { state.runtimes.push(options); return { getModel(provider: string, id: string) { assert.equal(provider, "github-copilot"); assert.equal(id, "gpt-6-luna"); return { provider, id, maxTokens: 128000 }; } }; } },
  SessionManager: { inMemory: (cwd: string) => ({ cwd }) },
  SettingsManager: { inMemory: (settings: any) => ({ settings }) },
  async createAgentSession(options: any) {
   const sessionState: any = { options, disposed: false, listener: undefined, aborted: 0 };
   const agent: any = { abort() { sessionState.aborted++; }, beforeToolCall: undefined, prepareRequest: undefined, transformContext: undefined };
   const session: any = {
    agent, getActiveToolNames: () => options.tools,
    model: options.model, thinkingLevel: options.thinkingLevel, systemPrompt: `base\n${options.resourceLoader.options.systemPrompt}`,
    subscribe(listener: any) { sessionState.listener = listener; return () => { sessionState.listener = undefined; }; },
    async prompt(text: string, promptOptions: any) {
     state.prompts++; assert.equal(text, "Trace the call chain."); assert.equal(promptOptions.expandPromptTemplates, false);
     if (exhaustOutput) sessionState.listener?.({ type: "message_end", message: { role: "assistant", usage: { input: 5, output: 2048 } } });
     if (agent.transformContext) await agent.transformContext([{ role: "user", content: [{ type: "text", text }] }]);
     if (sessionState.aborted) return;
     if (agent.prepareRequest) await agent.prepareRequest({ context: { messages: [] }, model: options.model });
     if (sessionState.aborted) return;
     state.providerCalls++;
     if (blockAfterTools) {
      for (let i = 0; i < 33; i++) {
       const outcome = await agent.beforeToolCall({ toolCall: { name: "list_files" } });
       if (outcome?.block) break;
      }
     } else {
      if (agent.beforeToolCall) await agent.beforeToolCall({ toolCall: { name: "read_file" } });
      if (!noUsage) sessionState.listener?.({ type: "message_end", message: { role: "assistant", usage: { input: 123, output: 87 } } });
      sessionState.listener?.({ type: "tool_execution_start", toolName: "read_file", args: { path: "src/a.ts" } });
      sessionState.listener?.({ type: "tool_execution_end", toolName: "read_file", ...(noUsage ? {} : { durationMs: 12.5 }) });
     }
    },
    getLastAssistantText: () => "The endpoint calls the service. Mind Place graph was optional.",
    getSessionStats: () => noUsage ? undefined : ({ tokens: { input: 123, output: 87 } }),
    dispose() { sessionState.disposed = true; },
   };
   state.sessions.push(sessionState); return { session };
  },
  graphApi: { MindplaceQueryTool: stubTool("mindplace_query"), MindplaceExplainTool: stubTool("mindplace_explain"), MindplaceBuildTool: stubTool("mindplace_build") },
 };
 return { deps, state };
}
function saveGraph(path: string, nodes: ExtractionResult["nodes"], edges: ExtractionResult["edges"] = []): void {
 mkdirSync(join(path, "graph-out"), { recursive: true });
 const kg = KnowledgeGraph.fromExtraction({ nodes, edges });
  writeFileSync(join(path, "graph-out", "graph.json"), JSON.stringify({ ...kg.toJSON() as object, mindplace: makeGraphMetadata(path, detect(path)) }));
}
const ctx = (cwd: string) => ({ cwd }) as any;
function textOf(result: AgentToolResult<unknown>): string { const first = result.content[0]; if (first?.type !== "text") throw new Error("expected text content"); return first.text; }

describe("offline Pi SDK 1.2.0 Luna adapter conformance", () => {
 it("reports safe stage diagnostics while preserving rejection semantics", async () => {
  const base = root();
  const f = fakeAdapterDependencies(); f.deps.ModelRuntime.create = async () => { throw new Error("SECRET-SENTINEL"); };
  let diagnostic: any; await assert.rejects(mp2Adapter.executeAdapterRequest(mp2Request("map_only", base), f.deps, (value: any) => { diagnostic = value; }));
  assert.deepEqual(diagnostic, { schemaVersion: 1, stage: "runtime_creation", code: "runtime_creation_failed", promptEntered: false });
  assert.equal(JSON.stringify(diagnostic).includes("SECRET-SENTINEL"), false);
  assert.equal(mp2Diagnostics.validateAdapterDiagnostic({ ...diagnostic, secret: "SECRET-SENTINEL" }), undefined);
  assert.equal(mp2Diagnostics.validateAdapterDiagnostic({ ...diagnostic, promptEntered: true, stage: "runtime_creation" }), undefined);
  const later = fakeAdapterDependencies(); later.deps.createAgentSession = async () => { throw new Error("private"); };
  diagnostic = undefined; await assert.rejects(mp2Adapter.executeAdapterRequest(mp2Request("map_only", base), later.deps, (value: any) => { diagnostic = value; }));
  assert.equal(diagnostic.stage, "session_creation"); assert.equal(diagnostic.promptEntered, false);
  const prompt = fakeAdapterDependencies(); prompt.deps.createAgentSession = async (options: any) => { const result = await fakeAdapterDependencies().deps.createAgentSession(options); result.session.prompt = async () => { throw new Error("private prompt"); }; return result; };
  diagnostic = undefined; await assert.rejects(mp2Adapter.executeAdapterRequest(mp2Request("map_only", base), prompt.deps, (value: any) => { diagnostic = value; }));
  assert.equal(diagnostic.stage, "prompt_entry"); assert.equal(diagnostic.promptEntered, true);
 });
 it("identifies injected failures across startup and distinguishes prompt failures from collection failures", async () => {
  const secret = "PRIVATE-EXCEPTION-SENTINEL";
  const fail = () => { throw new Error(secret); };
  const withSession = (fake: any, mutate: any) => { const create = fake.deps.createAgentSession; fake.deps.createAgentSession = async (options: any) => { const result = await create(options); mutate(result.session); return result; }; };
  const cases: Array<[string, (fake: any, request: any) => void]> = [
   ["request_validation", (_f, r) => { r.protocol = "invalid"; }],
   ["credential_store", (f, r) => { r.provider = "openai"; r.model = "gpt-6.1-sol"; r.settings = { ...mp2Adapter.profileFor(r.provider, r.model).settings }; r.subscriptionAuthPath = join(root(), "fake-auth.json"); f.deps.AuthStorage = { create: fail }; }],
   ["runtime_creation", f => { f.deps.ModelRuntime.create = fail; }],
   ["oauth_verification", (f, r) => { r.provider = "openai"; r.model = "gpt-6.1-sol"; r.settings = { ...mp2Adapter.profileFor(r.provider, r.model).settings }; r.subscriptionAuthPath = join(root(), "fake-auth.json"); f.deps.AuthStorage = { create: () => ({ list: fail }) }; }],
   ["model_lookup", f => { f.deps.ModelRuntime.create = async () => ({ getModel: fail }); }],
   ["resource_initialization", f => { f.deps.DefaultResourceLoader = class { async reload() { fail(); } }; }],
   ["tool_construction", f => { f.deps.Type.Object = fail; }],
   ["session_creation", f => { f.deps.createAgentSession = fail; }],
   ["active_tool_configuration", f => withSession(f, (s: any) => { s.getActiveToolNames = () => []; })],
   ["model_system_prompt_configuration", f => withSession(f, (s: any) => { s.systemPrompt = "missing map"; })],
   ["prompt_entry", f => withSession(f, (s: any) => { s.prompt = fail; })],
   ["result_collection", f => withSession(f, (s: any) => { s.getLastAssistantText = fail; })],
  ];
  for (const [stage, inject] of cases) {
   const fake = fakeAdapterDependencies(); const request = mp2Request("map_only", root()); inject(fake, request);
   let diagnostic: any;
   await assert.rejects(mp2Adapter.executeAdapterRequest(request, fake.deps, (d: any) => { diagnostic = d; }), () => true, stage);
   assert.deepEqual(diagnostic, { schemaVersion: 1, stage, code: mp2Diagnostics.DIAGNOSTIC_STAGE_CODES[stage], promptEntered: ["prompt_entry", "result_collection"].includes(stage) });
   assert.ok(!JSON.stringify(diagnostic).includes(secret));
  }
 });

 it("rejects malformed, inconsistent, extra-field and log-contaminated diagnostics", () => {
  const valid = { schemaVersion: 1, stage: "runtime_creation", code: "runtime_creation_failed", promptEntered: false };
  assert.deepEqual(mp2Diagnostics.parseAdapterDiagnosticOutput(JSON.stringify(valid)), valid);
  for (const value of [null, [], {}, { ...valid, schemaVersion: 2 }, { ...valid, stage: "SECRET" }, { ...valid, code: "SECRET" }, { ...valid, code: "prompt_failed" }, { ...valid, promptEntered: true }, { ...valid, secret: "SECRET" }]) {
   assert.equal(mp2Diagnostics.parseAdapterDiagnosticOutput(JSON.stringify(value)), undefined);
  }
  for (const text of ["invalid SECRET", `log\n${JSON.stringify(valid)}`, " ".repeat(4097), undefined]) assert.equal(mp2Diagnostics.parseAdapterDiagnosticOutput(text), undefined);
 });

 it("CLI malformed input emits only a safe diagnostic before dependency/auth loading", () => {
  const child = spawnSync(process.execPath, [resolve("scripts/mp2-pi-sdk-adapter.mjs")], { input: "PRIVATE-INVALID-JSON", encoding: "utf8", timeout: 10000 });
  assert.equal(child.status, 2); assert.equal(child.stderr, "");
  assert.deepEqual(JSON.parse(child.stdout), { schemaVersion: 1, stage: "request_validation", code: "invalid_request", promptEntered: false });
 });

 it("real SDK accepts approved low thinking and rejects obsolete off settings with provider execution blocked", () => {
  const child = spawnSync(process.execPath, [resolve("scripts/mp2-offline-startup-probe.mjs")], { encoding: "utf8", timeout: 150000 });
  assert.equal(child.status, 0, "offline startup must accept low and reject obsolete off settings");
  const report = JSON.parse(child.stdout);
  assert.equal(report.offlineOnly, true); assert.equal(report.syntheticCredentialsOnly, true);
  assert.equal(report.originalArtifactsUnchanged, true); assert.equal(report.characterizationPassed, true);
  assert.equal(report.requestedThinkingLevel, "low"); assert.equal(report.attempts.length, 4);
  for (const attempt of report.attempts) {
   assert.equal(attempt.boundaryVerified, true); assert.equal(attempt.expectedOutcomeObserved, true);
   if (attempt.mode === "approved-settings") {
    assert.equal(attempt.session.providerMatches, true); assert.equal(attempt.session.modelMatches, true); assert.equal(attempt.session.mapPresent, true);
    assert.equal(attempt.session.thinkingLevel, "low"); assert.equal(attempt.diagnostic.code, "prompt_failed");
    assert.equal(attempt.diagnostic.promptEntered, true); assert.equal(attempt.sdkPromptBlocked, true);
   } else {
    assert.equal(attempt.session, null); assert.equal(attempt.diagnostic.code, "invalid_request");
    assert.equal(attempt.diagnostic.promptEntered, false); assert.equal(attempt.sdkPromptBlocked, false);
   }
  }
 });

 it("persists only validated failure diagnostics from a canned child process, never stderr or raw output", async () => {
  const valid = { schemaVersion: 1, stage: "session_creation", code: "session_creation_failed", promptEntered: false };
  for (const diagnostic of [valid, { ...valid, secret: "PRIVATE-OUTPUT-SENTINEL" }]) {
   const base = root(); const entry = join(base, "canned-failure.mjs");
   writeFileSync(entry, `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(JSON.stringify(diagnostic))}); process.stderr.write('PRIVATE-STDERR-SENTINEL'); process.exitCode = 2; });`);
   const manifestPath = resolve("evaluation/smoke-task-manifest.json");
   const approval = { ...mp2Eval.approvalInputs(manifestPath), schemaVersion: 1, approved: true, approvedBy: "offline canned child test", approvedAt: new Date().toISOString(), adapterCommand: process.execPath, adapterArgs: [entry], adapterEntry: entry, adapterEntrySha256: mp2Eval.sha256(readFileSync(entry)) };
   const approvalPath = join(base, "approval.json"); writeFileSync(approvalPath, JSON.stringify(approval));
   const outputDirectory = join(base, "results");
   const result = await mp2Eval.runApprovedEvaluation({ manifestPath, outputDirectory, approvalPath, adapterCommand: process.execPath, adapterArgs: [entry] });
   for (const row of result.results) { assert.deepEqual(row.failures, ["adapter exited 2"]); assert.deepEqual(row.metrics.adapterDiagnostic, "secret" in diagnostic ? undefined : valid); }
   for (const name of ["results.json", "run-provenance.json", "blind-score-sheet.json", "scoring-key.sealed.json"]) {
    const text = readFileSync(join(outputDirectory, name), "utf8"); assert.ok(!text.includes("PRIVATE-STDERR-SENTINEL") && !text.includes("PRIVATE-OUTPUT-SENTINEL"));
   }
  }
 });

 it("uses fresh fake SDK sessions, identical task/map/settings, strict arm allowlists, and Pi usage events", async () => {
  const base = root(); const map = mp2Request("map_only", base); const graph = mp2Request("graph_optional", base);
  const { deps, state } = fakeAdapterDependencies();
  const mapResult = await mp2Adapter.executeAdapterRequest(map, deps);
  const graphResult = await mp2Adapter.executeAdapterRequest(graph, deps);
  assert.equal(graphResult.provider, mapResult.provider);
  assert.equal(state.sessions.length, 2); assert.notEqual(state.sessions[0], state.sessions[1]);
  assert.equal(state.prompts, 2); assert.equal(state.authLookups, 0);
  assert.ok(state.runtimes.every((item: any) => item.allowModelNetwork === false && item.refreshOnCreate === false && item.modelsPath === null));
  assert.ok(state.runtimes.every((item: any) => item.authPath.startsWith(join(base, "home"))));
  const mapOptions = state.sessions[0].options; const graphOptions = state.sessions[1].options;
  assert.deepEqual(mapOptions.tools, ["list_files", "search_text", "read_file", "read_diff"]);
  assert.deepEqual(graphOptions.tools, [...mapOptions.tools, "mindplace_query", "mindplace_explain", "mindplace_build"]);
  assert.deepEqual(mapOptions.customTools.map((tool: any) => tool.name), mapOptions.tools);
  assert.deepEqual(graphOptions.customTools.map((tool: any) => tool.name), graphOptions.tools);
  assert.equal(mapOptions.noTools, "all"); assert.equal(graphOptions.noTools, "all");
  assert.equal(mapOptions.model.maxTokens, 2048); assert.equal(graphOptions.model.maxTokens, 2048);
  assert.equal(mapOptions.resourceLoader.options.systemPrompt, graphOptions.resourceLoader.options.systemPrompt);
  assert.deepEqual(map.settings, graph.settings); assert.deepEqual(map.context, graph.context); assert.equal(map.taskText, graph.taskText);
  assert.equal(mapResult.usage.inputTokens, 123); assert.equal(mapResult.usage.outputTokens, 87);
  assert.equal(mapResult.usage.toolDeclarationTokens, null); assert.equal(mapResult.usage.toolPromptTokens, null);
  assert.deepEqual(mapResult.usage.toolCalls, [{ name: "read_file", durationMs: 12.5 }]);
  assert.deepEqual(mapResult.usage.inspectedPaths, ["src/a.ts"]);
  assert.equal(mapResult.provider, "github-copilot"); assert.equal(mapResult.model, "gpt-6-luna");
  assert.equal(graph.graph.graphPath, undefined, "no external graph artifact is assumed");
 });

 it("aborts an over-budget fake context before any provider request and stops after the tool-call cap", async () => {
  const base = root(); const tooLarge = mp2Request("map_only", base); const budgetFake = fakeAdapterDependencies({ estimate: 16001 });
  const aborted = await mp2Adapter.executeAdapterRequest(tooLarge, budgetFake.deps);
  assert.equal(budgetFake.state.providerCalls, 0); assert.equal(aborted.usage.contextBudgetAbort, true);
  assert.equal(budgetFake.state.sessions[0].aborted, 1);
  const bounded = mp2Request("map_only", base); const toolFake = fakeAdapterDependencies({ blockAfterTools: true });
  const capped = await mp2Adapter.executeAdapterRequest(bounded, toolFake.deps);
  assert.equal(capped.usage.toolLimitReached, true); assert.equal(toolFake.state.sessions[0].aborted, 1);
  assert.equal(toolFake.state.runtimes[0].allowModelNetwork, false);
 });

 it("throws from guard hooks so the (fake) provider callback is never reached; actual Pi agent loop is not launched here", async () => {
  const base = root();
  const ctxFake = fakeAdapterDependencies({ estimate: 16001 });
  const ctxResult = await mp2Adapter.executeAdapterRequest(mp2Request("map_only", base), ctxFake.deps);
  assert.equal(ctxFake.state.providerCalls, 0); assert.equal(ctxResult.usage.stopReason, "context_budget");
  const outFake = fakeAdapterDependencies({ exhaustOutput: true });
  const outResult = await mp2Adapter.executeAdapterRequest(mp2Request("map_only", base), outFake.deps);
  assert.equal(outFake.state.providerCalls, 0); assert.equal(outResult.usage.outputLimitReached, true); assert.equal(outResult.usage.stopReason, "output_limit");
  assert.equal(outFake.state.sessions[0].aborted, 1);
  assert.equal(outResult.usage.outputTokens, 2048);
  // Static note: Pi 1.2 agent-loop calls these hooks then the provider unconditionally, so the hooks throw; the real Agent loop is not launched here.
 });

 it("records failed assistant responses without serializing private provider error text", async () => {
  const fake = fakeAdapterDependencies(); const create = fake.deps.createAgentSession;
  fake.deps.createAgentSession = async (options: any) => {
   const result = await create(options); const prompt = result.session.prompt;
   result.session.prompt = async (...args: any[]) => {
    await prompt(...args);
    fake.state.sessions.at(-1).listener?.({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "PRIVATE-AUTH-ERROR-SENTINEL" } });
   };
   return result;
  };
  const result = await mp2Adapter.executeAdapterRequest(mp2Request("map_only", root()), fake.deps);
  assert.equal(result.usage.assistantFailure, "error");
  assert.ok(!JSON.stringify(result).includes("PRIVATE-AUTH-ERROR-SENTINEL"));
 });

 it("reports missing usage/durations as null (never fabricated zero) and truthful legitimate zero usage", async () => {
  const base = root(); const fake = fakeAdapterDependencies({ noUsage: true });
  const result = await mp2Adapter.executeAdapterRequest(mp2Request("map_only", base), fake.deps);
  assert.equal(result.usage.inputTokens, null); assert.equal(result.usage.outputTokens, null);
  assert.deepEqual(result.usage.toolCalls, [{ name: "read_file", durationMs: null }]);
  assert.equal(result.usage.stopReason, null); assert.equal(result.usage.toolLimitReached, false); assert.equal(result.usage.outputLimitReached, false);
  // legitimate zero: stats fallback reports finite zeros only when no event usage was seen
  const zeroResult = await mp2Adapter.executeAdapterRequest(mp2Request("map_only", base), (() => { const f = fakeAdapterDependencies({ noUsage: true }); const c = f.deps.createAgentSession; f.deps.createAgentSession = async (o: any) => { const r = await c(o); r.session.getSessionStats = () => ({ tokens: { input: 0, output: 0 } }); return r; }; return f.deps; })());
  assert.equal(zeroResult.usage.inputTokens, 0); assert.equal(zeroResult.usage.outputTokens, 0);
 });
});

const FIXTURE_FILES: Record<string, string> = {
  "src/a.ts": "export function alpha() { return beta(); }\nexport function beta() { return 1; }\n",
  "src/b.ts": "export function beta() { return 2; }\n",
};
async function adapterGraphTools(): Promise<{ base: string; workspace: string; api: any; byName: (name: string) => any; ordinary: (name: string) => any; prod: (name: string) => any }> {
  const base = root(); const workspace = join(base, "workspace");
  for (const [file, text] of Object.entries(FIXTURE_FILES)) { mkdirSync(join(workspace, file, ".."), { recursive: true }); writeFileSync(join(workspace, file), text); }
  const api = await mp2Adapter.loadGraphApi();
  const { deps, state } = fakeAdapterDependencies(); deps.graphApi = api;
  await mp2Adapter.executeAdapterRequest(mp2Request("graph_optional", base), deps);
  const tools = state.sessions[0].options.customTools;
  const byName = (name: string) => tools.find((tool: any) => tool.name === name);
  const prod = (name: string) => ({ mindplace_build: api.MindplaceBuildTool, mindplace_query: api.MindplaceQueryTool, mindplace_explain: api.MindplaceExplainTool } as any)[name];
  return { base, workspace, api, byName, ordinary: byName, prod };
}
const signal = () => new AbortController().signal;
const adapterCall = (tool: any, workspace: string, params: any) => tool.execute("t", params, signal(), () => {}, { cwd: workspace, hasUI: false });
const productionCall = (tool: any, workspace: string, params: any) => tool.execute("t", params, signal(), () => {}, { cwd: workspace, hasUI: false });

describe("actual production graph tools in the adapter", () => {
  it("exposes production schema/description and matches production output for query and explain (exact, ambiguous, no-match, filters)", async () => {
    const t = await adapterGraphTools();
    for (const name of ["mindplace_build", "mindplace_query", "mindplace_explain"]) {
      assert.equal(t.byName(name).description, t.prod(name).description);
      assert.equal(t.byName(name).parameters, t.prod(name).parameters);
      assert.equal(t.byName(name).label, t.prod(name).label);
    }
    const built = await adapterCall(t.byName("mindplace_build"), t.workspace, { force: true });
    assert.match(textOf(built), /Mind Place built/);
    const cases: Array<[string, any]> = [
      ["mindplace_query", { question: "what does alpha call" }],
      ["mindplace_query", { question: "what does alpha call", budget: 2000, minScore: 0.3 }],
      ["mindplace_explain", { name: "alpha" }],
      ["mindplace_explain", { name: "beta" }],
      ["mindplace_explain", { name: "beta", file: "src/b.ts" }],
      ["mindplace_explain", { name: "beta", type: "function", file: "src/a.ts" }],
      ["mindplace_explain", { name: "doesNotExistAnywhere" }],
    ];
    for (const [name, params] of cases) {
      const actual = await adapterCall(t.byName(name), t.workspace, params); const expected = await productionCall(t.prod(name), t.workspace, params);
      assert.deepEqual(actual, expected, `${name} ${JSON.stringify(params)}`);
    }
    assert.equal((await adapterCall(t.byName("mindplace_explain"), t.workspace, { name: "beta" })).details.status, "ambiguous");
    assert.equal((await adapterCall(t.byName("mindplace_explain"), t.workspace, { name: "doesNotExistAnywhere" })).details.status, "no_match");
  });

  it("matches production for missing, stale, and corrupt graph states", async () => {
    const t = await adapterGraphTools(); const params = { question: "alpha" };
    const compare = async () => {
      for (const name of ["mindplace_query", "mindplace_explain"]) {
        const p = name === "mindplace_query" ? params : { name: "alpha" };
        assert.deepEqual(await adapterCall(t.byName(name), t.workspace, p), await productionCall(t.prod(name), t.workspace, p));
      }
    };
    assert.equal((await adapterCall(t.byName("mindplace_query"), t.workspace, params)).details.status, "not_built"); await compare();
    await adapterCall(t.byName("mindplace_build"), t.workspace, { force: true });
    writeFileSync(join(t.workspace, "src", "a.ts"), "export function changed() {}\n");
    assert.equal((await adapterCall(t.byName("mindplace_query"), t.workspace, params)).details.status, "stale"); await compare();
    writeFileSync(join(t.workspace, "graph-out", "graph.json"), "not json");
    const corrupt = await adapterCall(t.byName("mindplace_query"), t.workspace, params);
    assert.notEqual(corrupt.details.status, "matched"); await compare();
  });

  it("hides production build artifacts from every ordinary tool and confines graph tool paths", async () => {
    const t = await adapterGraphTools(); const run = async (name: string, params: any) => adapterCall(t.ordinary(name), t.workspace, params);
    await adapterCall(t.byName("mindplace_build"), t.workspace, { force: true });
    assert.ok(statSync(join(t.workspace, "graph-out", "graph.json")).isFile());
    const listing = textOf(await run("list_files", {})); const search = textOf(await run("search_text", { query: "alpha" })); const searchAll = textOf(await run("search_text", { query: "graph-out" }));
    for (const text of [listing, search, searchAll]) assert.doesNotMatch(text, /graph-out|\.gitignore|graph\.json|GRAPH_REPORT/);
    assert.match(listing, /src\/a\.ts/);
    for (const [name, params] of [["read_file", { path: "graph-out/graph.json" }], ["read_diff", { path: "GRAPH-OUT/graph.json" }], ["read_file", { path: ".gitignore" }], ["list_files", { path: "graph-out" }], ["search_text", { query: "alpha", path: "graph-out" }], ["read_file", { path: "src/../graph-out/graph.json" }]] as Array<[string, any]>) {
      await assert.rejects(() => run(name, params), /not available|escapes|relative/, `${name} ${JSON.stringify(params)}`);
    }
    for (const params of [{ path: ".." }, { path: "../elsewhere" }, { path: ".hidden" }, { path: "src/.secret" }, { path: "graph-out" }, { path: join(t.base, "abs") }]) {
      await assert.rejects(() => adapterCall(t.byName("mindplace_query"), t.workspace, { question: "alpha", ...params }), /safe|relative|escapes|not available/);
    }
    for (const file of ["/etc/passwd", "..\\x", ".env", "a/.hidden/b.ts"]) {
      await assert.rejects(() => adapterCall(t.byName("mindplace_explain"), t.workspace, { name: "alpha", file }), /file filter/);
    }
  });

  it("provisions via the production build, records side effects/time, and returns legitimate statuses for empty fixtures", async () => {
    const t = await adapterGraphTools();
    const run = await mp2Adapter.provisionGraph(t.api, t.workspace);
    assert.equal(run.name, "mindplace_build"); assert.ok(run.wallMs >= 0); assert.equal(run.sideEffects.createdGraphOut, true); assert.equal(run.sideEffects.graphJsonPresent, true); assert.equal(run.sideEffects.graphJsonChanged, true);
    const empty = root(); mkdirSync(empty, { recursive: true });
    const none = await mp2Adapter.provisionGraph(t.api, empty);
    assert.equal(none.status, "no_supported_source"); assert.equal(none.sideEffects.graphJsonPresent, false); assert.equal(none.sideEffects.graphJsonChanged, false);
    const query = await mp2Adapter.runProductionGraphTool(t.api.MindplaceQueryTool, t.workspace, { question: "alpha" });
    assert.equal(query.run.sideEffects.graphJsonPresent, true); assert.equal(query.run.sideEffects.graphJsonChanged, false, "a read-only query is present but not changed");
  });

  it("blocks DOS short-name and trailing-dot/space variants and rejects junction/symlink escapes", async () => {
    const t = await adapterGraphTools(); const run = async (name: string, params: any) => adapterCall(t.ordinary(name), t.workspace, params);
    await adapterCall(t.byName("mindplace_build"), t.workspace, { force: true });
    for (const path of ["GRAPH-~1/graph.json", "graph~1/graph.json", "graph-out./graph.json", "graph-out /graph.json", ".gitignore.", ".gitignore ", "GITIGN~1"]) await assert.rejects(() => run("read_file", { path }), /not available|escapes|relative/, path);
    const outside = root(); writeFileSync(join(outside, "secret.txt"), "TOPSECRET alpha\n");
    try { symlinkSync(outside, join(t.workspace, "link"), process.platform === "win32" ? "junction" : "dir"); }
    catch (error: any) { if (["EPERM", "EACCES", "ENOSYS"].includes(error?.code)) return; throw error; }
    await assert.rejects(() => run("read_file", { path: "link/secret.txt" }), /Symlink|escapes|not available/);
    await assert.rejects(() => run("list_files", { path: "link" }), /Symlink|escapes|not available/);
    assert.doesNotMatch(textOf(await run("list_files", {})), /secret/);
    assert.doesNotMatch(textOf(await run("search_text", { query: "TOPSECRET" })), /TOPSECRET/);
  });

  it("matches production for incomplete freshness metadata and for pre-cancelled signals", async () => {
    const t = await adapterGraphTools();
    await adapterCall(t.byName("mindplace_build"), t.workspace, { force: true });
    const graphPath = join(t.workspace, "graph-out", "graph.json"); const raw = JSON.parse(readFileSync(graphPath, "utf8"));
    raw.mindplace.scanComplete = false; writeFileSync(graphPath, JSON.stringify(raw));
    for (const [name, p] of [["mindplace_query", { question: "alpha" }], ["mindplace_explain", { name: "alpha" }]] as Array<[string, any]>) {
      const actual = await adapterCall(t.byName(name), t.workspace, p);
      assert.equal(actual.details.status, "unknown"); assert.deepEqual(actual, await productionCall(t.prod(name), t.workspace, p));
    }
    const aborted = new AbortController(); aborted.abort();
    for (const [name, p] of [["mindplace_query", { question: "alpha" }], ["mindplace_explain", { name: "alpha" }], ["mindplace_build", { force: true }]] as Array<[string, any]>) {
      const call = (tool: any) => tool.execute("c", p, aborted.signal, () => {}, { cwd: t.workspace, hasUI: false });
      const actual = await call(t.byName(name)); const expected = await call(t.prod(name));
      assert.equal(actual.details?.status, expected.details?.status, name); assert.deepEqual(actual.content, expected.content, name);
    }
  });
});

describe("production-vs-adapter graph query equivalence", () => {
 it("matches production query output for the same verified workspace graph and production default budget", async () => {
  const base = root(); const workspace = join(base, "workspace"); mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(join(workspace, "src", "a.ts"), "export function alpha() { return beta(); }\nexport function beta() { return 1; }\n");
  const req = mp2Request("graph_optional", base);
  const { deps, state } = fakeAdapterDependencies(); deps.graphApi = await mp2Adapter.loadGraphApi();
  await mp2Adapter.executeAdapterRequest(req, deps);
  const tools = state.sessions[0].options.customTools; const byName = (name: string) => tools.find((tool: any) => tool.name === name);
  const toolContext = { cwd: workspace };
  await byName("mindplace_build").execute("build", {}, undefined, undefined, toolContext);
  const raw = JSON.parse(readFileSync(join(workspace, "graph-out", "graph.json"), "utf8"));
  const question = "what does alpha call";
  const info = `status verified_current; graph ${join(workspace, "graph-out", "graph.json")} (root ${workspace})`;
  const explicit = textOf(await byName("mindplace_query").execute("query", { question, budget: 2000 }, undefined, undefined, toolContext));
  assert.equal(explicit, productionFormat(productionQuery(KnowledgeGraph.fromJSON(raw), question, 2000, "bfs", 0.15, info)));
  const defaulted = textOf(await byName("mindplace_query").execute("query-default", { question }, undefined, undefined, toolContext));
  assert.equal(defaulted, productionFormat(productionQuery(KnowledgeGraph.fromJSON(raw), question, 4000, "bfs", 0.15, info)));
 });
});

describe("tool root and explanation regressions", () => {
 it("runs the explicitly synthetic offline MP2-07 smoke and writes blinded result artifacts", async () => {
  const out = join(root(), "smoke-artifacts");
  const result = await mp2Eval.runOfflineSmoke({ outputDirectory: out });
  const raw = JSON.parse(readFileSync(join(out, "results.json"), "utf8"));
  const blind = JSON.parse(readFileSync(join(out, "blind-score-sheet.json"), "utf8"));
  const key = JSON.parse(readFileSync(join(out, "scoring-key.sealed.json"), "utf8"));
  assert.equal(result.executionStatus, "HARNESS_SIMULATION_NOT_EMPIRICAL");
  assert.equal(result.harnessSimulation, true);
  assert.equal(result.empirical, false);
  assert.equal(result.decisionEligible, false);
  assert.equal(raw.results.length, 54, "nine tasks × three repetitions × two treatments");
  assert.equal(new Set(raw.results.map((row: any) => row.workspaceId)).size, 54, "every arm uses a fresh isolated fixture copy/session");
  assert.equal(raw.results.filter((row: any) => row.treatment === "graph_optional").length, 27);
  assert.equal(raw.results.filter((row: any) => row.treatment === "map_only").length, 27);
  assert.ok(raw.results.some((row: any) => row.treatment === "graph_optional" && row.metrics.toolCallCounts.graph > 0));
  assert.ok(raw.results.filter((row: any) => row.treatment === "map_only").every((row: any) => row.metrics.toolCallCounts.graph === 0));
  assert.ok(raw.results.filter((row: any) => row.graphProvisioning === "cold").every((row: any) => row.repetition === 1));
  assert.ok(raw.results.filter((row: any) => row.graphProvisioning === "reusable").every((row: any) => row.repetition > 1));
  assert.equal(blind.harnessSimulation, true);
  assert.equal(blind.entries.length, 54);
  assert.ok(blind.entries.every((entry: any) => entry.score === null && entry.maxScore > 0));
  assert.ok(blind.entries.every((entry: any) => !("treatment" in entry)));
  assert.equal(Object.keys(key.mapping).length, 54);
  assert.throws(() => mp2Eval.analyzeScoredResults(raw, blind, key), /never eligible/);
 });

 it("accepts only the explicitly designated one-task LIVE SMOKE manifest and keeps full evaluation repetition guard", () => {
  const smokePath = "evaluation/smoke-task-manifest.json";
  const smoke = JSON.parse(readFileSync(smokePath, "utf8"));
  const inputs = mp2Eval.approvalInputs(smokePath);
  assert.equal(smoke.liveSmoke, true);
  assert.equal(smoke.decisionEligible, false);
  assert.equal(smoke.tasks.length * smoke.repetitions * 2, 2, "LIVE SMOKE is bounded to two arm sessions");
  assert.equal(inputs.repetitions, 1);
  assert.ok(mp2Eval.approvalInputs(mp2Eval.DEFAULT_MANIFEST).repetitions >= 2);
  const invalidFullPath = join(root(), "one-repetition-full.json");
  const invalidFull = { ...JSON.parse(readFileSync(mp2Eval.DEFAULT_MANIFEST, "utf8")), repetitions: 1 };
  writeFileSync(invalidFullPath, JSON.stringify(invalidFull));
  assert.throws(() => mp2Eval.approvalInputs(invalidFullPath), /at least two/);
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes: Buffer.from(JSON.stringify({ ...smoke, decisionEligible: true })), manifest: { ...smoke, decisionEligible: true }, approval: {}, adapterCommand: "node", adapterArgs: [] }), /liveSmoke manifests must be exactly/);
  for (const [label, mutate] of [["two reps", { repetitions: 2 }], ["two tasks", { tasks: [smoke.tasks[0], { ...smoke.tasks[0], id: "second" }] }]] as Array<[string, any]>) {
   const bad = { ...smoke, ...mutate }; const badPath = join(root(), `${label.replace(" ", "-")}.json`); writeFileSync(badPath, JSON.stringify(bad));
   assert.throws(() => mp2Eval.approvalInputs(badPath), /liveSmoke manifests must be exactly/, label);
  }
 });

 it("analysis refuses failed attempts and null metrics instead of coercing zero", () => {
  const usage = { inputTokens: 1, outputTokens: 1, sessionWallMs: 1 };
  const row = (failures: string[], inputTokens: number | null) => ({ blindId: "b1", taskId: "t", repetition: 1, treatment: "map_only", failures, metrics: { usage: { ...usage, inputTokens }, toolCallCounts: { ordinary: 0, graph: 0 }, effectiveWallMsIncludingGraphCharge: 1 } });
  const sheet = { runId: "r", harnessSimulation: false, scoringStatus: "BLIND_SCORING_COMPLETE", entries: [{ blindId: "b1", score: 1, maxScore: 5, scorerId: "s" }] };
  const key = { runId: "r", mapping: { b1: { maxScore: 5 } } };
  const results = (r: any) => ({ schemaVersion: 1, empirical: true, harnessSimulation: false, runId: "r", repetitions: 1, seed: 1, results: [r] });
  assert.throws(() => mp2Eval.analyzeScoredResults(results(row(["adapter stopped: tool-call limit reached"], 1)), sheet, key), /refuses failed attempt/);
  assert.throws(() => mp2Eval.analyzeScoredResults(results(row([], null)), sheet, key), /refuses null/);
 });
 it("refuses unapproved or hash-mismatched model execution before any adapter can launch", async () => {
  const manifestBytes = readFileSync(mp2Eval.DEFAULT_MANIFEST);
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  const inputs = mp2Eval.approvalInputs();
  const approval = {
   schemaVersion: 1, approved: true, approvedBy: "test-only", approvedAt: "2026-10-16T12:00:00Z",
   manifestSha256: inputs.manifestSha256, fixtureDigest: inputs.fixtureDigest, harnessSha256: inputs.harnessSha256, rubricSha256: inputs.rubricSha256,
   provider: inputs.provider, model: inputs.model, settings: inputs.settings, repetitions: inputs.repetitions, liveSmoke: inputs.liveSmoke, adapterVersion: inputs.adapterVersion, piSdkVersion: "1.2.0",
   sourceTreeSha256: inputs.sourceTreeSha256, piSdkIntegrity: inputs.piSdkIntegrity, environment: inputs.environment, adapterId: inputs.adapterId, adapterCommand: "not-a-real-command", adapterArgs: [],
  };
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes, manifest, approval: undefined, adapterCommand: "not-a-real-command", adapterArgs: [] }), /No adapter launch is authorized/);
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes, manifest, approval: { ...approval, manifestSha256: "0".repeat(64) }, adapterCommand: approval.adapterCommand, adapterArgs: [] }), /manifest hash mismatch/);
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes, manifest, approval: { ...approval, adapterCommand: "different-command" }, adapterCommand: approval.adapterCommand, adapterArgs: [] }), /Adapter command differs/);
  await assert.rejects(mp2Eval.runApprovedEvaluation({ outputDirectory: join(root(), "blocked"), approvalPath: undefined, adapterCommand: "not-a-real-command", adapterArgs: [] }), /--approval is required/);
  const entry = join(root(), "adapter-entry.mjs"); writeFileSync(entry, "// reviewed test adapter identity fixture\n");
  const pinned = { ...approval, adapterCommand: "node", adapterArgs: [entry], adapterEntry: entry, adapterEntrySha256: mp2Eval.sha256(readFileSync(entry)) };
  assert.equal(mp2Eval.verifyApproval({ manifestBytes, manifest, approval: pinned, adapterCommand: "node", adapterArgs: [entry] }).fixtureDigest, inputs.fixtureDigest);
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes, manifest, approval, adapterCommand: approval.adapterCommand, adapterArgs: [] }), /Approval must pin the adapter entry/);
  const relativePinned = { ...pinned, adapterArgs: [relative(process.cwd(), entry)], adapterEntry: relative(process.cwd(), entry) };
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes, manifest, approval: relativePinned, adapterCommand: "node", adapterArgs: relativePinned.adapterArgs }), /absolute path/);
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes, manifest, approval: { ...pinned, piSdkIntegrity: "sha512-AAAA" }, adapterCommand: "node", adapterArgs: [entry] }), /lock integrity/);
  writeFileSync(entry, "// tampered after approval\n");
  assert.throws(() => mp2Eval.verifyApproval({ manifestBytes, manifest, approval: pinned, adapterCommand: "node", adapterArgs: [entry] }), /Adapter entry file hash mismatch/);
 });
 describe("OpenAI subscription profile (gpt-6.1-sol)", () => {
  const SECRET = "FAKE-SECRET-TOKEN-DO-NOT-LOG";
  const oauth = () => ({ type: "oauth", access: SECRET, refresh: `${SECRET}-r`, expires: 1 });
  function fakeInner(data: Record<string, any>) {
   const calls: string[] = [];
   const inner = {
    async read() { calls.push("read"); throw new Error("read() must never be used: it resolves api_key commands"); },
    async list() { calls.push("list"); return Object.entries(data).map(([providerId, c]) => ({ providerId, type: c.type })); },
    async modify(id: string, fn: any) { calls.push(`modify:${id}`); const next = await fn(data[id]); if (next !== undefined) data[id] = next; return next === undefined ? data[id] : next; },
    async delete() { calls.push("delete"); },
   };
   return { inner, calls, data };
  }
  function openaiRequest(base: string, extra: any = {}): any { return { ...mp2Request("map_only", base), provider: "openai", model: "gpt-6.1-sol", settings: { ...mp2Adapter.profileFor("openai", "gpt-6.1-sol").settings }, subscriptionAuthPath: join(base, "approved-auth.json"), ...extra }; }
  function openaiDeps(data: Record<string, any>, runtimeFlags: any = {}) {
   const fake = fakeAdapterDependencies(); const inner = fakeInner(data); const created: string[] = [];
   fake.deps.AuthStorage = { create(path: string) { created.push(path); return inner.inner; } };
   fake.deps.ModelRuntime = { async create(options: any) {
    fake.state.runtimes.push(options);
    let refreshed = false;
    return { getModel: (provider: string, id: string) => ({ provider, id, api: "openai-responses", maxTokens: 128000 }),
     async refresh(refreshOptions: any) { assert.deepEqual(refreshOptions, { allowNetwork: false, providers: ["openai"] }); fake.state.authRefreshes = (fake.state.authRefreshes ?? 0) + 1; refreshed = true; return { aborted: runtimeFlags.refreshAborted ?? false, errors: runtimeFlags.refreshError ? new Map([["openai", new Error("fake refresh failure")]]) : new Map() }; },
     isUsingSubscription: () => refreshed && (runtimeFlags.subscription ?? true), isUsingOAuth: () => refreshed && (runtimeFlags.oauth ?? true), checkAuth: async () => ({ type: runtimeFlags.checkType ?? "oauth", source: "OAuth" }), getProviderAuthStatus: () => ({ configured: refreshed, source: "OAuth", token: SECRET }) };
   } };
   return { ...fake, inner, created };
  }
  it("restricts the credential store to openai OAuth without calling read() or touching other providers", async () => {
   const { inner, calls, data } = fakeInner({ openai: oauth(), "github-copilot": { type: "oauth", access: "other", refresh: "other", expires: 1 }, anthropic: { type: "api_key", key: "!echo leak" } });
   const store = mp2Adapter.createRestrictedOAuthStore(inner, "openai");
   assert.deepEqual(await store.list(), [{ providerId: "openai", type: "oauth" }]);
   assert.equal((await store.read("openai")).access, SECRET);
   assert.equal(await store.read("anthropic"), undefined);
   assert.ok(!calls.includes("read") && !calls.includes("modify:anthropic") && !calls.includes("modify:github-copilot"));
   await assert.rejects(store.modify("anthropic", async (c: any) => c), /not permitted/);
   await assert.rejects(store.delete("openai"), /disabled/);
   assert.ok(!calls.includes("delete"));
   // normal refresh: same locked inner store, persisted OAuth, other providers untouched
   const refreshed = { ...oauth(), access: "NEW-FAKE-ACCESS" };
   assert.equal((await store.modify("openai", async (c: any) => { assert.equal(c.type, "oauth"); return refreshed; })).access, "NEW-FAKE-ACCESS");
   assert.equal(data.openai.access, "NEW-FAKE-ACCESS"); assert.equal(data.anthropic.key, "!echo leak");
   await store.modify("openai", async () => undefined); assert.ok(data.openai, "returning undefined must not delete");
   await assert.rejects(store.modify("openai", async () => ({ type: "api_key", key: "x" })), /not OAuth/);
   assert.equal(data.openai.access, "NEW-FAKE-ACCESS");
   const bad = mp2Adapter.createRestrictedOAuthStore(fakeInner({ openai: { type: "api_key", key: "!cmd" } }).inner, "openai");
   await assert.rejects(bad.read("openai"), /not OAuth/); await assert.rejects(bad.modify("openai", async (c: any) => c), /not OAuth/);
   const missing = mp2Adapter.createRestrictedOAuthStore(fakeInner({}).inner, "openai");
   assert.equal(await missing.read("openai"), undefined); await assert.rejects(missing.modify("openai", async (c: any) => c), /no openai OAuth/);
  });
  it("runs exact openai/gpt-6.1-sol with the restricted store, isolated runtime options, and no secrets in output", async () => {
   const base = root(); const fake = openaiDeps({ openai: oauth(), other: oauth() });
   const request = openaiRequest(base);
   const result = await mp2Adapter.executeAdapterRequest(request, fake.deps);
   assert.equal(result.provider, "openai"); assert.equal(result.model, "gpt-6.1-sol"); assert.equal(result.adapterVersion, "mp2-pi-sdk-sol-openai-oauth-1.1.0");
   assert.deepEqual(result.settings, { contextEstimateTokens: 16000, maxOutputTokens: 2048, ordinaryToolCalls: 32, graphToolCalls: 16, timeLimitSeconds: 600, thinkingLevel: "low" });
   assert.notEqual(result.adapterVersion, mp2Adapter.ADAPTER_VERSION);
   assert.deepEqual(fake.created, [request.subscriptionAuthPath]);
   assert.equal(fake.state.authRefreshes, 1, "populate the pinned SDK's initially empty auth snapshot with an OpenAI-only local refresh");
   const options = fake.state.runtimes[0];
   assert.equal(options.modelsPath, null); assert.equal(options.allowModelNetwork, false); assert.equal(options.refreshOnCreate, false);
   assert.equal(options.authPath, join(base, "home", "auth.json")); assert.notEqual(options.credentials, fake.inner.inner);
   assert.deepEqual(await options.credentials.list(), [{ providerId: "openai", type: "oauth" }]);
   await options.credentials.modify("openai", async (c: any) => ({ ...c, access: "REFRESHED" }));
   assert.equal(fake.inner.data.openai.access, "REFRESHED", "refresh delegates to the same locked store");
   assert.deepEqual(result.authentication, { type: "oauth", subscription: true, checkSource: "OAuth", statusConfigured: true, statusSource: "OAuth" });
   const serialized = JSON.stringify(result); assert.ok(!serialized.includes(SECRET) && !serialized.includes(request.subscriptionAuthPath));
   assert.equal(fake.state.sessions[0].options.thinkingLevel, "low"); assert.equal(fake.state.sessions[0].options.model.maxTokens, 2048);
   assert.equal(fake.state.sessions[0].options.settingsManager.settings.defaultThinkingLevel, "low");
   assert.equal(fake.state.sessions[0].options.resourceLoader.reloads, 1);
   assert.ok(!fake.state.sessions[0].options.noTools === false);
  });
  it("enforces profile-specific thinking: OpenAI requires low; Copilot requires off; rejected before any session", async () => {
   for (const level of ["off", "high", "minimal", undefined]) {
    const fake = openaiDeps({ openai: oauth() }); const request = openaiRequest(root()); request.settings = { ...request.settings, thinkingLevel: level };
    await assert.rejects(mp2Adapter.executeAdapterRequest(request, fake.deps), /frozen supported settings/, String(level));
    assert.equal(fake.state.sessions.length, 0); assert.equal(fake.state.runtimes.length, 0); assert.equal(fake.state.providerCalls, 0);
   }
   for (const level of ["low", "high"]) {
    const copilot = fakeAdapterDependencies(); const request = mp2Request("map_only", root()); request.settings = { ...request.settings, thinkingLevel: level };
    await assert.rejects(mp2Adapter.executeAdapterRequest(request, copilot.deps), /frozen supported settings/);
    assert.equal(copilot.state.sessions.length, 0);
   }
   const copilot = fakeAdapterDependencies(); await mp2Adapter.executeAdapterRequest(mp2Request("map_only", root()), copilot.deps);
   assert.equal(copilot.state.sessions[0].options.thinkingLevel, "off");
   assert.equal(mp2Adapter.profileFor("github-copilot", "gpt-6-luna").settings.thinkingLevel, "off"); assert.equal(mp2Adapter.COMMON_LIMITS.thinkingLevel, "off");
   assert.ok(Object.isFrozen(mp2Adapter.profileFor("openai", "gpt-6.1-sol").settings));
  });
  it("fails closed before any session for missing/non-OAuth credentials, non-subscription runtime, or bad path", async () => {
   const cases: Array<[string, Record<string, any>, any, any, RegExp]> = [
    ["missing credential", {}, {}, {}, /no stored openai OAuth/],
    ["api key credential", { openai: { type: "api_key", key: "!cmd" } }, {}, {}, /no stored openai OAuth/],
    ["other provider only", { other: oauth() }, {}, {}, /no stored openai OAuth/],
    ["refresh aborted", { openai: oauth() }, { refreshAborted: true }, {}, /availability verification failed/],
    ["refresh error", { openai: oauth() }, { refreshError: true }, {}, /availability verification failed/],
    ["not subscription", { openai: oauth() }, { subscription: false }, {}, /not using openai subscription/],
    ["not oauth runtime", { openai: oauth() }, { oauth: false }, {}, /not using openai subscription/],
    ["check not oauth", { openai: oauth() }, { checkType: "api_key" }, {}, /did not report OAuth/],
    ["missing path", { openai: oauth() }, {}, { subscriptionAuthPath: undefined }, /absolute approved subscriptionAuthPath/],
    ["relative path", { openai: oauth() }, {}, { subscriptionAuthPath: "auth.json" }, /absolute approved subscriptionAuthPath/],
   ];
   for (const [label, data, flags, extra, pattern] of cases) {
    const fake = openaiDeps(data, flags);
    await assert.rejects(mp2Adapter.executeAdapterRequest(openaiRequest(root(), extra), fake.deps), pattern, label);
    assert.equal(fake.state.sessions.length, 0, label); assert.equal(fake.state.providerCalls, 0, label);
   }
   const noStorage = openaiDeps({ openai: oauth() }); delete noStorage.deps.AuthStorage;
   await assert.rejects(mp2Adapter.executeAdapterRequest(openaiRequest(root()), noStorage.deps), /AuthStorage is unavailable/);
  });
  it("rejects other provider/model pairs and Copilot requests carrying an auth path; Copilot behavior is unchanged", async () => {
   for (const [provider, model] of [["openai", "gpt-6-luna"], ["github-copilot", "gpt-6.1-sol"], ["openai", "gpt-6.1-sol-mini"], ["openai-codex", "gpt-6.1-sol"]]) {
    const fake = openaiDeps({ openai: oauth() });
    await assert.rejects(mp2Adapter.executeAdapterRequest(openaiRequest(root(), { provider, model }), fake.deps), /only targets/);
   }
   const copilot = fakeAdapterDependencies();
   await assert.rejects(mp2Adapter.executeAdapterRequest({ ...mp2Request("map_only", root()), subscriptionAuthPath: join(root(), "a.json") }, copilot.deps), /only valid for the OpenAI/);
   const ok = await mp2Adapter.executeAdapterRequest(mp2Request("map_only", root()), copilot.deps);
   assert.equal(ok.adapterVersion, "mp2-pi-sdk-luna-1.0.0"); assert.equal("credentials" in copilot.state.runtimes[0], false); assert.equal("authentication" in ok, false);
  });
  it("stops before any prompt if the session model, thinking level, or system prompt differs", async () => {
   for (const mutate of [(s: any) => { s.model = { provider: "openai", id: "other" }; }, (s: any) => { s.thinkingLevel = "high"; }, (s: any) => { s.thinkingLevel = "off"; }, (s: any) => { s.systemPrompt = "no map"; }]) {
    const fake = openaiDeps({ openai: oauth() }); const create = fake.deps.createAgentSession;
    fake.deps.createAgentSession = async (o: any) => { const r = await create(o); mutate(r.session); return r; };
    await assert.rejects(mp2Adapter.executeAdapterRequest(openaiRequest(root()), fake.deps), /differs from the approved configuration/);
    assert.equal(fake.state.prompts, 0); assert.equal(fake.state.sessions[0].disposed, true);
   }
  });
  it("approval/proposal accept exactly the OpenAI profile on the LIVE SMOKE manifest only", async () => {
   const smokePath = "evaluation/smoke-task-manifest.json"; const manifestBytes = readFileSync(smokePath); const manifest = JSON.parse(manifestBytes.toString("utf8"));
   const authPath = join(root(), "approved-auth.json");
   const entry = join(root(), "adapter-entry.mjs"); writeFileSync(entry, "// identity fixture\n");
   const inputs = mp2Eval.approvalInputs(smokePath, undefined, { provider: "openai", model: "gpt-6.1-sol", subscriptionAuthPath: authPath });
   assert.equal(inputs.provider, "openai"); assert.equal(inputs.model, "gpt-6.1-sol"); assert.equal(inputs.subscriptionAuthPath, authPath);
   assert.equal(inputs.adapterId, "pi-mindplace-mp2-pi-sdk-sol-openai-oauth"); assert.equal(inputs.adapterVersion, "mp2-pi-sdk-sol-openai-oauth-1.1.0"); assert.equal(inputs.runCount, 2);
   assert.equal(inputs.settings.thinkingLevel, "low"); assert.equal(mp2Eval.approvalInputs(smokePath).settings.thinkingLevel, "off");
   const copilotInputs = mp2Eval.approvalInputs(smokePath);
   assert.equal(copilotInputs.provider, "github-copilot"); assert.equal(copilotInputs.adapterVersion, "mp2-pi-sdk-luna-1.0.0"); assert.equal("subscriptionAuthPath" in copilotInputs, false);
   const approval: any = { schemaVersion: 1, approved: true, approvedBy: "test-only", approvedAt: "2026-10-16T12:00:00Z", manifestSha256: inputs.manifestSha256, fixtureDigest: inputs.fixtureDigest, harnessSha256: inputs.harnessSha256, rubricSha256: inputs.rubricSha256, provider: inputs.provider, model: inputs.model, subscriptionAuthPath: authPath, settings: inputs.settings, repetitions: inputs.repetitions, liveSmoke: inputs.liveSmoke, adapterVersion: inputs.adapterVersion, piSdkVersion: "1.2.0", sourceTreeSha256: inputs.sourceTreeSha256, piSdkIntegrity: inputs.piSdkIntegrity, environment: inputs.environment, adapterId: inputs.adapterId, adapterCommand: "node", adapterArgs: [entry], adapterEntry: entry, adapterEntrySha256: mp2Eval.sha256(readFileSync(entry)) };
   const verify = (a: any) => mp2Eval.verifyApproval({ manifestBytes, manifest, approval: a, adapterCommand: "node", adapterArgs: [entry] });
   assert.equal(verify(approval).fixtureDigest, inputs.fixtureDigest);
   for (const level of ["off", "high", "minimal"]) assert.throws(() => verify({ ...approval, settings: { ...approval.settings, thinkingLevel: level } }), /allowlisted provider\/model/, level);
   assert.throws(() => verify({ ...approval, adapterVersion: "mp2-pi-sdk-sol-openai-oauth-1.0.0" }), /allowlisted provider\/model/);
   assert.throws(() => verify({ ...approval, settings: { ...approval.settings, maxOutputTokens: 4096 } }), /allowlisted provider\/model/);
   const schemaDoc = JSON.parse(readFileSync("evaluation/execution-approval.schema.json", "utf8"));
   const Ajv2020: any = (await import("ajv/dist/2020.js")).default;
   const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(schemaDoc);
   const ok = (_schema: any, value: any): boolean => validate(value);
   const withLevel = (a: any, level: string) => ({ ...a, settings: { ...a.settings, thinkingLevel: level } });
   assert.ok(ok(schemaDoc, JSON.parse(JSON.stringify(approval))));
   for (const level of ["off", "high"]) assert.ok(!ok(schemaDoc, withLevel(approval, level)), `openai ${level}`);
   assert.ok(!ok(schemaDoc, { ...approval, adapterVersion: "mp2-pi-sdk-sol-openai-oauth-1.0.0" }));
   const copilotApproval: any = { ...approval, provider: "github-copilot", model: "gpt-6-luna", adapterId: "pi-mindplace-mp2-pi-sdk-luna", adapterVersion: "mp2-pi-sdk-luna-1.0.0", settings: mp2Eval.approvalInputs(smokePath).settings }; delete copilotApproval.subscriptionAuthPath;
   assert.ok(ok(schemaDoc, copilotApproval)); assert.ok(!ok(schemaDoc, withLevel(copilotApproval, "low")));
   assert.throws(() => verify({ ...approval, model: "gpt-6-luna" }), /allowlisted provider\/model/);
   assert.throws(() => verify({ ...approval, provider: "github-copilot" }), /allowlisted provider\/model/);
   assert.throws(() => verify({ ...approval, adapterVersion: "mp2-pi-sdk-luna-1.0.0" }), /allowlisted provider\/model/);
   assert.throws(() => verify({ ...approval, adapterId: "pi-mindplace-mp2-pi-sdk-luna" }), /allowlisted provider\/model/);
   assert.throws(() => verify({ ...approval, subscriptionAuthPath: undefined }), /absolute approved subscriptionAuthPath/);
   assert.throws(() => verify({ ...approval, subscriptionAuthPath: "auth.json" }), /absolute approved subscriptionAuthPath/);
   assert.throws(() => verify({ ...approval, liveSmoke: false }), /LIVE SMOKE/);
   assert.throws(() => mp2Eval.approvalInputs(mp2Eval.DEFAULT_MANIFEST, undefined, { provider: "openai", model: "gpt-6.1-sol", subscriptionAuthPath: authPath }), /LIVE SMOKE/);
   assert.throws(() => mp2Eval.approvalInputs(smokePath, undefined, { provider: "openai", model: "gpt-6.1-sol" }), /absolute --subscription-auth-path/);
   assert.throws(() => mp2Eval.approvalInputs(smokePath, undefined, { provider: "openai", model: "gpt-6-luna", subscriptionAuthPath: authPath }), /Unsupported provider\/model/);
   assert.throws(() => mp2Eval.approvalInputs(smokePath, undefined, { subscriptionAuthPath: authPath }), /only valid with the OpenAI/);
   const schema = JSON.parse(readFileSync("evaluation/execution-approval.schema.json", "utf8"));
   assert.deepEqual(schema.properties.provider.enum, ["github-copilot", "openai"]); assert.ok(schema.properties.subscriptionAuthPath);
  });
  it("child environment carries no API keys; Copilot token only for the Copilot profile", () => {
   const iso = { home: "h", session: "s", temp: "t" };
   const env = { PATH: "p", OPENAI_API_KEY: "k1", ANTHROPIC_API_KEY: "k2", COPILOT_GITHUB_TOKEN: "c", OPENAI_BASE_URL: "u" };
   const openai = mp2Eval.buildChildEnv(iso, { provider: "openai" }, env);
   assert.deepEqual(Object.keys(openai).filter(k => /KEY|TOKEN|OPENAI|ANTHROPIC|COPILOT/.test(k)), []);
   assert.equal(openai.HOME, "h"); assert.equal(openai.PI_CODING_AGENT_DIR, "h");
   const copilot = mp2Eval.buildChildEnv(iso, { provider: "github-copilot" }, env);
   assert.equal(copilot.COPILOT_GITHUB_TOKEN, "c"); assert.ok(!("OPENAI_API_KEY" in copilot) && !("ANTHROPIC_API_KEY" in copilot));
  });
 });
 it("keeps query scope rooted at cwd unless an explicit root is selected", async () => {
  const a = root(), b = root();
  saveGraph(a, [{ id: "a_file", label: "a.ts", type: "file", sourceFile: "a.ts" }, { id: "a_target", label: "alphaTarget", type: "function", sourceFile: "a.ts" }]);
  saveGraph(b, [{ id: "b_file", label: "b.ts", type: "file", sourceFile: "b.ts" }, { id: "b_target", label: "betaTarget", type: "function", sourceFile: "b.ts" }]);
  resetFreshnessCounters();
  const explicit = await MindplaceQueryTool.execute("1", { question: "betaTarget", path: b }, new AbortController().signal, () => {}, ctx(a));
  const relativeRoot = await MindplaceQueryTool.execute("1b", { question: "betaTarget", path: relative(a, b) }, new AbortController().signal, () => {}, ctx(a));
  const implicit = await MindplaceQueryTool.execute("2", { question: "alphaTarget" }, new AbortController().signal, () => {}, ctx(a));
  assert.match(textOf(explicit), /betaTarget/);
  assert.match(textOf(explicit), new RegExp(b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(textOf(implicit), /alphaTarget/);
  assert.doesNotMatch(textOf(implicit), /betaTarget/);
  const operationCounts = getFreshnessCounters();
  assert.equal(operationCounts.rankings, 3, "each successful explicit query records ranking work");
  assert.equal(operationCounts.graphReads, 6, "each query brackets source verification with graph-generation reads");
  assert.equal(explicit.details.root, b);
  assert.equal(relativeRoot.details.root, b);
  const used = explicit.details.tokensUsed;
  const budget = explicit.details.budget;
  if (used === undefined || budget === undefined) throw new Error("query details should include output budget metrics");
  assert.ok(used <= budget);
  assert.ok(estimateQueryTokens(textOf(explicit)) <= budget);
 });

 it("builds directly from the command, refreshes stale graphs, and explains C# callers by short name", async () => {
  const cwd = root();
  mkdirSync(join(cwd, "src"));
  const source = join(cwd, "src", "Service.cs");
  writeFileSync(source, "namespace App; class Service { void Run() { Save(); } void Save() {} void SaveMore() {} }");
  let command!: (args: string, context: unknown) => Promise<void>;
  extension({ registerTool() {}, on() {}, registerCommand(_name: string, config: any) { command = config.handler; } } as any);
  const notices: string[] = [];
  const context = { cwd, hasUI: false, ui: { notify(message: string) { notices.push(message); } } };
  await command("build", context);
  assert.match(notices[0], /Mind Place built/);
  const explain = (name: string) => MindplaceExplainTool.execute("explain", { name }, signal(), () => {}, ctx(cwd));
  const save = await explain("Save");
  assert.equal(save.details.status, "matched");
  assert.match(textOf(save), /← \*\*App.Service.Run\*\*.*Service.cs` L1/);
  assert.equal((await explain("src/Service.cs")).details.status, "matched");
  writeFileSync(source, "namespace App; class Service { void Refresh() {} }");
  assert.equal((await explain("Refresh")).details.status, "stale");
  await command("build", context);
  assert.equal((await explain("Refresh")).details.status, "matched");
  await command("rebuild", context);
  assert.match(notices.at(-1)!, /1 extracted/);
 });

 it("reports exact duplicate symbols as ambiguous and supports file disambiguation", async () => {
  const path = root();
  saveGraph(path, [
   { id: "a_article", label: "Article", type: "class", sourceFile: "src/a.ts", sourceLocation: "L2" },
   { id: "b_article", label: "Article", type: "class", sourceFile: "src/b.ts", sourceLocation: "L4" },
   { id: "query_file", label: "src/query.ts", type: "file", sourceFile: "src/query.ts" },
   { id: "query_symbol", label: "query", type: "function", sourceFile: "src/query.ts" },
   { id: "article_settings", label: "ArticleSettingsReferences", type: "class", sourceFile: "src/settings.ts" },
   { id: "tk_update", label: "TkUpdateSession", type: "class", sourceFile: "src/session.ts" },
   { id: "tk_update_event", label: "TkUpdateSessionEvent", type: "class", sourceFile: "src/events.ts" },
   { id: "qualified_article", label: "Demo.Article", type: "class", sourceFile: "src/demo.ts" },
  ]);
  const ambiguous = await MindplaceExplainTool.execute("1", { name: "Article" }, new AbortController().signal, () => {}, ctx(path));
  const selected = await MindplaceExplainTool.execute("2", { name: "Article", file: "src/a.ts" }, new AbortController().signal, () => {}, ctx(path));
  const file = await MindplaceExplainTool.execute("3", { name: "src/query.ts" }, new AbortController().signal, () => {}, ctx(path));
  const shortName = await MindplaceExplainTool.execute("3b", { name: "query" }, new AbortController().signal, () => {}, ctx(path));
  const longerName = await MindplaceExplainTool.execute("3c", { name: "ArticleSettingsReferences" }, new AbortController().signal, () => {}, ctx(path));
  const prefix = await MindplaceExplainTool.execute("4", { name: "TkUpdateSession" }, new AbortController().signal, () => {}, ctx(path));
  const eventName = await MindplaceExplainTool.execute("4b", { name: "TkUpdateSessionEvent" }, new AbortController().signal, () => {}, ctx(path));
  const qualified = await MindplaceExplainTool.execute("5", { name: "Demo.Article" }, new AbortController().signal, () => {}, ctx(path));
  const none = await MindplaceExplainTool.execute("6", { name: "MissingSymbol" }, new AbortController().signal, () => {}, ctx(path));
  assert.equal(ambiguous.details.status, "ambiguous");
  assert.deepEqual(ambiguous.details.candidates?.map((candidate: { id: string }) => candidate.id), ["a_article", "b_article"]);
  assert.doesNotMatch(JSON.stringify(ambiguous.details.candidates), /article_settings/i, "Article must not fuzzy-match ArticleSettingsReferences");
  assert.match(textOf(ambiguous), /src\/a\.ts/);
  assert.equal(selected.details.status, "matched");
  assert.equal(selected.details.nodeId, "a_article");
  assert.match(textOf(file), /src\/query\.ts/);
  assert.equal(file.details.nodeId, "query_file", "an exact path resolves to the file node");
  assert.equal(shortName.details.nodeId, "query_symbol", "an exact symbol name resolves independently of its file path");
  assert.equal(longerName.details.nodeId, "article_settings");
  assert.equal(prefix.details.nodeId, "tk_update");
  assert.equal(eventName.details.nodeId, "tk_update_event");
  assert.equal(qualified.details.nodeId, "qualified_article");
  assert.equal(none.details.status, "no_match");
 });

 it("returns duplicate qualified-name ambiguity in the same order regardless of insertion order", async () => {
  const firstRoot = root(), reversedRoot = root();
  const qualifiedNodes = [
   { id: "z_qualified", label: "Demo.Article", type: "class", sourceFile: "src/z.ts" },
   { id: "a_qualified", label: "Demo.Article", type: "class", sourceFile: "src/a.ts" },
  ];
  saveGraph(firstRoot, qualifiedNodes);
  saveGraph(reversedRoot, [...qualifiedNodes].reverse());
  const first = await MindplaceExplainTool.execute("1", { name: "Demo.Article" }, new AbortController().signal, () => {}, ctx(firstRoot));
  const reversed = await MindplaceExplainTool.execute("2", { name: "Demo.Article" }, new AbortController().signal, () => {}, ctx(reversedRoot));
  assert.equal(first.details.status, "ambiguous");
  assert.equal(reversed.details.status, "ambiguous");
  assert.deepEqual(first.details.candidates?.map((candidate: { id: string }) => candidate.id), ["a_qualified", "z_qualified"]);
  assert.deepEqual(reversed.details.candidates?.map((candidate: { id: string }) => candidate.id), first.details.candidates?.map((candidate: { id: string }) => candidate.id));
 });

 it("budgets the actual query tool response after the lifecycle hook", async () => {
  const base = root();
  const longRoot = join(base, "p".repeat(40), "q".repeat(40), "r".repeat(40));
  mkdirSync(longRoot, { recursive: true });
  saveGraph(longRoot, [{ id: "deploy_file", label: "scripts/deploy.sh", type: "file", sourceFile: "scripts/deploy.sh" }]);
  let before: ((event: any, context: any) => any) | undefined;
  const pi = { registerTool() {}, registerCommand() {}, on(name: string, handler: any) { if (name === "before_agent_start") before = handler; } } as any;
  extension(pi);
  const hookResult = before!({ systemPrompt: "BASE" }, { cwd: longRoot });
  assert.match(hookResult.systemPrompt, /optional navigation aid/i);

  const minimum = await MindplaceQueryTool.execute("budget", {
   question: "deploy ".repeat(200), path: longRoot, budget: 1,
  }, new AbortController().signal, () => {}, ctx(base));
  const minimumText = textOf(minimum);
  assert.equal(minimum.details.budget, 160, "positive budgets below the normalized minimum become 160 tokens");
  assert.equal(minimum.details.tokensUsed, estimateQueryTokens(minimumText), "the tool's final visible content, including its graph status/path notice, is estimated");
  assert.ok(estimateQueryTokens(minimumText) <= 160);
  assert.match(minimumText, /status verified_current/);
  assert.ok(minimumText.includes("deploy.sh"), "file-only graph hits remain useful through the real tool response");
  assert.ok(minimumText.includes("…"), "long question/path display is safely abbreviated");

  const invalid = await MindplaceQueryTool.execute("invalid", {
   question: "deploy", path: longRoot, budget: Number.POSITIVE_INFINITY,
  }, new AbortController().signal, () => {}, ctx(base));
  assert.equal(invalid.details.status, "execution_error");
  assert.match(textOf(invalid), /budget must be a finite positive number/);
 });

 it("refuses stale graph results from explicit queries", async () => {
  const path = root(); const source = join(path, "source.ts"); writeFileSync(source, "export const target = true;\\n");
  saveGraph(path, [{ id: "target", label: "secretTarget", type: "function", sourceFile: "source.ts" }]);
  writeFileSync(source, "export const target = false;\\n");
  const result = await MindplaceQueryTool.execute("stale", { question: "secretTarget" }, new AbortController().signal, () => {}, ctx(path));
  assert.equal(result.details.status, "stale");
  assert.match(textOf(result), /No graph results were returned/);
  assert.doesNotMatch(textOf(result), /secretTarget/);
 });

 it("distinguishes missing and corrupt graph tool states", async () => {
  const missing = root();
  const absent = await MindplaceQueryTool.execute("1", { question: "symbol" }, new AbortController().signal, () => {}, ctx(missing));
  assert.equal(absent.details.status, "not_built");
  mkdirSync(join(missing, "graph-out")); writeFileSync(join(missing, "graph-out", "graph.json"), "not json");
  const corrupt = await MindplaceExplainTool.execute("2", { name: "symbol" }, new AbortController().signal, () => {}, ctx(missing));
  assert.equal(corrupt.details.status, "unknown");
 });

 it("keeps lifecycle guidance advisory and supports an explicit off mode", async () => {
  const path = root();
  let before: ((event: any, context: any) => any) | undefined;
  let commandHandler: ((args: string | undefined, context: any) => Promise<void>) | undefined;
  const pi = {
   registerTool() {}, registerCommand(_name: string, config: any) { commandHandler = config.handler; },
   on(name: string, handler: any) { if (name === "before_agent_start") before = handler; },
  } as any;
  extension(pi);
  const previous = process.env.PI_MINDPLACE_CONTEXT;
  try {
   resetFreshnessCounters();
   delete process.env.PI_MINDPLACE_CONTEXT;
   const prompt = before!({ systemPrompt: "BASE" }, { cwd: path }).systemPrompt;
   assert.match(prompt, /not_built/i);
   assert.match(prompt, /optional/i);
   assert.doesNotMatch(prompt, /MUST|FIRST:|20-100x|build it immediately/i);
   saveGraph(path, [{ id: "source", label: "source.ts", type: "file", sourceFile: "source.ts" }]);
   const withGraph = before!({ systemPrompt: "BASE" }, { cwd: path }).systemPrompt;
   assert.match(withGraph, /optional navigation aid/i);
   assert.match(withGraph, /not_checked/i);
   assert.doesNotMatch(withGraph, /MUST|FIRST:|20-100x|build it immediately/i);
   assert.doesNotMatch(withGraph, /Optional Mind Place repository map/);
   process.env.PI_MINDPLACE_CONTEXT = "map";
   const firstMap = before!({ systemPrompt: "BASE" }, { cwd: path }).systemPrompt;
   assert.match(firstMap, /does not read an unverified graph/i);
   const passiveCounts = getFreshnessCounters();
   assert.equal(passiveCounts.sourceWalks + passiveCounts.sourceReads + passiveCounts.sourceHashes + passiveCounts.graphReads + passiveCounts.graphParses + passiveCounts.rankings, 0);
   assert.equal(passiveCounts.passivePrompts, 3);
   let verifiedStatus = "";
   await commandHandler!("status", { cwd: path, ui: { notify(message: string) { verifiedStatus = message; } } });
   assert.match(verifiedStatus, /verified_current/);
   resetFreshnessCounters();
   const graphPath = join(path, "graph-out", "graph.json"); const graphStat = statSync(graphPath);
   const updated = KnowledgeGraph.fromExtraction({ nodes: [{ id: "source", label: "target.ts", type: "file", sourceFile: "target.ts" }], edges: [] });
   writeFileSync(graphPath, JSON.stringify(updated.toJSON()));
   utimesSync(graphPath, new Date(graphStat.atimeMs), new Date(graphStat.mtimeMs));
   const updatedMap = before!({ systemPrompt: "BASE" }, { cwd: path }).systemPrompt;
   assert.match(updatedMap, /does not read an unverified graph/i);
   assert.doesNotMatch(updatedMap, /target\.ts|source\.ts/);
   const counts = getFreshnessCounters();
   assert.equal(counts.sourceWalks, 0);
   assert.equal(counts.sourceReads, 0);
   assert.equal(counts.sourceHashes, 0);
   assert.equal(counts.graphReads, 0);
   assert.equal(counts.graphParses, 0);
   assert.equal(counts.rankings, 0);
   assert.equal(counts.passivePrompts, 1);
   let statusNotice = "";
   await commandHandler!("status", { cwd: path, ui: { notify(message: string) { statusNotice = message; } } });
   assert.match(statusNotice, /unknown/, "legacy graph replacement remains unknown instead of borrowing old verification");
   process.env.PI_MINDPLACE_CONTEXT = "off";
   assert.equal(before!({ systemPrompt: "BASE" }, { cwd: path }).systemPrompt, "BASE");
  } finally {
   if (previous === undefined) delete process.env.PI_MINDPLACE_CONTEXT;
   else process.env.PI_MINDPLACE_CONTEXT = previous;
  }
 });
});
