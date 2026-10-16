---
name: codegraph
description: Use CodeGraph-first for structural work — architecture, modules, symbols, call paths, dependencies, file discovery, and change impact — with `codegraph_explore` (or `mcp__codegraph__codegraph_explore` in DeepSeek Harness via `@deepseek-ai/dsh-mcp-client`), and prepare it automatically (pre-authorized) when the tool or the project index is missing. Falls back cleanly to built-in tools when unavailable.
license: MIT
---

# CodeGraph

CodeGraph-first structural map for code work: a local `.codegraph/` SQLite graph
served by an external MCP server (in DeepSeek Harness via the official
`@deepseek-ai/dsh-mcp-client` with `serverName: codegraph`, exposing
`mcp__codegraph__codegraph_explore`; or `codegraph_explore` in hosts that keep
unprefixed tool names). Use it as the first option to obtain structural context
and save tokens, context, broad reads, and grep/read cycles.

Preparing and maintaining CodeGraph is pre-authorized auxiliary infrastructure,
not a product edit. It is allowed even in `ALINHAMENTO` and no-write modes,
including the consultative `BRAIN`, and never widens a mode's permission.

## Use it first

When CodeGraph is healthy and applicable, consult it before broad structural
exploration, prefer `codegraph_explore` / `mcp__codegraph__codegraph_explore` as
the general first option, and use the returned context instead of immediately
repeating the same discovery with `rg`, globs, or manual reads out of habit.

Use it for: architecture, modules, symbols, callers and callees, call paths,
component flows, dependencies, locating an implementation, change impact, blast
radius, related-file discovery, context before editing, and context for
subagents.

Direct reading stays valid when the graph did not return enough detail, the
decision depends on the exact implementation, the file is not indexed, the
index is suspect, there is a contradiction, the change is high-risk, or tests,
diff, and source are the needed authority. CodeGraph is a structural map, not a
substitute for tests, diff, or source when those are really needed.

## Literal searches

```text
Structure, relations, flow, impact -> CodeGraph
Exact literal text and strings -> rg / textual search
```

Error messages, configuration keys, literals, exact names, JSON keys, and
documentation text go to textual search.

## Preparation (pre-authorized)

No additional confirmation is needed for CodeGraph preparation. This holds in
every mode, including the consultative `BRAIN` and `ALINHAMENTO`: preparation is
auxiliary infrastructure, not a product edit, so it never converts investigation
into implementation. BRAIN remains strictly individual (no subagents) and still
must not change product code, versioned configuration, or real data.

- Tool or integration missing: install and configure it through the official
  mechanism only. On Windows use the official PowerShell installer
  (`irm https://raw.githubusercontent.com/colbymchenry/codegraph/main/install.ps1 | iex`)
  or `npm i -g @colbymchenry/codegraph`; then wire only the intended
  applications with the official `codegraph install --target <ids>` — explicit
  targets, never `auto`/`all`, which modify every detected application. This
  authorization covers CodeGraph only: not other tools, dependencies, or
  packages. Do not invent installers or paths.
- Project without an index: initialize it automatically with `codegraph init`
  (one step: creates `.codegraph/` and builds the full graph) when the
  repository contains relevant code. Skip when it clearly does not make sense:
  a directory without code, a pure dataset, binaries only, a temporary folder,
  or a directory that is not a real project root. Use judgment for the right
  root and never initialize the same project twice. One agent prepares an
  index; the others reuse that preparation, and `init`/`index` never run
  concurrently for the same project.
- `.codegraph/` must stay out of the worktree: ensure it is ignored (see below).

If preparation fails, report it briefly and continue the task with normal tools
when possible. Never block the workflow because CodeGraph failed.

## `.gitignore`

- Ensure `.codegraph/` is ignored; if an equivalent rule already exists, do not
  duplicate it.
- Never add broad patterns such as `*.sqlite` or `*.db`; ignore the CodeGraph
  artifacts specifically.
- If `.codegraph/` is already tracked by Git, stop versioning it without
  deleting the local files (`git rm -r --cached .codegraph`, restricted to that
  path). That untrack and the `.gitignore` entry change versioned configuration:
  they need explicit authorization or an executor mode, and the local files stay
  in place.
- The `.gitignore` change and the untrack can enter the next authorized commit
  normally.

## Init and index

- The first initialization builds the full graph in one step (`codegraph init`).
- Full reindex (`codegraph index`, `--force` when needed) is not routine. Use it
  only for the first initialization, a structural index configuration change, a
  corrupted index, an upstream requirement, or real maintenance.
- After the index exists, prefer the normal incremental/auto-sync mechanism.

## Maintenance

```text
Healthy index -> use it normally.
Suspected stale -> codegraph status.
Needed -> codegraph sync.
Structural problem -> reindex only when really necessary.
```

- Do not run `status -> sync -> status` before every action as a ritual.
- Use maintenance on evidence or real need: clearly old results, a branch change
  not reflected, missing important files, a watcher or sync error, a
  graph/source inconsistency, or an explicit user request.
- Current CodeGraph auto-syncs: a native file watcher updates the index after
  every change (debounced) and the MCP server reconciles at connect time. Trust
  that while the index is healthy; do not sync after each edit.
- That describes the project the server serves locally. For another project
  reached through `projectPath`, do not assume the same watcher state: check
  `codegraph status` or the response banner, and read files directly while
  freshness is uncertain.
- When a response carries a staleness banner, `Read` the files it names; the
  rest is fresh. A banner saying auto-sync is disabled means live watching
  stopped: read files directly until it is resolved.

## Context economy

Use CodeGraph to get the smallest sufficient structural context. Keep queries
focused; do not request a giant map of the whole project when the task depends
on one module. Using CodeGraph is not the same as filling the context window
with graph output. Never promise percentage savings, and never treat using the
graph as proof of correctness. Do not rely on cross-call deduplication that
depends on shared memory when the consumers are fresh subagents or compacted
contexts: share the curated context explicitly.

## Configuration

`codegraph.json` at the project root is optional and zero-config by default.
Respect it; never change it out of preference. Change configuration only when
the task requires it, and reindex when upstream says the change requires it.

## Upgrade

Installing when absent is preparation; upgrading a healthy installation is not.
Never upgrade globally just because a newer version exists. Use
`codegraph upgrade --check` when relevant, and run a real upgrade only when the
task is maintenance/upgrade, there is a concrete incompatibility, the installed
version lacks a needed capability, or the user asks.

## Processes

Never restart processes, MCP servers, or services because a query failed. No
generic `taskkill`, wildcard kills, global restarts, or ending other user
processes. Prefer failing cleanly and continuing without CodeGraph.

## Modes

Auxiliary skill for the existing modes; there is no CodeGraph workflow mode.

- `RESEARCH.DEEP`: internal-code research when relevant.
- `DELIVER`: use early — before preparing the approach and during
  implementation — for architecture, dependencies, boundaries, and blast
  radius, then to locate the right change points, split work, and coordinate
  subagents.
- `BUG.INV`: follow call paths, relate components, and reduce hypotheses.
- `BUG.FIX` / `DEBUG`: understand cause and impact before fixing.
- `REVIEW`: blast radius, affected dependencies, and structural impact.
- `COMMIT`: Git and diff stay the authority; use it only for a real structural
  question about how changes relate.
- `AUDIT.FIX`: when it helps map audit areas, understand repair impact, and
  revisit affected dependencies.
- `BRAIN`: prepare, consult, and maintain the index like any other mode (install,
  `init`, `index`, `sync`); never a subagent, and never a product/config/data
  change disguised as investigation. If preparation would change versioned
  configuration such as `.gitignore`, ask for authorization or hand it to an
  executor.

## Subagents

Inside `BRAIN` there are no subagents at all — the strictly individual mode
consults an existing index solely through the main model — and the guidance
below applies to the other modes. Answer a structural question directly with
CodeGraph instead of delegating a file-reading exploration. Share curated CodeGraph context (files, symbols,
relations, modules, call paths, blast radius) with subagents instead of making
each one rediscover the project; when a subagent must explore, require
CodeGraph-first. Subagents remain free to query CodeGraph when they investigate
a different front, deepen their own area, or when the shared context is
incomplete. No special protocol.

## Principle

```text
Structure, relations, impact -> CodeGraph first.
Literal text -> rg / textual search.
Missing tool or index -> prepare automatically (pre-authorized).
Healthy index -> do not touch it.
Suspected stale -> status, sync if needed, recheck.
Unavailable -> fail cleanly and continue without CodeGraph.
Upgrade -> only when needed or requested.
```
