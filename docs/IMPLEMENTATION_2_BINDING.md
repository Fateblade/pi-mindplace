# MP2-02/03 binding status

Status: bounded implementation. Historical binding acceptance is recorded in [`IMPLEMENTATION_2_BINDING_REVIEW.md`](IMPLEMENTATION_2_BINDING_REVIEW.md). The latest Windows imported-target fix and branch validation are recorded in [`BRANCH_VALIDATION.md`](BRANCH_VALIDATION.md). Earlier acceptance totals are historical. Do not claim the entire supported-language callable surface is enumerated.

## Current contract

- C# declarations/references are collected across the detected root before project-local binding. Calls, base types, and imports create edges only to real, unique project entities; ambiguous, external, dynamic, and unknown references remain diagnostic.
- C# ordinary methods and constructors, including expression-bodied methods, are callable owners. Same-type members, explicit qualified calls, static imports, and supported local functions/lambdas are resolved conservatively. Inherited unqualified calls remain unresolved: inheritance-aware member lookup, compiler semantics, assemblies, and virtual dispatch are out of scope.
- TS/JS declarations, methods, arrows, function expressions, and inline arrow/function callbacks passed as call arguments have innermost owners. Nested calls are not attributed again to an outer callable. Known unsupported forms (including object-literal methods, class/generator expressions, and selected C# property/event accessors, field-initializer callbacks, destructors, operators, conversion operators, and indexers) produce per-instance `unsupported_callable` diagnostics when they contain invocations rather than silent parent attribution. This list is not exhaustive across every grammar form.
- A C# qualified-call suffix fallback requires a complete known type qualifier, or a unique single-segment type name. A known first segment alone never licenses guessing through nonexistent qualifier components.
- Extraction cache schema 7 invalidates earlier semantic records. Legacy graph JSON remains loadable; this does not imply graph freshness.

## Historical binding-pass validation record

The binding review ledger records cases for known-head inconsistent qualifiers, inline TS/JS callbacks, C# expression-bodied methods, and unsupported C# callable diagnostics. At that point, isolated strict validation passed with 32 focused and 67 full tests. Those totals and the prior 30/65 totals are historical. The latest isolated results, 72 focused and 108 full tests, are in [the branch validation ledger](BRANCH_VALIDATION.md).

Remaining explicit limits: C# `global::` using forms remain untested; inherited member lookup is not implemented; callable diagnostics are bounded to known forms and not a guarantee that every grammar node has been enumerated. MP2-04 is a separate proposal in [`IMPLEMENTATION_2_FRESHNESS_DESIGN.md`](IMPLEMENTATION_2_FRESHNESS_DESIGN.md); no freshness runtime changes are authorized or included.
