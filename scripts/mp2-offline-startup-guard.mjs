/** Diagnostic-only preload. Requires Node permissions and never calls the real SDK prompt. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, directory, mode] = process.argv.slice(2);
if (!["approved-settings", "obsolete-off"].includes(mode)) throw new Error("Unknown offline probe mode.");
if (!process.permission || process.permission.has("net") || process.permission.has("child") || process.permission.has("worker")) throw new Error("Offline permission boundary missing.");
const sdk = await import(pathToFileURL(join(root, "node_modules/@earendil-works/pi-coding-agent/dist/index.js")).href);
if (typeof sdk.AgentSession?.prototype?.prompt !== "function") throw new Error("Pinned SDK prompt seam unavailable.");

const getActiveTools = sdk.AgentSession.prototype.getActiveToolNames;
let capturing = false;
sdk.AgentSession.prototype.getActiveToolNames = function () {
  const names = getActiveTools.call(this);
  if (capturing) return names;
  capturing = true;
  try {
    // systemPrompt can itself ask for active tools. The recursion guard leaves those calls untouched.
    const prompt = this.systemPrompt;
    writeFileSync(join(directory, "session.json"), JSON.stringify({
      providerMatches: this.model?.provider === "openai", modelMatches: this.model?.id === "gpt-6.1-sol",
      thinkingLevel: ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(this.thinkingLevel) ? this.thinkingLevel : "unknown",
      mapPresent: typeof prompt === "string" && prompt.includes(readFileSync(join(process.cwd(), "README.md"), "utf8")),
      activeToolCount: names.length,
    }));
  } catch { /* Constructor-time calls may precede session initialization. The final snapshot is required by the probe. */ }
  finally { capturing = false; }
  return names;
};
Object.defineProperty(sdk.AgentSession.prototype, "prompt", {
  configurable: true,
  value: async function () {
    writeFileSync(join(directory, "prompt-blocked.json"), JSON.stringify({ sdkPromptBlocked: true }));
    throw new Error("OFFLINE_PROBE_PROMPT_BLOCKED");
  },
});
writeFileSync(join(directory, "guard.json"), JSON.stringify({ networkAllowed: false, childProcessAllowed: false, workerAllowed: false, sdkPromptReplaced: true }));
