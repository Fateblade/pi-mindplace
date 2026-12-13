/// <reference types="node" />
/// <reference path="./tree-sitter-typescript.d.ts" />

/** Conservative tree-sitter extraction with a versioned, content-addressed cache. */
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { resolve, join, posix } from "node:path";
import { createHash } from "node:crypto";
import Parser from "tree-sitter";
import JavaScript from "tree-sitter-javascript";
import TsLang from "tree-sitter-typescript/bindings/node/typescript.js";
import TsxLang from "tree-sitter-typescript/bindings/node/tsx.js";
import Python from "tree-sitter-python";
import Go from "tree-sitter-go";
import Bash from "tree-sitter-bash";
import CSharp from "tree-sitter-c-sharp";
import Json from "tree-sitter-json";
import Java from "tree-sitter-java";
import Rust from "tree-sitter-rust";
import Cpp from "tree-sitter-cpp";
import Ruby from "tree-sitter-ruby";
import Kotlin from "@sengac/tree-sitter-kotlin";
import Scala from "tree-sitter-scala";
import type { BindingReference, ExtractionDiagnostic, ExtractionResult, GraphEdge, GraphNode } from "./types.ts";
import { CODE_EXTENSIONS } from "./types.ts";

const parser = new Parser();
type Grammar = NonNullable<Parameters<Parser["setLanguage"]>[0]>;
const GRAMMARS: Record<string, { grammar: Grammar; exts: Set<string> }> = {
 javascript: { grammar: JavaScript as Grammar, exts: new Set([".js", ".mjs", ".cjs"]) },
 typescript: { grammar: TsLang as Grammar, exts: new Set([".ts", ".mts", ".cts"]) },
 tsx: { grammar: TsxLang as Grammar, exts: new Set([".tsx", ".jsx"]) },
 python: { grammar: Python as Grammar, exts: new Set([".py", ".pyi"]) },
 go: { grammar: Go as Grammar, exts: new Set([".go"]) },
 bash: { grammar: Bash as Grammar, exts: new Set([".sh", ".bash", ".zsh"]) },
 csharp: { grammar: CSharp as Grammar, exts: new Set([".cs"]) },
 json: { grammar: Json as Grammar, exts: new Set([".json"]) },
 java: { grammar: Java as Grammar, exts: new Set([".java"]) },
 rust: { grammar: Rust as Grammar, exts: new Set([".rs"]) },
 cpp: { grammar: Cpp as Grammar, exts: new Set([".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"]) },
 ruby: { grammar: Ruby as Grammar, exts: new Set([".rb"]) },
 kotlin: { grammar: Kotlin as Grammar, exts: new Set([".kt", ".kts"]) },
 scala: { grammar: Scala as Grammar, exts: new Set([".scala", ".sc"]) },
};
// Invalidate cached import endpoints, shadowed call targets and lossy file identities.
export const EXTRACTION_CACHE_VERSION = "extract-schema-8/tree-sitter-0.21-grammars-lock-1";
export const MAX_SOURCE_FILE_SIZE = 1_000_000;
export const MAX_JSON_KEYS = 20;
interface CacheEntry { hash: string; version: string; nodes: GraphNode[]; edges: GraphEdge[]; diagnostics?: ExtractionDiagnostic[]; bindingReferences?: BindingReference[] }
function fileHash(data: Buffer): string { return createHash("sha256").update(data).digest("hex").slice(0, 16); }
function loadCache(dir: string): Map<string, CacheEntry> {
 const map = new Map<string, CacheEntry>(); const path = join(dir, "cache.json");
 if (!existsSync(path)) return map;
 try { const obj = JSON.parse(readFileSync(path, "utf8")); for (const [key, value] of Object.entries(obj)) map.set(key, value as CacheEntry); } catch { /* corrupt cache is a miss */ }
 return map;
}
function saveCache(dir: string, map: Map<string, CacheEntry>): void {
 mkdirSync(dir, { recursive: true }); const obj: Record<string, CacheEntry> = {};
 for (const [key, entry] of map) obj[key] = entry;
 writeFileSync(join(dir, "cache.json"), JSON.stringify(obj, null, 2), "utf8");
}
function nodeId(file: string, name: string): string {
 // Keep extensions and path boundaries: src/a.ts, src_a.ts and src/a.js are distinct.
 return `${file.replace(/\\/g, "/")}#${name}`;
}
function pickGrammar(file: string): Grammar | null { const ext = file.slice(file.lastIndexOf(".")); for (const item of Object.values(GRAMMARS)) if (item.exts.has(ext)) return item.grammar; return null; }
function loc(node: Parser.SyntaxNode): string { return `L${node.startPosition.row + 1}`; }
function locKey(node: Parser.SyntaxNode): string { return `${loc(node)}C${node.startPosition.column + 1}`; }
function makeFileNode(file: string): GraphNode { return { id: fileIdFor(file), label: file, type: "file", sourceFile: file }; }
function fileIdFor(file: string): string { return nodeId(file, "<file>"); }
function addSimpleNode(file: string, nodes: GraphNode[], edges: GraphEdge[], name: string, type: string, syntax: Parser.SyntaxNode, parentId = fileIdFor(file), identity = name): string {
 const id = nodeId(file, identity);
 if (!nodes.some(node => node.id === id)) nodes.push({ id, label: name, type, sourceFile: file, sourceLocation: loc(syntax) });
 if (!edges.some(edge => edge.source === parentId && edge.target === id && edge.relation === "contains")) edges.push({ source: parentId, target: id, relation: "contains", confidence: "EXTRACTED" });
 return id;
}
function parameterNames(owner: Parser.SyntaxNode): Set<string> {
 const names = new Set<string>();
 for (let current: Parser.SyntaxNode | null = owner; current; current = current.parent) {
  const single = current.childForFieldName("parameter");
  if (single?.type === "identifier") names.add(single.text);
  for (const parameter of current.childForFieldName("parameters")?.namedChildren ?? []) {
   const pattern = parameter.childForFieldName("pattern") ?? parameter.childForFieldName("name") ?? parameter;
   if (pattern.type === "identifier") names.add(pattern.text);
  }
 }
 return names;
}

function callExpressions(root: Parser.SyntaxNode, ownerId: string, file: string, edges: GraphEdge[], diagnostics?: ExtractionDiagnostic[]): void {
 const parameters = diagnostics ? parameterNames(root) : undefined;
 function visit(node: Parser.SyntaxNode, top: boolean): void {
  if (!top && ["function_declaration", "generator_function_declaration", "function_expression", "generator_function", "arrow_function", "method_definition", "class", "local_function_statement"].includes(node.type)) return;
  if (["call_expression", "invocation_expression", "method_invocation"].includes(node.type)) {
   const callee = node.childForFieldName?.("function") ?? node.childForFieldName?.("name") ?? node.firstNamedChild;
   if (callee && parameters?.has(callee.text.split(".")[0])) {
    diagnostics?.push({ file, reason: "unresolved_reference", referenceStatus: "dynamic", message: `Call target ${callee.text} depends on a parameter at ${loc(node)}.` });
   } else if (callee) edges.push({ source: ownerId, target: nodeId(file, callee.text), relation: "calls", confidence: "INFERRED", confidenceScore: 0.85 });
  }
  for (const child of node.namedChildren) visit(child, false);
 }
 visit(root, true);
}

function extractTsJs(file: string, tree: Parser.Tree): ExtractionResult {
 const diagnostics: ExtractionDiagnostic[] = [];
 const bindingReferences: BindingReference[] = [];
 const nodes: GraphNode[] = [makeFileNode(file)]; const edges: GraphEdge[] = []; const fileId = fileIdFor(file);
 function walk(node: Parser.SyntaxNode, ownerId = fileId, ownerLabel = ""): void {
  const type = node.type;
  const unsupported = type === "generator_function" ? "generator function expression" : type === "class" ? "class expression" : type === "method_definition" && node.parent?.type === "object" ? "object literal method" : "";
  if (unsupported) {
   diagnostics.push({ file, reason: "unsupported_callable", message: `Unsupported callable form (${unsupported}) at ${loc(node)}: calls inside it are not attributed to a callable owner.` });
   return;
  }
  if (["function_declaration", "generator_function_declaration"].includes(type)) {
   const shortName = node.childForFieldName?.("name")?.text ?? "anonymous"; const label = ownerLabel ? `${ownerLabel}.${shortName}` : shortName;
   const id = addSimpleNode(file, nodes, edges, label, "function", node, ownerId, ownerLabel ? `${label}@${locKey(node)}` : label);
   callExpressions(node, id, file, edges, diagnostics); for (const child of node.namedChildren) walk(child, id, label); return;
  }
  if (["arrow_function", "function_expression"].includes(type)) {
   const declarator = node.parent?.type === "variable_declarator" ? node.parent : undefined;
   const shortName = declarator?.childForFieldName?.("name")?.text ?? node.childForFieldName?.("name")?.text ?? `anonymous@${loc(node)}`;
   const label = ownerLabel ? `${ownerLabel}.${shortName}` : shortName;
   const id = addSimpleNode(file, nodes, edges, label, "function", declarator ?? node, ownerId, `${label}@${locKey(node)}`);
   callExpressions(node, id, file, edges, diagnostics); for (const child of node.namedChildren) walk(child, id, label); return;
  }
  if (type === "class_declaration" || type === "abstract_class_declaration") {
   const name = node.childForFieldName?.("name")?.text ?? "AnonymousClass"; const label = ownerLabel ? `${ownerLabel}.${name}` : name; const id = addSimpleNode(file, nodes, edges, label, "class", node, ownerId, `${label}@${locKey(node)}`);
   for (const heritage of node.children.filter(child => child.type === "class_heritage")) for (const ident of heritage.descendantsOfType("identifier")) edges.push({ source: id, target: nodeId(file, ident.text), relation: "inherits", confidence: "EXTRACTED" });
   const body = node.namedChildren.find(child => child.type === "class_body");
   for (const member of body?.namedChildren ?? []) if (["method_definition", "public_field_definition"].includes(member.type)) {
    const memberName = member.childForFieldName?.("name")?.text ?? "unknown"; const memberLabel = `${label}.${memberName}`; const mid = addSimpleNode(file, nodes, edges, memberLabel, "method", member, id, `${memberLabel}@${locKey(member)}`);
    callExpressions(member, mid, file, edges, diagnostics); for (const child of member.namedChildren) walk(child, mid, memberLabel);
   }
   return;
  }
  if (type === "variable_declaration" || type === "lexical_declaration") {
   for (const decl of node.namedChildren) if (decl.type === "variable_declarator") {
    const name = decl.childForFieldName?.("name")?.text; const value = decl.childForFieldName?.("value");
    if (value && ["class", "object"].includes(value.type)) walk(value, ownerId, ownerLabel);
    if (value && ["arrow_function", "function_expression"].includes(value.type)) walk(value, ownerId, ownerLabel);
    else if (name && ["program", "export_statement"].includes(node.parent?.type ?? "")) addSimpleNode(file, nodes, edges, name, "variable", decl, ownerId, `${ownerLabel ? `${ownerLabel}.` : ""}${name}@${loc(decl)}`);
   }
   return;
  }
  if (type === "interface_declaration" || type === "type_alias_declaration" || type === "enum_declaration") {
   const name = node.childForFieldName?.("name")?.text; if (name) addSimpleNode(file, nodes, edges, name, type === "interface_declaration" ? "interface" : type === "enum_declaration" ? "enum" : "type", node, ownerId); return;
  }
  if (type === "export_statement" && node.children.some(child => child.type === "default")) {
   const value = node.childForFieldName("value");
   const target = value?.type === "identifier" ? value.text : node.childForFieldName("declaration")?.childForFieldName("name")?.text;
   if (target) bindingReferences.push({ kind: "default_export", file, source: fileId, scope: "", target });
  }
  if (type === "import_statement") {
   const target = node.childForFieldName("source")?.text.slice(1, -1);
   if (!target?.startsWith(".")) return;
   const ref: BindingReference = { kind: "import", file, source: fileId, scope: "", target };
   bindingReferences.push(ref);
   const clause = node.namedChildren.find(child => child.type === "import_clause");
   for (const item of clause?.namedChildren ?? []) {
    if (item.type === "identifier") bindingReferences.push({ ...ref, importedName: "default", alias: item.text });
    if (item.type === "namespace_import") bindingReferences.push({ ...ref, importedName: "*", alias: item.lastNamedChild?.text });
    if (item.type === "named_imports") for (const spec of item.namedChildren) {
     const importedName = spec.childForFieldName("name")?.text;
     if (importedName) bindingReferences.push({ ...ref, importedName, alias: spec.childForFieldName("alias")?.text ?? importedName });
    }
   }
   return;
  }
  for (const child of node.namedChildren) walk(child, ownerId, ownerLabel);
 }
 walk(tree.rootNode); return { nodes, edges, diagnostics, bindingReferences };
}

function extractCSharp(file: string, tree: Parser.Tree): ExtractionResult {
 const nodes: GraphNode[] = [makeFileNode(file)]; const edges: GraphEdge[] = []; const diagnostics: ExtractionDiagnostic[] = [];
 const fileId = fileIdFor(file); const bindingReferences: BindingReference[] = [];
 const addEdge = (source: string, target: string, relation: GraphEdge["relation"], confidence: GraphEdge["confidence"]) => { if (!edges.some(e => e.source === source && e.target === target && e.relation === relation)) edges.push({ source, target, relation, confidence }); };
 const projectId = (kind: string, name: string) => `csharp:${kind}:${name}`;
 function addSharedNode(name: string, type: string, syntax: Parser.SyntaxNode, parent: string, kind: string): string {
  const id = projectId(kind, name);
  if (!nodes.some(n => n.id === id)) nodes.push({ id, label: name, type, sourceFile: file, sourceLocation: loc(syntax) });
  addEdge(parent, id, "contains", "EXTRACTED"); return id;
 }
 function addCalls(node: Parser.SyntaxNode, source: string, scope: string, ownerLabel: string): void {
  function visit(current: Parser.SyntaxNode, activeSource: string, activeLabel: string, top: boolean): void {
   if (!top && ["method_declaration", "constructor_declaration"].includes(current.type)) return;
   if (!top && ["local_function_statement", "anonymous_method_expression", "lambda_expression"].includes(current.type)) {
    const nestedName = current.type === "local_function_statement" ? current.childForFieldName?.("name")?.text ?? "local" : current.type === "lambda_expression" ? "lambda" : "anonymous";
    const label = `${activeLabel}.${nestedName}@${loc(current)}`;
    const nestedId = addSimpleNode(file, nodes, edges, label, "function", current, activeSource, `${label}@${locKey(current)}`);
    for (const child of current.namedChildren) visit(child, nestedId, label, false);
    return;
   }
   if (current.type === "invocation_expression") { const target = current.childForFieldName?.("function")?.text; if (target) bindingReferences.push({ file, source: activeSource, kind: "call", target, scope }); }
   for (const child of current.namedChildren) visit(child, activeSource, activeLabel, false);
  }
  visit(node, source, ownerLabel, true);
 }
 function walk(node: Parser.SyntaxNode, parent: string, scope: string): void {
  const unsupportedCallableTypes: Record<string, string> = { destructor_declaration: "destructor", operator_declaration: "operator", conversion_operator_declaration: "conversion operator", indexer_declaration: "indexer", accessor_declaration: "accessor" };
  const unsupportedCallable = unsupportedCallableTypes[node.type];
  if (unsupportedCallable) {
   if (node.descendantsOfType("invocation_expression").length) diagnostics.push({ file, reason: "unsupported_callable", message: `Unsupported C# callable form (${unsupportedCallable}) at ${loc(node)}: calls inside it are not attributed to a callable owner.` });
   return;
  }
  if (node.type === "compilation_unit") { let activeParent = parent, activeScope = scope; for (const child of node.namedChildren) { if (child.type === "file_scoped_namespace_declaration") { const name = child.childForFieldName?.("name")?.text ?? ""; activeParent = name ? addSharedNode(name, "namespace", child, parent, "namespace") : parent; activeScope = name; for (const nested of child.namedChildren) if (nested.type !== "identifier") walk(nested, activeParent, activeScope); } else walk(child, activeParent, activeScope); } return; }
  const name = node.childForFieldName?.("name")?.text ?? node.descendantsOfType("identifier")[0]?.text ?? "anonymous";
  if (node.type === "namespace_declaration") { const ns = node.childForFieldName?.("name")?.text ?? name; const id = addSharedNode(ns, "namespace", node, parent, "namespace"); for (const child of node.namedChildren) walk(child, id, ns); return; }
  if (node.type === "attribute") { addSimpleNode(file, nodes, edges, `${scope}.${node.childForFieldName?.("name")?.text ?? name}@${loc(node)}`, "attribute", node, parent); return; }
  if (node.type === "global_statement") { const label = `top-level@${loc(node)}`; const id = addSimpleNode(file, nodes, edges, label, "top-level-statement", node, parent, `${label}@${locKey(node)}`); addCalls(node, id, scope, label); return; }
  const kinds: Record<string, string> = { class_declaration: "class", struct_declaration: "struct", interface_declaration: "interface", enum_declaration: "enum", record_declaration: "record", delegate_declaration: "delegate" };
  if (kinds[node.type]) { const qname = scope ? `${scope}.${name}` : name; const id = addSharedNode(qname, kinds[node.type], node, parent, "type"); const bases = node.namedChildren.find(child => child.type === "base_list"); for (const base of bases?.namedChildren ?? []) bindingReferences.push({ file, source: id, kind: "base", target: base.text.replace(/<.*$/, "").trim(), scope }); for (const child of node.namedChildren) walk(child, id, qname); return; }
  const members: Record<string, string> = { method_declaration: "method", constructor_declaration: "constructor", property_declaration: "property", event_declaration: "event", event_field_declaration: "event", field_declaration: "field" };
  if (members[node.type]) { const member = node.type === "event_field_declaration" ? node.descendantsOfType("variable_declarator")[0]?.childForFieldName?.("name")?.text ?? name : name; const label = scope ? `${scope}.${member}` : member; const uniqueLabel = `${label}@${locKey(node)}`; const id = addSimpleNode(file, nodes, edges, label, members[node.type], node, parent, uniqueLabel); if (["method_declaration", "constructor_declaration"].includes(node.type)) addCalls(node, id, scope, label); else if (["property_declaration", "event_declaration"].includes(node.type) && node.descendantsOfType("invocation_expression").length) diagnostics.push({ file, reason: "unsupported_callable", message: `Unsupported C# callable form (${node.type === "property_declaration" ? "property/indexer accessor" : "event accessor"}) at ${loc(node)}: calls inside it are not attributed to a callable owner.` }); else if (["field_declaration", "event_field_declaration"].includes(node.type)) for (const callback of [...node.descendantsOfType("lambda_expression"), ...node.descendantsOfType("anonymous_method_expression")]) diagnostics.push({ file, reason: "unsupported_callable", message: `Unsupported C# callable form (field initializer callback) at ${loc(callback)}: calls inside it are not attributed to a callable owner.` }); return; }
  for (const child of node.namedChildren) walk(child, parent, scope);
 }
 walk(tree.rootNode, fileId, "");
 for (const directive of tree.rootNode.descendantsOfType("using_directive")) {
  const match = /^\s*using\s+(static\s+)?(?:(\w+)\s*=\s*)?([\w.]+)/.exec(directive.text);
  const imported = match?.[3] ?? directive.childForFieldName?.("name")?.text ?? "";
  if (imported) bindingReferences.push({ file, source: fileId, kind: "import", target: imported, scope: "", ...(match?.[2] ? { alias: match[2] } : {}), ...(match?.[1] ? { staticImport: true } : {}) });
 }
 return { nodes, edges, diagnostics, bindingReferences };
}

function extractJson(file: string, source: string): ExtractionResult {
 const nodes: GraphNode[] = [makeFileNode(file)]; const edges: GraphEdge[] = []; const diagnostics: ExtractionDiagnostic[] = [];
 try { const value = JSON.parse(source); if (value && typeof value === "object" && !Array.isArray(value)) { const keys = Object.keys(value); for (const key of keys.slice(0, MAX_JSON_KEYS)) { const id = nodeId(file, key); nodes.push({ id, label: key, type: "field", sourceFile: file }); edges.push({ source: fileIdFor(file), target: id, relation: "contains", confidence: "EXTRACTED" }); } if (keys.length > MAX_JSON_KEYS) diagnostics.push({ file, reason: "truncated_json", message: `Only the first ${MAX_JSON_KEYS} top-level JSON keys are indexed.` }); } }
 catch (error) { diagnostics.push({ file, reason: "parser_failed", message: `Invalid JSON: ${String(error)}` }); }
 return { nodes, edges, diagnostics };
}

function extractGeneric(file: string, tree: Parser.Tree): ExtractionResult {
 const nodes: GraphNode[] = [makeFileNode(file)]; const edges: GraphEdge[] = [];
 function visit(node: Parser.SyntaxNode, owner = fileIdFor(file), scope = ""): void {
  const name = node.childForFieldName?.("name")?.text ?? node.childForFieldName?.("declarator")?.text;
  const classes = ["class_declaration", "class_definition", "struct_item", "interface_declaration", "trait_item", "object_definition", "enum_item", "enum_declaration", "type_declaration"];
  const funcs = ["function_declaration", "function_definition", "method_declaration", "method_definition", "function_item", "function_definition", "constructor_declaration"];
  let nextOwner = owner, nextScope = scope;
  if (name && classes.includes(node.type)) { const label = scope ? `${scope}.${name}` : name; nextOwner = addSimpleNode(file, nodes, edges, label, node.type.includes("interface") ? "interface" : "class", node); nextScope = label; }
  else if (name && funcs.includes(node.type)) { const label = scope ? `${scope}.${name}` : name; nextOwner = addSimpleNode(file, nodes, edges, label, "function", node); callExpressions(node, nextOwner, file, edges); }
  if (["import_declaration", "use_declaration", "import_statement"].includes(node.type)) edges.push({ source: fileIdFor(file), target: nodeId(file, node.text.slice(0, 80)), relation: "imports", confidence: "EXTRACTED" });
  for (const child of node.namedChildren) visit(child, nextOwner, nextScope);
 }
 visit(tree.rootNode);
 return { nodes, edges };
}

function extractFile(file: string, source: string, tree?: Parser.Tree): ExtractionResult {
 const grammar = pickGrammar(file); if (!grammar) return { nodes: [], edges: [], diagnostics: [{ file, reason: "unsupported", message: "No tree-sitter grammar is registered." }] };
 try { tree ??= (parser.setLanguage(grammar), parser.parse(source)); } catch (error) { return { nodes: [], edges: [], diagnostics: [{ file, reason: "parser_failed", message: String(error) }] }; }
 const lang = CODE_EXTENSIONS[file.slice(file.lastIndexOf("."))] ?? "unknown";
 if (["javascript", "typescript", "tsx"].includes(lang)) return extractTsJs(file, tree);
 if (lang === "csharp") return extractCSharp(file, tree);
 if (lang === "json") return extractJson(file, source);
 return extractGeneric(file, tree);
}

/** Resolve a relative import path to an existing supported source file. */
export function resolveModulePath(fromFile: string, modPath: string, root: string): string | null {
 if (!modPath.startsWith(".")) return null;
 const dir = posix.dirname(fromFile.replace(/\\/g, "/"));
 const base = posix.join(dir, modPath.replace(/\\/g, "/"));
 if (base === ".." || base.startsWith("../") || posix.isAbsolute(base)) return null;
 if (/\.(ts|tsx|js|jsx|mts|mjs|py|go|cs)$/.test(base) && existsSync(join(root, base))) return base;
 for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".py", ".go", ".cs"]) if (existsSync(join(root, base + ext))) return base + ext;
 for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"]) if (existsSync(join(root, `${base}/index${ext}`))) return `${base}/index${ext}`;
 return null;
}

// Resolve local functions by containment, not a suffix search across unrelated scopes.
function callableLookup(nodes: Map<string, GraphNode>, edges: GraphEdge[]) {
 const parents = new Map<string, string>();
 const functions = new Map<string, Map<string, GraphNode[]>>();
 for (const edge of edges) {
  if (edge.relation !== "contains") continue;
  const child = nodes.get(edge.target);
  if (!child || !["function", "method", "constructor"].includes(child.type)) continue;
  parents.set(child.id, edge.source);
  if (child.type !== "function") continue;
  const name = child.label.slice(child.label.lastIndexOf(".") + 1).replace(/@L\d+$/, "");
  const scope = functions.get(edge.source) ?? new Map<string, GraphNode[]>();
  scope.set(name, [...(scope.get(name) ?? []), child]);
  functions.set(edge.source, scope);
 }
 return (source: string, name: string): GraphNode[] => {
  const visited = new Set<string>();
  for (let id: string | undefined = source; id && !visited.has(id); id = parents.get(id)) {
   visited.add(id);
   const matches = functions.get(id)?.get(name);
   if (matches) return matches;
  }
  return [];
 };
}

function bindProjectLocalCalls(root: string, nodes: GraphNode[], edges: GraphEdge[], references: BindingReference[]): ExtractionDiagnostic[] {
 const byId = new Map(nodes.map(node => [node.id, node])); const bindings = new Map<string, Map<string, string>>(); const diagnostics: ExtractionDiagnostic[] = [];
 const localFunctions = callableLookup(byId, edges);
 const symbolsByFile = new Map<string, GraphNode[]>();
 for (const node of nodes) {
  if (node.type === "file") continue;
  const path = node.sourceFile.replace(/\\/g, "/");
  const symbols = symbolsByFile.get(path) ?? [];
  symbols.push(node);
  symbolsByFile.set(path, symbols);
 }
 const defaultExports = new Map(references.filter(ref => ref.kind === "default_export").map(ref => [ref.source, ref.target]));
 const csharpReferences = references.filter(ref => ref.file.endsWith(".cs"));
 const modules = new Map<string, string | null>();
 for (const ref of references) {
  if (ref.kind !== "import" || ref.file.endsWith(".cs")) continue;
  const key = `${ref.file}\0${ref.target}`;
  if (!modules.has(key)) modules.set(key, resolveModulePath(ref.file, ref.target, root));
  const path = modules.get(key);
  if (!path || !byId.has(fileIdFor(path))) continue;
  if (!ref.importedName) {
   edges.push({ source: ref.source, target: fileIdFor(path), relation: "imports", confidence: "EXTRACTED" });
   continue;
  }
  if (!ref.alias) continue;
  const fileBindings = bindings.get(ref.file) ?? new Map<string, string>();
  bindings.set(ref.file, fileBindings);
  if (ref.importedName === "*") {
   fileBindings.set(`${ref.alias}.*`, path);
   continue;
  }
  const name = ref.importedName === "default" ? defaultExports.get(fileIdFor(path)) : ref.importedName;
  if (!name) continue;
  const matches = symbolsByFile.get(path)?.filter(node => node.label === name || node.label.endsWith(`.${name}`));
  if (matches?.length === 1 && matches[0].label === name) {
   fileBindings.set(ref.alias, matches[0].id);
   edges.push({ source: ref.source, target: matches[0].id, relation: "imports", confidence: "INFERRED" });
  }
 }
 for (const edge of edges) {
  if (edge.relation !== "calls") continue;
  const sourceNode = byId.get(edge.source);
  if (!sourceNode) continue;
  const sourceFile = sourceNode.sourceFile;
  const tail = edge.target.slice(nodeId(sourceFile, "").length);
  const locals = localFunctions(sourceNode.id, tail);
  let targetId = locals.length === 1 ? locals[0].id : undefined;
  if (!locals.length) {
   const imports = bindings.get(sourceFile);
   targetId = imports?.get(tail);
   const [receiver, member, extra] = tail.split(".");
   const module = imports?.get(`${receiver}.*`);
   if (module && member && !extra) {
    const matches = symbolsByFile.get(module)?.filter(node => node.label === member || node.label.endsWith(`.${member}`));
    if (matches?.length === 1 && matches[0].label === member) targetId = matches[0].id;
   } else if (sourceNode.type === "method" && receiver === "this" && member && !extra) {
    const className = sourceNode.label.slice(0, sourceNode.label.lastIndexOf("."));
    const matches = symbolsByFile.get(sourceFile.replace(/\\/g, "/"))?.filter(node => node.type === "method" && node.label === `${className}.${member}`);
    if (matches?.length === 1) targetId = matches[0].id;
   } else if (!targetId && byId.has(edge.target)) targetId = edge.target;
  }
  if (targetId) edge.target = targetId;
  else {
   diagnostics.push({ file: sourceFile, reason: "unresolved_reference", message: `Call target ${tail} was not resolved unambiguously.` });
   // Do not leave a coincidentally valid global endpoint on ambiguous local calls.
   if (locals.length > 1) edge.target = "";
  }
 }
 diagnostics.push(...bindCSharpProjectReferences(nodes, edges, csharpReferences, localFunctions));
 return diagnostics;
}

function bindCSharpProjectReferences(nodes: GraphNode[], edges: GraphEdge[], references: BindingReference[], localFunctions: ReturnType<typeof callableLookup>): ExtractionDiagnostic[] {
 const diagnostics: ExtractionDiagnostic[] = []; const namespaces = nodes.filter(node => node.type === "namespace");
 const types = nodes.filter(node => node.sourceFile.endsWith(".cs") && ["class", "struct", "interface", "record"].includes(node.type)); const methods = nodes.filter(node => node.type === "method" && node.sourceFile.endsWith(".cs"));

 const aliasesByFile = new Map<string, Map<string, BindingReference>>(); const staticImportsByFile = new Map<string, string[]>();
 const add = (source: string, target: string, relation: GraphEdge["relation"], confidence: GraphEdge["confidence"]) => { if (nodes.some(node => node.id === source) && nodes.some(node => node.id === target) && !edges.some(edge => edge.source === source && edge.target === target && edge.relation === relation)) edges.push({ source, target, relation, confidence }); };
 const unresolved = (ref: BindingReference, message: string, referenceStatus: "ambiguous" | "external" | "dynamic" | "unknown") => diagnostics.push({ file: ref.file, reason: "unresolved_reference", message, referenceStatus });
 for (const ref of references.filter(item => item.kind === "import")) {
  const importTargets = ref.staticImport ? types : ref.alias ? [...namespaces, ...types] : namespaces;
  const candidates = importTargets.filter(node => node.label === ref.target || node.label.endsWith(`.${ref.target}`));
  if (candidates.length === 1) { add(ref.source, candidates[0].id, "imports", "EXTRACTED"); if (ref.alias) { const map = aliasesByFile.get(ref.file) ?? new Map(); map.set(ref.alias, { ...ref, target: candidates[0].label }); aliasesByFile.set(ref.file, map); } if (ref.staticImport) staticImportsByFile.set(ref.file, [...(staticImportsByFile.get(ref.file) ?? []), candidates[0].label]); }
  else unresolved(ref, `using ${ref.alias ? `${ref.alias} = ` : ""}${ref.target}: ${candidates.length ? "ambiguous project namespace/type" : "external or unknown namespace/type"}`, candidates.length ? "ambiguous" : "external");
 }
 for (const ref of references.filter(item => item.kind === "base")) {
  const raw = ref.target.replace(/[?]+$/, ""); const scoped = ref.scope ? `${ref.scope}.${raw}` : raw;
  let candidates = types.filter(node => node.label === raw || node.label === scoped || node.label.endsWith(`.${raw}`));
  const scopedCandidates = types.filter(node => node.label === scoped); if (scopedCandidates.length) candidates = scopedCandidates;
  if (candidates.length === 1) add(ref.source, candidates[0].id, "inherits", "EXTRACTED");
  else unresolved(ref, `base ${raw}: ${candidates.length ? "ambiguous project type" : "external or unknown type"}`, candidates.length ? "ambiguous" : "external");
 }
 for (const ref of references.filter(item => item.kind === "call")) {
  let target = ref.target.replace(/[?!]+$/, "").replace(/::/g, "."); const aliases = aliasesByFile.get(ref.file);
  for (const [alias, imported] of aliases ?? []) if (target === alias || target.startsWith(`${alias}.`)) target = `${imported.target}${target.slice(alias.length)}`;
  const currentType = ref.scope;
  let candidates: GraphNode[]; let ambiguousTypeQualifier = false;
  if (target.startsWith("this.")) candidates = methods.filter(node => node.label === `${currentType}.${target.slice(5)}`);
  else if (target.includes(".")) {
   const parts = target.split("."); const typeAndMember = parts.slice(-2).join("."); const qualifier = parts.slice(0, -1).join(".");
   const namespace = ref.scope.split(".").slice(0, -1).join(".");
   const qualified = namespace && !target.startsWith(`${namespace}.`) ? `${namespace}.${target}` : target;
   const exact = methods.filter(node => node.label === target); const scoped = methods.filter(node => node.label === qualified);
   const qualifierTypes = types.filter(node => node.label === qualifier || (parts.length === 2 && node.label.endsWith(`.${qualifier}`)));
   ambiguousTypeQualifier = !exact.length && !scoped.length && qualifierTypes.length > 1;
   candidates = exact.length ? exact : scoped.length ? scoped : qualifierTypes.length === 1 ? methods.filter(node => node.label.endsWith(`.${typeAndMember}`)) : [];
  } else {
   candidates = localFunctions(ref.source, target);
   if (!candidates.length) {
    candidates = methods.filter(node => node.label === `${currentType}.${target}`);
    for (const importedType of staticImportsByFile.get(ref.file) ?? []) candidates.push(...methods.filter(node => node.label === `${importedType}.${target}`));
   }
  }
  const unique = [...new Map(candidates.map(node => [node.id, node])).values()];
  if (unique.length === 1 && !ambiguousTypeQualifier) add(ref.source, unique[0].id, "calls", "INFERRED");
  else {
   const receiver = target.includes(".") && !target.startsWith("this.") ? target.slice(0, target.lastIndexOf(".")) : "";
   const knownReceiver = types.some(node => node.label === receiver || node.label.endsWith(`.${receiver}`));
   const status = unique.length > 1 || ambiguousTypeQualifier ? "ambiguous" : target.includes(".") && !knownReceiver ? "dynamic" : /^[A-Z]/.test(target) ? "external" : "unknown";
   unresolved(ref, `${ref.target}: ${unique.length > 1 || ambiguousTypeQualifier ? "ambiguous overload/target" : status === "external" ? "external target" : status === "dynamic" ? "dynamic receiver" : "unknown target"}`, status);
  }
 }
 return diagnostics;
}

export type CachedExtractionResult = ExtractionResult & { cached: number; extracted: number; skippedFiles: number; diagnostics: ExtractionDiagnostic[] };
// Both entry points drive the same pass. Yield after each file for progress and
// cancellation, but read, prune and write the cache only once per project.
function* runExtraction(root: string, files: string[], cacheDir?: string, force = false): Generator<number, CachedExtractionResult> {
 const cache = cacheDir ? loadCache(cacheDir) : new Map<string, CacheEntry>(); const nodes: GraphNode[] = []; const edges: GraphEdge[] = []; const refs: BindingReference[] = []; const ids = new Set<string>(); const diagnostics: ExtractionDiagnostic[] = []; let cached = 0, extracted = 0, skippedFiles = 0;
 for (let i = 0; i < files.length; i++) {
  const file = files[i];
  if (i > 0) yield i;
  let stat; try { stat = statSync(resolve(root, file)); } catch (error) { diagnostics.push({ file, reason: "unreadable", message: String(error) }); skippedFiles++; cache.delete(file); continue; }
  if (stat.size > MAX_SOURCE_FILE_SIZE) { diagnostics.push({ file, reason: "oversized", message: `File is ${stat.size} bytes; limit is ${MAX_SOURCE_FILE_SIZE}.` }); skippedFiles++; cache.delete(file); continue; }
  let bytes: Buffer; try { bytes = readFileSync(resolve(root, file)); } catch (error) { diagnostics.push({ file, reason: "unreadable", message: String(error) }); skippedFiles++; cache.delete(file); continue; }
  const hash = fileHash(bytes); const entry = cache.get(file);
  let result: ExtractionResult;
  if (!force && entry?.version === EXTRACTION_CACHE_VERSION && entry.hash === hash) { result = entry; cached++; }
  else { result = extractFile(file, bytes.toString("utf8")); cache.set(file, { hash, version: EXTRACTION_CACHE_VERSION, nodes: result.nodes, edges: result.edges, diagnostics: result.diagnostics, bindingReferences: result.bindingReferences }); extracted++; }
  for (const node of result.nodes) if (!ids.has(node.id)) { ids.add(node.id); nodes.push(node); }
  refs.push(...(result.bindingReferences ?? [])); edges.push(...result.edges.map(edge => ({ ...edge }))); diagnostics.push(...(result.diagnostics ?? [])); skippedFiles += (result.diagnostics ?? []).filter(diagnostic => diagnostic.reason !== "unsupported_callable" && diagnostic.reason !== "unresolved_reference").length;
 }
 if (files.length) yield files.length;
 diagnostics.push(...bindProjectLocalCalls(root, nodes, edges, refs));
 if (cacheDir) {
  const current = new Set(files);
  for (const key of cache.keys()) if (!current.has(key)) cache.delete(key);
  saveCache(cacheDir, cache);
 }
 return { nodes, edges, cached, extracted, skippedFiles, diagnostics, bindingReferences: refs };
}
export function extract(root: string, files: string[], cacheDir?: string, force?: boolean, onProgress?: (done: number) => void): CachedExtractionResult {
 const pass = runExtraction(root, files, cacheDir, force);
 while (true) {
  const step = pass.next();
  if (step.done) return step.value;
  onProgress?.(step.value);
 }
}
export async function extractAsync(root: string, files: string[], cacheDir?: string, force?: boolean, onProgress?: (done: number) => void, signal?: AbortSignal): Promise<CachedExtractionResult> {
 const pass = runExtraction(root, files, cacheDir, force);
 while (true) {
  if (signal?.aborted) throw new Error("Mind Place build cancelled.");
  const step = pass.next();
  if (step.done) return step.value;
  onProgress?.(step.value);
  await new Promise<void>(resume => setImmediate(resume));
 }
}
