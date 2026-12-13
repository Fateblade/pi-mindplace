# Mind Place continuation summary

## Current position

The core software work in `IMPLEMENTATION_PLAN_2.md`, MP2-01 through MP2-06, is implemented and independently reviewed. MP2-07 remains empirically incomplete. The adapter invokes actual production build/query/explain tools in disposable fixture workspaces. A separately approved two-session OpenAI subscription smoke completed after the thinking-level correction. Both sessions returned answers using ordinary tools, but neither invoked a graph tool. No full evaluation, blinded scoring, or keep/restrict/retire decision has run.

The user chose **Fix and validate** after offline reproduction identified a Windows imported-call binding bug behind the fixture's partial-build symptom. After the fix and isolated validation, the user approved exactly two post-fix live attempts. Smoke-003 completed with a `complete` production graph build, no failures and no model-invoked graph calls. Both sessions verified subscription OAuth. That approval is consumed. The subsequent PR #1 merge-readiness pass covers code, validation and branch delivery only, not additional live trials.

Read [the current validation ledger](BRANCH_VALIDATION.md) first. It supersedes older adapter-divergence findings and test counts. Earlier plans and reviews describe historical snapshots; their execution or commit authorizations do not apply to new work.

## What changed and why

### Navigation is optional

The first implementation pass removed graph-first instructions and unsupported savings claims. Direct search, source reads, diffs, runtime evidence, and documentation remain valid alternatives. Build/query/explain tools are still available, but passive prompts do not trigger builds or modify the worktree. Explicit builds preserve automatic graph-output ignore behavior and provide an `autoIgnore=false` opt-out.

This avoids forcing graph work onto tasks where ordinary navigation is simpler. Whether the graph earns its extra tools and build cost remains an empirical question.

### Lookup and output are more predictable

- Build, query, and explain share project-root handling. Results identify their scope instead of silently switching roots.
- Explain prefers exact identities and symbols, supports disambiguation, and returns candidates rather than choosing an arbitrary duplicate.
- Retrieval separates lexical relevance from centrality and graph coverage. File-only matches remain useful.
- Final query text, including status and scope notices, is trimmed against a normalized character-based token estimate. This is not exact provider token accounting.
- File ranking uses a graph-instance file-to-symbol index instead of scanning every node for each selected file.

The regressions cover the named symbol collisions, insertion-order independence, long inputs, invalid/minimum budgets, and the real lifecycle-hook-then-tool path.

### Relationship extraction is conservative

C# declarations and references are collected across the detected root before binding. Supported unique qualified calls, base types, namespace imports, aliases, static imports, and partial declarations retain real finished-graph edges. Ambiguous overloads, unknown receivers, and external references remain unresolved rather than receiving guessed targets.

Supported TS/JS and C# nested callables have owner-aware identities. Inner calls are not also attributed to their outer function. Known unsupported forms produce diagnostics. Cache schema 8 invalidates incompatible extraction records. The build rebinds cached module imports and calls against the current project and resolves nested functions by walking their enclosing callable scopes.

The original Windows fix restored `handleRequest -> authorize` in the smoke fixture. The subsequent review also covered parent-directory imports, commented-out imports and files with colliding flattened names. Graph generation 4 uses path- and extension-aware IDs. `/mindplace build` refreshes old generations locally; `/mindplace rebuild` forces re-extraction.

This remains syntax-based analysis. Compiler semantics, cross-assembly resolution, inherited member lookup, virtual dispatch, and exhaustive grammar coverage are not implemented.

### Freshness moved off the passive prompt path

The user approved on-demand verification:

- Passive guidance performs no source walks, source reads/hashes, graph-byte reads/parsing, or ranking. It reports `not_checked` or a cheap `not_built` result.
- `PI_MINDPLACE_CONTEXT=off` adds no guidance. Passive `map` mode does not read or render an unverified graph map.
- `/mindplace status`, query, and explain verify supported-file membership/content and graph generation. Only `verified_current` permits graph results. Other states return status notices.
- Legacy, malformed, incomplete, unreadable, or uncertain data does not become current merely because it loaded successfully.
- Builds compare pre/post inventories and publish graph JSON through a temporary file and atomic rename. Detected concurrent changes fail closed.

Verification describes observations over a read interval, not an atomic whole-tree snapshot. There is no cross-process lock or guarantee of detecting completely unobserved A-to-B-to-A edits. Synthetic operation counters demonstrate passive work removal; they do not establish production latency or agent savings.

### Strict validation is reproducible in isolation

Development types are pinned to Pi SDK 1.2.0 and TypeScript 5.9.3 with strict NodeNext checking. Tool-result return types now conform to the SDK without casts or error suppression.

The published pi-ai declarations omit JSON import attributes. The user authorized a declaration-only correction, guarded by exact version, package integrity, declaration inventory, and expected content. It changes no runtime JavaScript or API shapes. Remove it when a supported upstream release fixes the declarations, then repeat fresh validation.

Use the authoritative validation entry point:

```text
node tests/validate-development.mjs
```

It snapshots the current tracked and non-ignored untracked files, installs dependencies with lifecycle scripts disabled, applies the guarded declaration correction inside that snapshot, runs strict type checking and both test suites, and transfers the generated lockfile only after success. It cleans the snapshot afterward. It does not install the SDK into the root checkout.

The README and CI now use this validator as the authoritative fresh-validation path. The root dependencies have also been installed with lifecycle scripts disabled. Plain root `npm run typecheck` still encounters the known upstream JSON-import declaration defect; only the isolated validator applies the guarded correction. CI targets Node 26 on Linux and Windows and checks for lockfile drift. Hosted CI has not been run in this follow-up.

## Progress and evidence

| Work | State |
| --- | --- |
| MP2-01 development dependencies, strict checking, clean install | Accepted, with the authorized upstream declaration workaround |
| MP2-02 C# project-local relationship binding | Accepted for the documented syntax-only scope |
| MP2-03 nested callable ownership and provenance | Accepted with explicit unsupported-language boundaries |
| MP2-04 freshness contract | On-demand contract approved by the user |
| MP2-05 freshness implementation and measurements | Accepted with documented filesystem/concurrency limits |
| MP2-06 ranking, explain, and final output-budget evidence | Accepted |
| MP2-07 matched-agent evaluation | Bounded OpenAI smoke completed; graph tools not model-invoked; full evaluation remains blocked |

Latest parent-run post-edit evidence:

- Isolated fresh-install validator and strict full-workspace type check passed on Node 26.8.1 / npm 11.19.0, Windows.
- Full suite: **117/117 passed**.
- Focused suite: **80/80 passed**.
- The package installed in an empty consumer project; its registered tools built and queried the fixture without a model.
- The unchanged smoke fixture now builds through the production tool as `complete`, with seven nodes, eight edges, no diagnostics and both expected call links. Fresh and cached incremental builds passed in disposable workspaces.
- Working diff whitespace check passed. The validator regenerated the lockfile for the direct compatible C grammar pin.

The earlier low-thinking smoke remains in `evaluation/artifacts/openai-subscription-smoke-002/`, separate from the failed first smoke and historical offline reports. Its graph build recorded `partial`; those artifacts were hash-checked unchanged. The separately approved post-fix run is in `evaluation/artifacts/openai-subscription-smoke-003/`, with a `complete` graph build and no failures. Both arms again used ordinary tools only. These runs confirm subscription/session setup, ordinary-tool execution and the corrected production build, not graph usefulness or live query/explain behavior. Results remain unscored and decision-ineligible.

## What remains

### Finish evaluation fidelity before full trials

The harness has task/rubric manifests, fixture hashes, execution-approval checks, seeded treatment ordering, separate workspaces, cold/reusable graph accounting, blinded score-sheet formats, and paired analysis. Supported profiles are `github-copilot/gpt-6-luna` with `off` thinking and subscription-only `openai/gpt-6.1-sol` with `low` thinking. The completed smoke used OpenAI. Full evaluation remains unapproved.

The main remaining problems are:

1. Tool-level production fidelity is covered by direct production invocation and comparison regressions, including schemas, query/explain output and freshness states. This is a constrained tool treatment, not a complete production extension/lifecycle replication. The smoke did not exercise model-invoked graph tools.
2. The C# fixture is synthetic and small/medium. Its directory name does not establish representative large-project coverage.
3. The two smoke sessions recorded SDK-normalized usage and elapsed time, not independently attested billing or comparative usefulness. Tool-declaration/prompt splits remain unavailable, not zero. The context ceiling is estimated, not an exact provider-token cap.
4. The OpenAI smokes verified subscription OAuth and corrected low-thinking setup for their frozen snapshots. Smoke-003 also observed a complete post-fix production build. Copilot entitlement and endpoint compliance remain unverified. The latest two-attempt approval is consumed; any new live execution needs fresh explicit approval.

The draft full run is nine tasks, three repetitions, and two treatments, totaling 54 invocations. That remains a proposal, not approval. The completed OpenAI smoke authorized only its exact two-session attempt, not these invocations or another smoke.

### Smaller deferred software limits

- The ranking index assumes graph nodes are not replaced or structurally mutated in place without changing map identity/size.
- `tokensUsed` measures the final formatted character estimate, not provider tokenizer output.
- Some C# forms, including `global::` imports, remain untested or unsupported. Unsupported-callable diagnostics are not exhaustive.

## Resume in this order

1. Read [the current validation ledger](BRANCH_VALIDATION.md) and keep software completion separate from empirical completion.
2. Preserve the original failed smoke, historical offline report and completed low-thinking smoke as separate evidence. The current binding fix must not rewrite their recorded outcomes.
3. No live execution is currently authorized. If requested later, rerun validation, freeze a fresh source/manifest/environment proposal, and obtain explicit approval. Prior approvals do not cover changed source. The smoke manifest is one task, one repetition and two treatment sessions.
4. Close representative-fixture, model-invoked graph-tool and measurement gaps before a larger matched run. Record unavailable metrics honestly.
5. Obtain separate approval for larger runs and blind scoring. Retain failures and report paired uncertainty before deciding keep/restrict/retire.

Do not retune tasks or the rubric after seeing real outcomes. An unfavorable or inconclusive result is valid.

## References and repository state

- [Current validation and evaluation boundaries](BRANCH_VALIDATION.md)
- [Second implementation plan](../IMPLEMENTATION_PLAN_2.md)
- [Core software review](IMPLEMENTATION_2_FINAL_REVIEW.md)
- [Binding review](IMPLEMENTATION_2_BINDING_REVIEW.md)
- [Freshness acceptance](IMPLEMENTATION_2_FRESHNESS.md) and [review](IMPLEMENTATION_2_FRESHNESS_REVIEW.md)
- [Evaluation proposal and adapter limits](IMPLEMENTATION_2_EVALUATION.md)
- [Latest offline evaluation review](IMPLEMENTATION_2_EVALUATION_FINAL_REVIEW.md)
- [Original evaluation protocol](QUALITY_EVALUATION.md)

The branch is `feat/csharp-support`, tracking `origin/feat/csharp-support` in the user's fork. This delivery combines preserved first-pass work with the second implementation pass, evaluation preparation, and this handoff. Local `.pi/plan-mode/` state is not a project deliverable and is excluded.

The PR includes the adapter, diagnostics, offline probe and software fixes. Historical smoke outputs and scoring keys are operator-local, excluded from Git and the npm package. No live evaluation or saved provider credentials are required to reproduce the development checks.
