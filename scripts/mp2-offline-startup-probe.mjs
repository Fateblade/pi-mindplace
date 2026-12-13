/** Offline characterization of pinned SDK startup. No real credentials or model requests. */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildChildEnv, evaluationSourceDigest } from "./mp2-eval.mjs";
import { profileFor, loadGraphApi, pinnedSdkProvenance, provisionGraph, resolvedSdkVersion } from "./mp2-pi-sdk-adapter.mjs";
import { parseAdapterDiagnosticOutput } from "./mp2-adapter-diagnostics.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactNames = ["results.json", "blind-score-sheet.json", "scoring-key.sealed.json", "run-provenance.json"];
function originalArtifactHashes() {
  const directory = join(root, "evaluation/artifacts/openai-subscription-smoke-001");
  return artifactNames.flatMap(name => {
    const path = join(directory, name);
    return existsSync(path) ? [[name, createHash("sha256").update(readFileSync(path)).digest("hex")]] : [];
  });
}
function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Offline probe JSON input is unavailable or invalid."); }
}
function readSnapshot(directory, name) {
  const path = join(directory, name);
  return existsSync(path) ? readJson(path) : null;
}
export async function runOfflineStartupProbe() {
  if (resolvedSdkVersion() !== pinnedSdkProvenance().version) throw new Error("Pinned SDK version mismatch.");
  const manifest = readJson(join(root, "evaluation/smoke-task-manifest.json"));
  const task = manifest.tasks[0];
  const settings = profileFor("openai", "gpt-6.1-sol").settings;
  const before = originalArtifactHashes();
  const scratch = mkdtempSync(join(tmpdir(), "pi-mindplace-offline-startup-"));
  const attempts = [];
  try {
    // Stop resource discovery at the scratch root. Without this sentinel the SDK walks
    // into ancestor directories denied by this probe's stricter filesystem permissions.
    mkdirSync(join(scratch, ".git"));
    for (const mode of ["approved-settings", "obsolete-off"]) {
      for (const treatment of ["map_only", "graph_optional"]) {
        const directory = join(scratch, mode, treatment);
        const workspace = join(directory, "workspace");
        const isolation = { home: join(directory, "agent-home"), session: join(directory, "session-data"), temp: join(directory, "agent-temp") };
        cpSync(join(root, task.fixture), workspace, { recursive: true });
        for (const path of Object.values(isolation)) mkdirSync(path, { recursive: true });
        const graphAvailable = treatment === "graph_optional";
        if (graphAvailable) await provisionGraph(await loadGraphApi(), workspace, { force: true });
        const subscriptionAuthPath = join(isolation.home, "synthetic-auth.json");
        writeFileSync(subscriptionAuthPath, JSON.stringify({ openai: {
          type: "oauth", access: "offline-invalid-access", refresh: "offline-invalid-refresh",
          expires: Date.now() + 86400000, clientId: "offline-probe-client",
        } }));
        const request = {
          protocol: "pi-mindplace-mp2-adapter-v1", taskId: task.id, repetition: 1, taskText: task.prompt,
          workspace, timeLimitSeconds: 600, provider: "openai", model: "gpt-6.1-sol", subscriptionAuthPath,
          settings: { ...settings, ...(mode === "obsolete-off" ? { thinkingLevel: "off" } : {}) }, context: { repositoryMap: readFileSync(join(workspace, "README.md"), "utf8") }, isolation,
          tools: { ordinary: ["list_files", "search_text", "read_file", "read_diff"], graph: graphAvailable ? ["mindplace_query", "mindplace_explain", "mindplace_build"] : [], graphUseRequired: false },
          graph: { available: graphAvailable },
        };
        const args = ["--permission", "--allow-addons", `--allow-fs-read=${root}`, `--allow-fs-read=${scratch}`, `--allow-fs-write=${scratch}`,
          "--import", pathToFileURL(join(root, "scripts/mp2-offline-startup-guard.mjs")).href,
          join(root, "scripts/mp2-pi-sdk-adapter.mjs"), root, directory, mode];
        const child = spawnSync(process.execPath, args, {
          cwd: workspace, input: JSON.stringify(request), encoding: "utf8", timeout: 30000,
          maxBuffer: 1024 * 1024, env: buildChildEnv(isolation, { provider: "openai" }),
        });
        const diagnostic = parseAdapterDiagnosticOutput(child.stdout) ?? null;
        const session = readSnapshot(directory, "session.json");
        const guard = readSnapshot(directory, "guard.json");
        const sdkPromptBlocked = readSnapshot(directory, "prompt-blocked.json")?.sdkPromptBlocked === true;
        const boundaryVerified = guard?.networkAllowed === false && guard?.childProcessAllowed === false && guard?.workerAllowed === false && guard?.sdkPromptReplaced === true;
        const configurationMatches = session?.providerMatches === true && session?.modelMatches === true && session?.mapPresent === true && session?.activeToolCount === (graphAvailable ? 7 : 4);
        const expectedFailure = mode === "obsolete-off"
          ? diagnostic?.code === "invalid_request" && diagnostic.promptEntered === false && session === null && !sdkPromptBlocked
          : diagnostic?.code === "prompt_failed" && diagnostic.promptEntered === true && session?.thinkingLevel === settings.thinkingLevel && configurationMatches && sdkPromptBlocked;
        // Never propagate raw child stdout, stderr, exception text, or credential contents.
        attempts.push({ mode, treatment, status: child.status, diagnostic, session, boundaryVerified, sdkPromptBlocked,
          expectedOutcomeObserved: !child.error && child.status === 2 && boundaryVerified && expectedFailure });
      }
    }
    const originalArtifactsUnchanged = JSON.stringify(before) === JSON.stringify(originalArtifactHashes());
    return { schemaVersion: 1, offlineOnly: true, empirical: false, decisionEligible: false, syntheticCredentialsOnly: true, sdkVersion: resolvedSdkVersion(),
      sourceTreeSha256: evaluationSourceDigest(), requestedThinkingLevel: settings.thinkingLevel,
      originalArtifactsUnchanged, characterizationPassed: originalArtifactsUnchanged && attempts.every(a => a.expectedOutcomeObserved), attempts };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runOfflineStartupProbe().then(report => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.characterizationPassed) process.exitCode = 1;
  }).catch(() => { process.stderr.write("Offline startup probe failed; private details withheld.\n"); process.exitCode = 2; });
}
