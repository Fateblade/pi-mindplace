export const DIAGNOSTIC_SCHEMA_VERSION = 1;
/** Fixed labels only. Never derive diagnostic fields from exception text or provider data. */
export const DIAGNOSTIC_STAGE_CODES = Object.freeze({
  adapter_imports: "dependency_import_failed",
  request_validation: "invalid_request",
  credential_store: "credential_store_failed",
  runtime_creation: "runtime_creation_failed",
  oauth_verification: "oauth_verification_failed",
  model_lookup: "model_lookup_failed",
  resource_initialization: "resource_initialization_failed",
  tool_construction: "tool_construction_failed",
  session_creation: "session_creation_failed",
  active_tool_configuration: "active_tools_mismatch",
  model_system_prompt_configuration: "session_configuration_mismatch",
  prompt_entry: "prompt_failed",
  result_collection: "result_collection_failed",
});
export const DIAGNOSTIC_STAGES = Object.freeze(Object.keys(DIAGNOSTIC_STAGE_CODES));
export const DIAGNOSTIC_CODES = Object.freeze(Object.values(DIAGNOSTIC_STAGE_CODES));
const FIELDS = ["schemaVersion", "stage", "code", "promptEntered"];
/** @param {unknown} value */
export function validateAdapterDiagnostic(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const data = /** @type {Record<string, unknown>} */ (value);
  if (Object.keys(data).length !== FIELDS.length || !Object.keys(data).every(key => FIELDS.includes(key))) return undefined;
  if (data.schemaVersion !== DIAGNOSTIC_SCHEMA_VERSION || typeof data.stage !== "string" || !Object.hasOwn(DIAGNOSTIC_STAGE_CODES, data.stage)) return undefined;
  const stage = /** @type {keyof typeof DIAGNOSTIC_STAGE_CODES} */ (data.stage);
  if (data.code !== DIAGNOSTIC_STAGE_CODES[stage] || typeof data.promptEntered !== "boolean") return undefined;
  if (data.promptEntered !== (stage === "prompt_entry" || stage === "result_collection")) return undefined;
  return { schemaVersion: DIAGNOSTIC_SCHEMA_VERSION, stage, code: DIAGNOSTIC_STAGE_CODES[stage], promptEntered: data.promptEntered };
}
/** @param {string} stage @param {boolean} promptEntered */
export function makeAdapterDiagnostic(stage, promptEntered) {
  return validateAdapterDiagnostic({ schemaVersion: DIAGNOSTIC_SCHEMA_VERSION, stage, code: DIAGNOSTIC_STAGE_CODES[stage], promptEntered });
}
/** Only accept a complete, bounded stdout JSON diagnostic. Never scan stderr or arbitrary log lines.
 * @param {unknown} stdout
 */
export function parseAdapterDiagnosticOutput(stdout) {
  if (typeof stdout !== "string" || stdout.length > 4096) return undefined;
  try { return validateAdapterDiagnostic(JSON.parse(stdout)); }
  catch { return undefined; }
}
