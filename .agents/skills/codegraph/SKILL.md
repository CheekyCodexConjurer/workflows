---
name: codegraph
description: Use when a CodeGraph index exists (`.codegraph/` in the repository root or an explicit projectPath to an existing index) to answer structural questions — architecture, modules, symbols, call paths, dependencies, and change impact — with `codegraph_explore`, and to keep the index healthy when it looks stale. Optional: without an index, work normally with built-in tools.
license: MIT
---

# CodeGraph

Optional structural map for repositories indexed by CodeGraph, an external MCP
server backed by a local `.codegraph/` SQLite graph. This skill is guidance,
never a dependency: nothing here installs, initializes, or blocks work.

## Activation

Use CodeGraph only when:

- `.codegraph/` exists in the repository root; or
- the user provides an explicit `projectPath` pointing to an existing index
  (CodeGraph resolves the nearest `.codegraph/` at or above that path).

Otherwise skip CodeGraph entirely: do not create `.codegraph/`, do not run
`codegraph init`, and continue the task normally with built-in tools. A missing
index never blocks any mode.

## Use

Structure and relations go to CodeGraph; literal text goes to direct search.

- Prefer `codegraph_explore` (the default MCP tool) before broad manual reads
  for architecture, module relationships, dependencies, symbols, callers and
  callees, call paths, component flows, change impact, and blast radius.
- Literal searches — exact error messages, strings, configuration keys, JSON
  keys, specific text — use direct textual search such as `rg`.
- Trust the graph: do not re-verify every answer immediately with `rg` or
  manual reads. Validate at the source only when the decision depends on an
  exact detail, the index looks stale, there is a contradiction, the change is
  high-risk, or a concrete implementation must be confirmed.
- CodeGraph is a structural map, not a substitute for source, diff, or tests
  when those are what the decision needs.
- The other tools (`codegraph_node`, `codegraph_search`, `codegraph_callers`,
  `codegraph_callees`, `codegraph_impact`, `codegraph_files`,
  `codegraph_status`) stay available but unlisted by default; prefer explore,
  and use a targeted tool or its CLI equivalent (`codegraph node`, `query`,
  `callers`, ...) only for a specific follow-up.

## Maintenance

Current CodeGraph auto-syncs: a native file watcher updates the index after
every change (debounced), and the MCP server reconciles the working tree at
connect time. A healthy index needs no action.

- Do not run `codegraph sync` after every edit, and do not run a heavy preflight
  before every action.
- Trust the default auto-sync while the index is healthy.
- When a response carries a staleness banner, `Read` the files it names; the
  rest of the response is fresh. A banner saying auto-sync is disabled means
  live watching stopped: read files directly until it is resolved.
- Manual maintenance only on a concrete motive: clearly old results, an
  apparently stale index, a branch change not reflected, missing important
  files, a watcher or sync error, a graph/source inconsistency, or an explicit
  user request. Then: `codegraph status` -> interpret -> `codegraph sync` if
  needed -> recheck -> continue. No maintenance loops.

## Init and index

- `codegraph init` never runs automatically; initializing a project requires an
  explicit user request.
- Full reindex (`codegraph index`) is not routine. Use it only when really
  needed: index configuration changed, include/exclude/extensions changed, a
  corrupted index, an explicit request, or upstream documentation requiring a
  reindex for that change. Never use a full reindex as a generic fix.

## Configuration

`codegraph.json` at the project root is optional and zero-config by default.
Respect it; never change it out of preference. Change configuration only when
the task requires it, and when upstream says the change requires a reindex, do
it only if the active mode permits and the task authorizes it. Do not invent
include/exclude patterns.

## Upgrade

Check for an update only when the task is maintenance, the user asks, there is
a clear incompatibility, or a needed feature exists only in a newer version —
`codegraph upgrade --check`. Never upgrade automatically because a newer
version exists; run `codegraph upgrade` only on explicit user request or when
the task itself is the CodeGraph upgrade. Never change the global version
silently during an ordinary code task.

## Processes

Never restart processes, MCP servers, or services because a query failed. No
generic `taskkill`, wildcard kills, global restarts, or ending other user
processes. If the failure is clearly process-level and the official
documentation defines a safe, specific recovery, report it first or proceed
only when the task already authorizes it. Prefer failing cleanly and continuing
without CodeGraph.

## Modes

An auxiliary skill for the existing modes; there is no CodeGraph workflow mode.

- `PLAN`: architecture, modules, dependencies, blast radius, natural
  boundaries, and phase planning.
- `DELIVER`: locate the right change points, avoid editing the wrong module,
  understand dependencies, coordinate subagents, and anticipate impact; no sync
  ritual after edits while auto-sync is healthy.
- `BUG.INV`: follow call paths, find the origin of behavior, relate components,
  and reduce hypotheses.
- `BUG.FIX` / `DEBUG`: understand cause and impact before changing connected
  areas.
- `REVIEW`: blast radius, affected modules, unconsidered dependencies, and the
  structural impact of the diff; it does not replace diff, tests, or source.
- `COMMIT`: never required; Git and diffs stay the primary source. Use it only
  for a real structural question about how changes relate.
- `RESEARCH.DEEP`: internal-code research when relevant; it never replaces
  external sources for external research.

## Subagents

Share curated CodeGraph context (files, symbols, modules, call paths,
dependencies) with subagents instead of making each one rediscover the root.
Subagents may use CodeGraph themselves when investigating a different
structural front, deepening their own area, or when the shared context is not
enough. No special protocol between agents.

## Principle

```text
Structure, relations, impact -> CodeGraph.
Literal search -> textual tools.
Healthy index -> do not touch it.
Suspected delay -> status, sync if needed, recheck.
Missing index -> never create automatically.
Upgrade or init -> only when explicitly needed or authorized.
```
