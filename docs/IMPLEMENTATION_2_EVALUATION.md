# MP2-07 evaluation status and proposal

The bounded OpenAI low-thinking smoke and a separately approved post-fix smoke completed. The latest production graph build reported `complete`; neither session invoked a graph tool. Results remain unscored and decision-ineligible. Latest isolated evidence is strict full-workspace typechecking, 72 focused tests and 108 full tests. No further live invocation, full evaluation or blinded scoring is authorized. See [the current validation ledger](BRANCH_VALIDATION.md).

The proposal and implementation-pass sections below retain the earlier Copilot design and its historical approval boundaries. The follow-up sections record the failed OpenAI smoke, offline startup diagnosis, profile correction, completed smoke and Windows binding fix. The original offline-only decision was superseded only for the explicitly approved smoke attempts, not for broader evaluation.

## Implemented harness and offline evidence

- Nine hand-authored tasks/rubrics over checked-in synthetic repositories; three repetitions and two randomized treatments yield 54 planned calls. The C# navigation fixture is now a 36-source-file multi-module repository with a six-step order submission route (controller → gateway → handler/policy → service/validator → repository contract/implementation), plus similar `SubmitAsync`, `Validate`, and `SaveAsync` names in unrelated feature modules. The target map and rubric are written independently of Mind Place output.
- `scripts/mp2-pi-sdk-adapter.mjs` implements `pi-mindplace-mp2-adapter-v1` using the documented Pi coding-agent SDK 1.2.0: one fresh `ModelRuntime` and `SessionManager.inMemory()`/`AgentSession` per invocation; exact model selection; a fixed, resource-isolated loader; custom read-only ordinary tools; graph tools only in the graph treatment; SDK session usage/tool events; and pre-request/tool-call limit guards. It does not import the SDK at module load: tests inject a fake SDK/runtime/session. Most conformance tests inject a fake SDK. A dedicated real-SDK regression uses synthetic credentials with network access denied and the actual prompt method replaced by a throwing marker.
- The graph arm runs the actual production `MindplaceBuildTool`/`MindplaceQueryTool`/`MindplaceExplainTool` objects (production name, label, description, parameters, defaults, `inspectGraph` freshness) inside the disposable fixture workspace with a headless context (`hasUI: false`). The adapter only confines `path`/`file` arguments (safe, relative, nonhidden, inside the fixture) and records per-call wall time and artifact side effects (`usage.graphToolRuns`). Production build writes `graph-out/` and may create/modify `.gitignore` in the disposable workspace; these are recorded as `createdGraphOut`, `graphJsonPresent` (exists afterward, true even for read-only queries), `graphJsonChanged` (content-fingerprint difference; an identical rewrite is not observable), `createdGitignore`, `modifiedGitignore`. No external graph artifact is assumed.
- Approval freezes the manifest, fixture bytes, runner, adapter entry, package source boundary and lockfile. `sourceTreeSha256` covers every file under `src/`, the runner, adapter and diagnostic contract, package metadata/lockfile, and the graph HTML asset. Approval is checked before adapter process launch and fails closed on any mismatch.
- `blind-score-sheet.json` contains arm/tool words normalized to neutral placeholders; raw answer text remains only in the arm-labelled raw result artifact and is not the scoring input. Instructions require independent per-task rubric scoring and linear 0–5 normalization by the same task maximum for both hidden arms, prohibit treatment guessing, and say navigation coverage alone is not answer quality. Preserve the original normalized scoring sheet and evidence; do not retune tasks/rubrics after outcomes.
- Injected fake-SDK conformance covers session freshness, exact allowlists, identical common prompt/map/settings, disabled model-network refresh, isolated auth path, pre-request budget abort, tool-call termination, SDK-style usage/tool events, and no real credential/provider path. Approval tests verify missing/tampered approvals fail before launch. These tests are not an agent trial.

## Pi SDK/model evidence and settings proposal

The installed **Pi coding-agent SDK 1.2.0** documentation and declarations were inspected, including SDK, models/providers/configuration/settings/sessions/security/compaction/environment/CLI integration and checked examples for custom models, tool allowlists, auth, in-memory settings/sessions and full control. The installed `pi-ai` raw Copilot catalog contains an exact **chat** model `github-copilot/gpt-6-luna` using `openai-responses`, model ID `gpt-6-luna`, 1,000,000-token advertised context, 128,000 maximum output, reasoning enabled and `thinkingLevelMap.off = "none"`. This is static installed catalog metadata, **not** proof that the user's runtime registry, Copilot subscription, account entitlement, credentials, service availability, or any server-side revision is available. Fake-session tests do not consult saved credentials or a provider. The guarded real-SDK regression checks local startup using synthetic credentials and denied network access. An authorized live process still fails closed if the selected model is absent.

The settings to freeze for review are exactly:

```json
{
  "contextEstimateTokens": 16000,
  "maxOutputTokens": 2048,
  "ordinaryToolCalls": 32,
  "graphToolCalls": 16,
  "timeLimitSeconds": 600,
  "thinkingLevel": "off"
}
```

There is deliberately **no** temperature, `top_p`, sampling override, or reasoning-effort field: this proposal does not assume that the Copilot endpoint accepts those controls. Pi's exact Luna catalog maps thinking `off` to provider `none`; a future dry preflight must still confirm effective session model/thinking selection without sending a prompt. The output cap is set in the per-session model `maxTokens` and reduced to remaining total output budget before each request; over-cap reported usage fails closed. Ordinary tool allowance is exactly `list_files`, `search_text`, `read_file`, and `read_diff` in both arms. The graph treatment alone has optional `mindplace_query`, `mindplace_explain`, and `mindplace_build`; the map treatment has none. The same task text, fixed system instructions and fixture README map are used in both arms.

**Control/measurement semantics are intentionally limited and explicit:**

- The 16,000 context bound is a hard pre-provider-request abort using Pi's documented character/token estimator (`estimateTokens`) over the assembled SDK context. It is an **estimated context bound**, not exact provider tokenization, server enforcement, or billed input-token cap. The estimator is checked before each request; if it exceeds the cap, the agent is aborted before another provider request.
- Maximum output is capped through Pi's model `maxTokens` request setting and the adapter tracks remaining aggregate response usage across turns. It is the strongest SDK-level control available here; an endpoint ignoring/rewriting the field cannot be independently attested. Any Pi-normalized usage beyond 2,048 fails validation.
- `beforeToolCall` blocks the 33rd ordinary call or 17th graph call and aborts the session. Identical ordinary-call ceiling in both arms; no shell, write, edit, MCP or other tools are loaded.
- Parent harness hard-kills an adapter process after 600 seconds. This is process wall time, not provider server execution time.
- Input/output totals come from Pi-normalized assistant message usage. The SDK does not attest whether every count is provider-originated versus normalized/fallback, and there is no independent Copilot billing/identity attestation. Tool declaration and prompt token splits are `null` (unmeasured, not zero). Tool call names come from SDK events and durations are retained only when the event supplies them. Target retrieval and wrong-target detours are not supplied to the adapter (that would leak rubric targets); adapter reports `wrongTargetDetours: null`; answer correctness remains a blind human-rubric task.

## Copilot proposal isolation, authentication and graph routing

Each attempt gets a separate workspace, home/config directory, session directory, temp directory and (graph artifacts are production `graph-out/` inside the disposable workspace, hidden from ordinary tools). The SDK uses `ModelRuntime.create({ authPath: <isolated>/auth.json, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false })`, in-memory settings/session state and no discovered extensions/skills/prompts/themes/context files. No auth file is copied or created. In an authorized process, Pi's documented provider credential interface may resolve only `COPILOT_GITHUB_TOKEN`; the parent passes through that environment variable alone from provider credentials, never logs or serializes its value, and does not read private Pi session history. Other unrelated environment variables are not inherited (except minimal process/platform variables). This is credential pass-through, not evidence a token is set or valid. The parent must specifically authorize the future Copilot provider request before any such process runs.

Ordinary file tools resolve paths inside the fixture, reject symlinks/path escapes, have bounded reads, and cannot execute commands or write. Optional graph tools are the production tools rooted at the fixture workspace; production freshness verification returns no graph information for missing/stale/corrupt graphs. Ordinary list/search/read tools reject and skip (including during recursion) any `graph-out` path segment (case, trailing-dot, 8.3 variants), the root `.gitignore`, and colon-containing segments; symlinks are rejected/skipped.

### OpenAI ChatGPT-subscription profile (`openai` / `gpt-6.1-sol`, LIVE SMOKE only)

A second exact allowlisted pair, `openai`/`gpt-6.1-sol` (catalog API `openai-responses`), is accepted **only** for the one-task one-repetition LIVE SMOKE manifest (two arm sessions). Adapter ID `pi-mindplace-mp2-pi-sdk-sol-openai-oauth`, version `mp2-pi-sdk-sol-openai-oauth-1.1.0`; the Copilot profile keeps its legacy ID/version `pi-mindplace-mp2-pi-sdk-luna` / `mp2-pi-sdk-luna-1.0.0` and behavior. Approval and request carry `subscriptionAuthPath` (absolute, user-approved path; path only, never credential bytes; not recorded in run provenance or adapter output). Copilot approvals must omit it.

Proposal: `node scripts/mp2-eval.mjs --proposal --manifest evaluation/smoke-task-manifest.json --provider openai --model gpt-6.1-sol --subscription-auth-path <absolute path>` (default provider/model remain Copilot Luna; mismatched pairs are rejected).

Auth handling: the adapter wraps the SDK `AuthStorage` for the approved path in a provider-restricted `CredentialStore`: only `openai` OAuth is readable/modifiable; `list()` returns only `{providerId:"openai", type}`; `delete` is disabled; other providers return nothing / reject writes. `AuthStorage.read()` resolves `api_key` command values, so it is never called: reads use `modify("openai", fn → undefined)`, which in pinned SDK 1.2.0 returns the current value under the file lock without writing. Normal OAuth refresh goes through the same locked `modify` (refreshed credential must remain `oauth`; returning `undefined` never deletes). `AuthStorage` is not root-exported in SDK 1.2.0, so the live adapter loads `dist/core/auth-storage.js` by file URL relative to the resolved SDK entry, only after the version/lock provenance check — an internal pinned seam that must be re-reviewed on any SDK upgrade. The runtime is created with `credentials: <restricted store>`, isolated `authPath`, `modelsPath: null`, `allowModelNetwork: false`, `refreshOnCreate: false`. Before any session, the adapter fails closed unless the stored credential is `oauth`, `isUsingSubscription('openai')` and `isUsingOAuth('openai')` are true, and `checkAuth('openai')` reports `oauth`; only nonsecret facts (`authentication` block with type/subscription flags and sanitized source labels) are captured. API keys and environment fallback are not permitted: the child environment contains no API-key variables (`COPILOT_GITHUB_TOKEN` only for the Copilot profile). The adapter explicitly `reload()`s its resource loader and, before the first prompt, verifies `session.model` provider/id, the exact profile thinking level (`low` for OpenAI, `off` for Copilot), and that `systemPrompt` contains the supplied repository map.

## Reproducible approval proposal (not approved)

- **Provider/model:** `github-copilot` / `gpt-6-luna`, exact chat model only; no fallback/alias. The adapter/approval require exactly this pair. The catalog's display ID is not a provider-side model revision attestation.
- **Absolute adapter paths:** the adapter is spawned with the fixture workspace as cwd, so `adapterEntry` must be an absolute path identical to the corresponding `adapterArgs` element (relative entries are rejected); use an absolute adapter command too (e.g. the full path to `node`) so PATH is not trusted.
- **SDK provenance:** approval records `piSdkIntegrity` (the `package-lock.json` sha512 for the exact pinned dependency). The runtime adapter checks the `package.json` pin, lock version/integrity, and the version of the actually resolved SDK package (static file reads only; installed bytes are not re-hashed, and no auth/session/ModelRuntime is created by the check).
- **SDK/adapter:** Pi coding-agent SDK `1.2.0`; adapter ID `pi-mindplace-mp2-pi-sdk-luna`, version `mp2-pi-sdk-luna-1.0.0`; exact adapter command/argument vector, entry SHA-256, runner SHA-256, and source-tree digest must be supplied in a manually authorized artifact.
- **Controls/treatments:** the exact JSON settings above, same common prompt/map and ordinary allowlist, graph tools optional only in graph arm. Repetition 1 is charged cold graph build; repetitions 2–3 use reusable graph preparation with build duration amortized as reported.
- **Design/environment:** 9 tasks × 3 repetitions × 2 arms = 54 invocations; seed `271828`; pair by task/repetition and randomize arm order. Freeze current Node version, platform, architecture, OS, CPU, locale and timezone from `--proposal`; any mismatch stops. The approved source digest covers all project source imported by the runner/adapter, tool declarations/implementations, package lock and visualization asset; the fixture digest separately covers all fixtures.
- **Scoring/analysis:** use the fixed rubric and treatment-neutralized score sheet only; preserve scorer evidence, adjudicate disagreements before unblinding. Normalize each task score by that task's fixed max onto 0–5 equally for either treatment. Report every task/repetition pair and failures; overall interval is task-cluster bootstrap with 10,000 resamples. Decision eligibility remains false; an independent human review is mandatory.

Print the proposal only (no session/model/provider process):

```text
node scripts/mp2-eval.mjs --proposal
```

Before any run the authorized user must review the *current* proposal/digests, registry/auth preflight boundaries, exact runtime SDK/model and environment, fixture/rubric, adapter behavior, and scoring instructions. They must then explicitly authorize creating a manual `evaluation/execution-approval.json` conforming to the schema. No approval was created by this work. The approval verifier checks the exact model, supported controls, source/harness/adapter/fixture/manifest/rubric/environment hashes, command arguments, SDK and adapter versions before fixture execution or process launch. The gated form, only after approval, is:

```text
node scripts/mp2-eval.mjs --run --manifest evaluation/task-manifest.json --approval evaluation/execution-approval.json --adapter <ABSOLUTE_PATH_TO_NODE> --adapter-arg <ABSOLUTE_PATH_TO>/scripts/mp2-pi-sdk-adapter.mjs --out evaluation/artifacts/approved-run-001
```

Offline canned simulation remains separate and permanently marks all artifacts `harnessSimulation: true`, `empirical: false`, `decisionEligible: false`:

```text
node scripts/mp2-eval.mjs --smoke --out evaluation/artifacts/offline-smoke
```

## Revised fidelity contract and issue ledger (implementation pass)

The harness intends to run in disposable fixture workspaces; graph artifacts must remain outside ordinary list/search/read visibility, and source/path filtering must reject escapes and symlinks. Build effects and elapsed time must be retained, including generated artifacts and any `.gitignore` change. Production build's automatic ignore behavior can modify fixture sources, so a production-equivalent build must capture/restore or explicitly account for that mutation before ordinary-arm comparisons; never silently expose the delta as an ordinary-treatment difference.

A one-task, two-arm, one-repetition manifest is now present at `evaluation/smoke-task-manifest.json`, explicitly labeled `LIVE SMOKE ONLY` and `decisionEligible:false`. Full evaluation remains guarded at two repetitions. This proposal is not execution authorization; no approval artifact, credential access, model execution, or smoke was created. Approval schema permits a one-repetition tuple only with the described smoke manifest; the runner enforces it: `liveSmoke:true` requires exactly manifest ID `mp2-live-smoke-v1`, `decisionEligible:false`, one task and one repetition; every other manifest needs at least two repetitions. Results carry `liveSmoke`; the result schema allows one repetition only then.

Scorer-key boundary: only `blind-score-sheet.json` is shared with scorers; `scoring-key.sealed.json` and raw results live in the same output folder and must be withheld by the operator (no technical separation is implemented).

Issue ledger:
- **VALIDATED / major:** adapter uses the actual production graph tools; passing regressions compare schema, description and output (query, explain exact/ambiguous/no-match/filters, missing/stale/corrupt).
- **VALIDATED / major:** harness provisions through the production build tool in the disposable workspace (reusable runs copy a production build's graph-out/.gitignore and rebase only the recorded root); build time/status/side effects are recorded in rows.
- **VALIDATED / major:** ordinary tools block graph-out/.gitignore in read/search/list and recursion; graph path/file arguments are confined. DOS short-name (`~digit`), trailing dot/space variants and root `.gitignore` variants are blocked; a junction/symlink escape regression exists (skipped only if the OS refuses link creation). Incomplete freshness metadata and pre-cancelled-signal equivalence with production are regression-tested.
- **DONE / minor:** smoke manifest is explicitly one-task/one-repetition/two-arm and decision-ineligible; schema documents the exception. Runner validation is enforced (see above).

## Measurement and abort semantics added in the audit pass

- Missing assistant usage is reported `null` (never fabricated zero); a legitimate zero is kept zero. Missing tool durations are `null`. Failed attempts record `inputTokens/outputTokens: null`, empty tool calls, and `wrongTargetDetours: null`. Context, tool-call and output-limit stops are recorded as attempt `failures` with the reason (and `usage.stopReason`). `analyzeScoredResults` refuses any failed attempt or null/missing metric rather than coercing zero.
- Static evidence from the locally installed Pi 1.2 `pi-agent-core` (`agent-loop.js` ~123–142, ~263–276): `prepareRequest`, `transformContext` and the provider call run unconditionally, so `abort()` alone does not prove a pre-provider stop. The context/output guards therefore set a flag, call `abort()`, and **throw** a local limit exception from the hook; offline tests show a fake provider callback is never reached after the throw. This is local 1.2 source evidence (not the 1.3 global docs); the real Agent loop and actual provider abort hooks remain unverified and no runtime claim is made.

## Remaining uncertainties/blockers

1. No user-approved runtime preflight or Luna/Copilot session has been performed; exact account availability, token validity and live server behavior/revision remain unknown.
2. Pi SDK usage is normalized/self-reported, not independently provider-attested; tool declaration/prompt usage splits and correctness detours cannot be independently measured by the adapter.
3. A Pi context estimator cannot guarantee an exact token-level provider context cap. This must remain labelled approximate and cannot support exact token-budget claims.
4. SDK controls and static catalog do not guarantee the remote Copilot endpoint honors the output cap/thinking mapping; any observed discrepancy blocks the real trial and requires new approval.
5. These 36 C# files provide meaningful multi-hop/ambiguity navigation, but the fixture remains synthetic and is not representative of a production-sized repository.
6. The full matched evaluation, blinded scoring, cost/savings conclusions, and any keep/restrict/retire decision remain unapproved and unrun.

## Subscription smoke follow-up and safe failure diagnostics

The pre-run statements above describe earlier implementation passes. A later user-approved `openai/gpt-6.1-sol` subscription smoke attempted the two arms once each. Both adapter processes exited with status 2 without returning usable answers or telemetry. Their original artifacts remain in `evaluation/artifacts/openai-subscription-smoke-001/`. Failure-path empty tool-call arrays are placeholders for unavailable telemetry, not proof that no tool or provider activity occurred. The discarded exceptions cannot be recovered from those artifacts.

The adapter now emits a bounded diagnostic JSON object on caught failures, containing only `schemaVersion`, a predefined `stage`, its predefined `code`, and `promptEntered`. Stages cover imports, request validation, credential/runtime/OAuth checks, model lookup, resources, tools, session creation/configuration, prompt entry, and result collection. `promptEntered` records entry into `session.prompt()`, not whether a provider received a request. Static import failures or forced process termination can still leave no diagnostic.

The runner retains a complete validated stdout diagnostic as optional `metrics.adapterDiagnostic` even when the child exits nonzero. It rejects unknown fields, inconsistent stage/code/entry combinations, and oversized or log-contaminated payloads. Raw stderr, exception messages and stacks are not retained. The shared diagnostic contract is included in the approval source digest. These diagnostics do not retry the smoke or establish its original failure cause; another live attempt requires fresh approval.

## Offline startup reproduction

Run `node scripts/mp2-offline-startup-probe.mjs` to characterize the pinned SDK startup without a provider request. It uses the smoke fixture and `buildChildEnv`, generates synthetic OAuth data in disposable directories, and launches the real adapter/SDK under Node 26 permissions with network, child processes and workers denied. File access is restricted to the checkout and scratch tree. Trusted native addons are allowed for the SDK and parser dependencies, so this is not an OS sandbox. A preload replaces the actual SDK `AgentSession.prompt()` with a throwing marker before adapter execution. A `.git` sentinel at the scratch root bounds SDK ancestor discovery; it is an explicit difference from the original smoke environment. Scratch data is removed in `finally`.

The initial offline report at `evaluation/artifacts/openai-offline-startup-001/report.json` captured both actual-catalog arms reproducing `session_configuration_mismatch` before prompt entry. Provider/model, repository map and tool counts match. Requested thinking is `off`, but the real session reports `low`. The pinned `openai/gpt-6.1-sol` catalog has `thinkingLevelMap.off: null` and `minimal: null`; SDK 1.2.0 `createAgentSession()` calls `clampThinkingLevel()`, which selects the lowest supported level, `low`. The adapter correctly refuses a session that differs from the approved `off` setting. Earlier fake-SDK tests copied the requested thinking level directly and did not model this behavior.

The initial counterfactual changed only the child's in-memory model metadata to permit `off`. Both arms then reached the throwing prompt marker. This isolated the capability mismatch, without claiming that the provider supports `off` or recovering the original discarded exception. That historical report is preserved.

The user subsequently chose `low` thinking for the OpenAI profile. Canonical frozen settings now live on `profileFor(provider, model).settings`: OpenAI is `low`, Copilot remains `off`, and all numeric limits above are unchanged. The OpenAI adapter version is `mp2-pi-sdk-sol-openai-oauth-1.1.0`. Both the approval schema and runtime enforce this exact pair of provider-specific settings; old `off`/1.0.0 OpenAI approvals are rejected. The effective session-thinking guard remains enabled.

The current offline probe no longer overrides model metadata. In both arms, the approved `low` settings must reach the throwing prompt marker using the real catalog, while obsolete `off` settings must fail request validation before session creation. The regression test checks both cases, and original smoke artifact hashes are checked before and after the probe. No further live invocation is authorized by this diagnostic command; fresh exact run approval is required.

## Approved low-thinking smoke result

After validation and independent review, the user explicitly approved exactly two additional low-thinking attempts. The run completed against source digest `b070789cc2c8bd9aeb6e7109426b327958980a57ee67f10bd51d9adf44a4e52a`. Artifacts are in `evaluation/artifacts/openai-subscription-smoke-002/`; the failed smoke and initial offline report remain unchanged. Both attempts verified subscription OAuth, returned answers, stayed within the limits, and recorded no failures. No retries were launched.

| Treatment | Adapter wall time | Pi-normalized input/output tokens | Ordinary/graph calls |
| --- | --- | --- | --- |
| Graph optional | 14.56 s | 2446 / 206 | 2 / 0 |
| Map only | 13.89 s | 1198 / 227 | 2 / 0 |

Both answers trace `handleRequest -> authorize -> authenticateToken` and cite the fixture source paths. This is not a blinded correctness score. The graph arm's production build reported `partial`, and the model did not invoke any graph tool. The smoke therefore confirms the corrected subscription/session setup and ordinary-tool execution, not live query/explain execution or graph usefulness. Usage is SDK-normalized rather than independent billing evidence. Results remain unscored and `decisionEligible: false`; the full matched evaluation and any further live invocation remain unauthorized.

## Offline partial-build diagnosis and Windows fix

After the smoke, the user authorized offline diagnosis and chose to fix and validate the reproduced defect. Building the unchanged `small-ts-shell` fixture through the production tool in a disposable Windows workspace reported `partial`, seven nodes and seven edges. All three files were scanned and extracted, with no skipped files or scan warnings. One `unresolved_reference` diagnostic identified the imported `authorize` call in `src/server.ts`.

The detector emits native Windows backslash `sourceFile` paths. `resolveModulePath()` returns forward-slash paths. Literal imported-target comparisons in `bindProjectLocalCalls()` therefore missed declarations. A differential extraction with the same source and forward-slash file paths restored `handleRequest -> authorize` and removed the diagnostic.

The fix normalizes separators only in named/default import target comparisons and namespace-member target comparisons. It preserves stored paths, node IDs, ambiguity rules and cache schema 7. Cached unbound references still undergo project binding. Three native-path regressions cover named aliases, default imports and namespace members with fresh and fully cached extraction. All three failed before the fix on this Windows host and pass afterward.

The unchanged fixture now builds as `complete`, seven nodes, eight edges and no diagnostics. Both `handleRequest -> authorize` and `authorize -> authenticateToken` survive fresh production builds and cached incremental rebuilds. This is offline verification only. It explains the reproduced partial-build symptom, not a new live graph-tool result. The historical smoke artifacts retain their original status and measurements.

Fresh isolated validation passed strict full-workspace typechecking, 72 focused tests and 108 full tests. The binding suite passes 18/18. The generated lockfile is unchanged and `git diff --check` passes. Active LSP reported zero diagnostics without confirming clean rechecks. See [the validation ledger](BRANCH_VALIDATION.md).

The binding fix changes the approved source snapshot. Any further live invocation requires a new frozen proposal and explicit approval. This offline follow-up made no fixture/rubric changes, saved-credential reads, model-backed evaluation attempts, commits or pushes.

## Approved post-fix smoke result

The user reviewed a freshly frozen proposal and explicitly approved exactly two live attempts, one per arm, with no retries. Source digest was `9ea5dac0da1dd4b3af1e90d515de372cef1a7b4f135da4ea66c15d0c7254ccd0`; manifest, fixture and rubric hashes match smoke-002. Provider/model, low thinking, subscription-only OAuth and all numeric limits were unchanged. The approval was schema-validated and source/environment checked before execution. The temporary execution-approval file was removed afterward.

Artifacts are in `evaluation/artifacts/openai-subscription-smoke-003/`. Both sessions verified subscription OAuth, returned answers and recorded no failures. Both answers trace `handleRequest -> authorize -> authenticateToken`, cite source paths and note that the fixture does not show HTTP listener/router wiring. This is an unscored observation, not blinded correctness scoring.

| Treatment | Adapter wall time | Pi-normalized input/output tokens | Ordinary/graph calls |
| --- | --- | --- | --- |
| Graph optional | 29.14 s | 2446 / 213 | 2 / 0 |
| Map only | 13.55 s | 1219 / 252 | 3 / 0 |

The graph arm's production build reported `complete`, with 29.59 milliseconds of build time charged separately. Neither model invoked a graph tool. This confirms the post-fix build and session setup in the approved live smoke, not model-invoked query/explain or graph usefulness. These single observations do not support comparative latency, quality or savings conclusions. Usage remains SDK-normalized, not independently attested billing.

The retained result passed `evaluation/result.schema.json` validation. All four prior smoke/offline artifact directories were hash-checked unchanged. No automatic retries, fixture/rubric changes, private-session reads, API-key fallback, commits or pushes occurred. The exact two-attempt authorization is consumed. Results are unscored and `decisionEligible:false`; further live attempts, full evaluation and blinded scoring need separate approval.
