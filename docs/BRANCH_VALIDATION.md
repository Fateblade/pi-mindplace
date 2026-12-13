# Branch validation and evaluation handoff

## PR #1 merge-readiness check

The branch was fast-forwarded to `132c096` before the local follow-up. This section supersedes the older software counts and cache versions below; the historical smoke results refer only to their frozen snapshots.

- Windows x64, Node 26.8.1 / npm 11.19.0: `node tests/validate-development.mjs` passed isolated installation, guarded SDK declaration checks, strict typechecking, **80/80 focused** and **117/117 full** tests. The lockfile now pins `tree-sitter-c` directly for consumers.
- A consumer install of the original tarball timed out while npm alternated incompatible Tree-sitter versions. The corrected package installed with scripts disabled in an empty temporary project. Its 22 files exclude `.pi/`, evaluation inputs and outputs, tests and operator scripts. The package was loaded via Jiti and its registered tools were exercised without a model. Fresh and incremental builds of `small-ts-shell` produced seven nodes, eight edges and no diagnostics; all three files were reused on refresh. Query and explain showed `handleRequest → authorize → authenticateToken` with source locations.
- Cache version 8 stores unresolved module imports and uses distinct file and symbol identities. Graph metadata generation 4 rejects older bindings. Run `/mindplace build` once after upgrading. The async build now loads and saves the cache once per pass, and cancellation during extraction leaves the prior cache intact.
- Added regression coverage for lexical ownership, Windows and parent paths, newly appearing modules, file-ID collisions, graph integrity and direct command builds. Query shows call/inheritance context even without shared search terms. Explain prioritizes exact short symbols and shows connected source locations.
- No new live provider run or scoring. Raw evidence stays local under ignored `evaluation/artifacts/`; it is not required for validation. Hosted CI is separate from this local evidence.

## Prior evaluation decision and scope

MP2-01 through MP2-06 are implemented. MP2-07 is empirically incomplete. The earlier offline-only decision was followed by separately approved OpenAI subscription smoke attempts. The latest two-session smoke completed, but it did not exercise model-invoked graph tools and does not establish graph usefulness.

The user authorized offline investigation of the graph arm's `partial` build and chose **Fix and validate** after a Windows path mismatch was reproduced. That offline follow-up changed only imported-target path comparisons in production extraction, added regressions, and refreshed these notes. The user subsequently approved exactly two post-fix live attempts against a fresh frozen proposal. Smoke-003 completed with a `complete` graph build, no failures and no model-invoked graph calls. Its exact two-attempt approval is consumed. No further live invocation, full evaluation or blinded scoring was authorized by that approval. Fixtures and rubrics are unchanged.

## Historical Windows binding fix and offline evidence

The production build of the unchanged `evaluation/fixtures/small-ts-shell` fixture reproduced `partial` in a disposable Windows workspace. All three source files were scanned and extracted. There were no skipped files or scan warnings. The only diagnostic was `unresolved_reference` for the imported `authorize` call in `src/server.ts`.

`resolveModulePath()` returns forward-slash paths, while detection supplies native Windows backslash `sourceFile` paths. Literal comparisons in `bindProjectLocalCalls()` therefore failed to find imported declarations. A same-source differential run restored `handleRequest -> authorize` when file paths used forward slashes.

The fix normalizes separators only when comparing imported target files, including namespace-member lookup. It preserves node identities, stored source paths, ambiguity checks, and cache schema 7. Cached records remain unbound and project binding runs again on each extraction.

Three new regressions cover nested named-alias, default and namespace imports using native paths, on both fresh and fully cached extraction. All three failed before the fix on this Windows host. The binding suite then passed 18/18.

Re-running the production build on the unchanged fixture now produces `complete`, seven nodes, eight edges, no diagnostics, and both `handleRequest -> authorize` and `authorize -> authenticateToken`. A fresh `force:true` build extracted three files. An `update:true` rebuild reused all three cached files and retained both calls. Disposable workspaces were removed. Historical smoke artifacts were not rewritten; their recorded build status remains `partial`.

## Historical validation before merge-readiness work

Environment: Windows x64, Node 26.8.1, npm 11.19.0. Authoritative command:

```text
node tests/validate-development.mjs
```

| Check | Latest result |
| --- | --- |
| Isolated fresh dependency install | Passed with lifecycle scripts disabled |
| Guarded upstream declaration correction | Passed version, lock-integrity and content checks; runtime JavaScript unchanged |
| Strict full-workspace typecheck | Passed in the isolated snapshot |
| Focused suite | **72/72 passed**, zero failures |
| Full suite | **108/108 passed**, zero failures |
| New Windows binding regressions | Three failures before the fix; all pass afterward, including cache reuse |
| Production smoke-fixture build | Fresh and cached incremental builds complete; expected two-call chain retained |
| Independent read-only review | No blockers; confirmed both comparisons, preserved ambiguity/identity/cache rules and accurate evidence boundaries |
| `git diff --check` | Passed |
| Lockfile | No tracked change after validator transferred its generated lockfile |
| Active LSP probe on changed TypeScript | Zero reported diagnostics, but both files were inconclusive; not confirmed clean |

The accepted typecheck comes from the isolated validator's authorized declaration-only correction for the pinned Pi 1.2.0 dependency. Root typechecking still has the known upstream JSON-import declaration defect. Validation did not run against checkout `node_modules`. Hosted Linux/Windows CI has not been run in this follow-up. The new native-path tests reproduce the separator defect on Windows; on POSIX they exercise forward-slash paths and would not detect its removal. An additional nested-path ambiguity test was suggested as non-blocking coverage, not a correctness finding.

Earlier ledger counts of 90 full / 54 focused and later startup-investigation counts describe older snapshots, not the subsequent merge-readiness snapshot. Offline SDK tests use synthetic credentials, denied network access and a blocked real prompt. They prove local startup checks, not provider execution or graph usefulness.

## Subscription smoke history

- `evaluation/artifacts/openai-subscription-smoke-001/` retains the original two failed attempts. Both adapter processes exited 2 without usable answers or telemetry. Empty failure-path tool arrays mean telemetry was unavailable. Discarded exceptions cannot be recovered.
- `evaluation/artifacts/openai-offline-startup-001/report.json` retains the historical offline characterization. The real SDK clamped unsupported requested `off` thinking to `low`, which the adapter correctly rejected. This established a current blocker consistent with the failure, not its definitive sole historical cause.
- The approved profile correction sets `openai/gpt-6.1-sol` to `low` and keeps `github-copilot/gpt-6-luna` at `off`. Numeric limits and subscription-only credential restrictions are unchanged. OpenAI adapter version is `mp2-pi-sdk-sol-openai-oauth-1.1.0`; schema and runtime reject obsolete OpenAI settings.
- `evaluation/artifacts/openai-subscription-smoke-002/` retains the separately approved two-session low-thinking smoke, run against source digest `b070789cc2c8bd9aeb6e7109426b327958980a57ee67f10bd51d9adf44a4e52a`. Both sessions verified subscription OAuth, returned answers and recorded no failures or retries. Graph optional used 14.56 seconds, 2446/206 SDK-normalized input/output tokens and two ordinary calls. Map only used 13.89 seconds, 1198/227 tokens and two ordinary calls. Neither session made a graph-tool call. Results remain unscored and `decisionEligible:false`.

- `evaluation/artifacts/openai-subscription-smoke-003/` retains the separately approved post-fix smoke against source digest `9ea5dac0da1dd4b3af1e90d515de372cef1a7b4f135da4ea66c15d0c7254ccd0`. The manifest, fixture and rubric hashes match smoke-002. Both sessions verified subscription OAuth, returned answers and recorded no failures. Graph optional used 29.14 seconds of adapter wall time, 2446/213 SDK-normalized input/output tokens and two ordinary calls. Its production graph build reported `complete`, taking 29.59 milliseconds. Map only used 13.55 seconds, 1219/252 tokens and three ordinary calls. Neither session invoked a graph tool. Result-schema validation passed, and all four earlier smoke/offline artifact directories were hash-checked unchanged. No automatic retries were made.

The binding fix now has an approved live production-build observation as well as offline validation. Query/explain remain untested by model invocation. These smoke results are unscored and decision-ineligible, not a comparative quality or latency result. Another live attempt requires a freshly checked proposal and explicit approval.

## Evaluation controls and remaining limits

- The adapter delegates build/query/explain to actual production tools in disposable fixture workspaces. Ordinary tools hide graph artifacts and root `.gitignore`; path escapes and symlinks/junctions are rejected. These application checks are not an OS sandbox.
- Approval checks pin source, manifest, fixture, rubric, environment, adapter invocation and SDK provenance. The smoke manifest permits exactly one task, one repetition and two treatment sessions. The 54-invocation full proposal remains unapproved.
- Fixed startup diagnostics retain only schema version, predefined stage/code and prompt-entry status. They contain no exception-derived text. Entering `session.prompt()` does not prove provider receipt. Some failures still yield no diagnostic.
- The completed OpenAI smoke checks subscription/session setup and ordinary-tool execution, not live query/explain behavior. Copilot account availability and live endpoint compliance remain unverified.
- Usage is SDK-normalized, not independently provider-attested. Missing metrics stay null. Tool-declaration/prompt splits remain unavailable. The 16,000 context limit is an estimator per request, not a cumulative billing cap; no dollar cap is established.
- The synthetic C# fixture is not representative of a large production repository. There is no blinded correctness score, paired uncertainty analysis, cost/savings conclusion, or keep/restrict/retire decision.
- Only `blind-score-sheet.json` may be shared with scorers. Raw results and the treatment key share an operator directory and must be withheld operationally. Scoring itself still needs separate approval.
- Manifest task IDs are digest-pinned but do not yet have a path-safe slug rule. The smoke ID is safe. Junction tests depend on host link support; this host supports them.

See [the continuation summary](CONTINUATION.md) and [evaluation details](IMPLEMENTATION_2_EVALUATION.md). Do not retune fixtures or rubrics after seeing real outcomes.
