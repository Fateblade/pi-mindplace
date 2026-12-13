/** pi-mindplace — advisory knowledge-graph tools for pi. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MindplaceBuildTool } from "./src/tools/mindplace-build.ts";
import { MindplaceQueryTool } from "./src/tools/mindplace-query.ts";
import { MindplaceExplainTool } from "./src/tools/mindplace-explain.ts";
import { inspectGraph, recordPassivePrompt } from "./src/graph-file.ts";
import { GRAPH_FILE_NAME, GRAPH_OUTPUT_DIR } from "./src/paths.ts";

function graphGuidance(cwd: string): string {
	recordPassivePrompt();
	const graphExists = existsSync(join(cwd, GRAPH_OUTPUT_DIR, GRAPH_FILE_NAME));
	const state = graphExists ? "not_checked" : "not_built";
	const mapNote = process.env.PI_MINDPLACE_CONTEXT === "map"
		? " PI_MINDPLACE_CONTEXT=map does not read an unverified graph; build and explicitly verify/query it to use graph content."
		: "";
	return `\n\n## Mind Place (optional navigation aid)\nFreshness: ${state}. ${graphExists ? "Use mindplace_query to find related symbols or mindplace_explain to trace callers and callees. Both verify freshness before returning results." : "For cross-file navigation, mindplace_build can create a local graph."}${mapNote} Direct search and source inspection are always available.\n`;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool(MindplaceBuildTool);
	pi.registerTool(MindplaceQueryTool);
	pi.registerTool(MindplaceExplainTool);
	pi.on("before_agent_start", (event, ctx) => ({
		systemPrompt: event.systemPrompt + (process.env.PI_MINDPLACE_CONTEXT === "off" ? "" : graphGuidance(ctx.cwd)),
	}));
	pi.registerCommand("mindplace", {
		description: "Build, query, or verify the mind place knowledge graph",
		handler: async (args, ctx) => {
			if (args?.trim().toLowerCase() === "status") {
				const status = inspectGraph(ctx.cwd);
				const counts = status.sourceFiles === undefined ? "" : `; ${status.verifiedFiles ?? 0}/${status.sourceFiles} source files verified`;
				ctx.ui.notify(`Mind Place: ${status.status}${counts}${status.detail ? ` — ${status.detail}` : ""}`, status.status === "verified_current" ? "info" : "warning");
				return;
			}
			const graphExists = existsSync(join(ctx.cwd, GRAPH_OUTPUT_DIR, GRAPH_FILE_NAME));
			if (!args) {
				ctx.ui.notify(graphExists ? "Mind Place exists; freshness is not checked until explicit status/query/explain." : "No Mind Place yet. Building is optional; run mindplace_build if useful.", "info");
				return;
			}
			const command = args.trim().toLowerCase();
			if (command === "build" || command === "rebuild") {
				const options = command === "rebuild" ? { force: true } : { update: true };
				const result = await MindplaceBuildTool.execute("mindplace", options, new AbortController().signal, () => {}, ctx);
				const text = result.content.find(block => block.type === "text")?.text;
				const status = "status" in result.details ? result.details.status : "skipped";
				ctx.ui.notify(text ?? `Mind Place: ${status}`, status === "complete" ? "info" : "warning");
			} else pi.sendUserMessage(`Query the mind place for: ${args}`, { deliverAs: "steer" });
		},
	});
}
