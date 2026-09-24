# Mode Notes

The mode contract and permission matrix live in `SKILL.md`. This reference adds
only the operating notes each mode needs beyond its row. Subagent use follows
the active mode's permission and is free in every mode, not reserved for final
review.

## PLAN

No-write. Absorbs all planning depth: a simple task may get a short inspection
and the next route; a complex one may explore architecture, investigate several
areas in parallel, compare alternatives, research documentation, identify
risks, decompose phases, and produce a deep structural analysis or a rework
roadmap. Depth is proportional to the task. Never implement inside the mode,
and never require a separate mode to think deeper. When relevant, flag large
touched files as structural risk and include modularization in the route when
it is needed for a sustainable implementation; never turn unrelated large files
into extra scope (`references/size.md`).

## RESEARCH.DEEP

No-write. The deliverable is deep research, not a plan or implementation.
Follow `references/research.md`; never edit the project.

## DELIVER

Write. The only general implementation mode; it absorbs every implementation
strategy (simple, automatic, deep, phased). Decide internally how to execute:
investigate before editing, plan internally, use one or many subagents, split
into phases, parallelize independent parts, test while developing, fix
failures, run final validation, request independent review, and produce a local
commit. A task split into internal phases does not need intermediate approval;
persist until done. Preserve or improve the structure of the area it touches
and may modularize as part of the implementation without a separate mode; do
not unnecessarily enlarge large files (`references/size.md`). Flow: understand
-> implement -> test -> review -> local commit. Never push.

## REVIEW

No-write. Review an implementation, architecture, diff, or delivery and produce
proven findings. Absorbs quality audits: report structural or debt findings as
findings, never edit code, and recommend `PLAN` or `DELIVER` when structural
work is needed. May report excessive growth or mixed responsibilities as
findings; size alone never blocks (`references/size.md`).

## COMMIT

Git-only. Organizes the worktree into logical local commits: a prior task's
scope when context exists, the whole worktree when called isolated (staged
content may be reorganized there, and `.gitignore` may be updated for clearly
non-versionable files). Block secrets instead of hiding them; preserve
ambiguous work and report it as pending; never push. See `references/commit.md`.

## BUG.INV

No-write. Investigate without changing code; read-only diagnostics and tests
are allowed. Produce the proven cause when possible, evidence-backed
hypotheses, the collected evidence, and the recommended next action. A fix
later goes through `BUG.FIX` or `DEBUG`.

## BUG.FIX

Write. For an identified or sufficiently bounded defect: confirm the cause,
fix it, run the regression, review, and commit locally. Never force large
refactors for small bugs; modularize only when the file structure is causal for
the defect or blocks a sustainable fix (`references/size.md`). Subagents are
free under the mode permission; no extra ceremony beyond `DELIVER`.

## DEBUG

Write. Diagnosis and correction in the same execution: investigate, form
hypotheses, run discriminating observations, modify code, test, keep
investigating as needed, and reach a validated fix. Functional gate first
(prove the problem is fixed), then clean gate (integrated, no relevant
regressions). `BUG.INV` first is never required. The modularity rule of
`BUG.FIX` applies here too.

## R.A.F.V

Write, manual only. For a known repair batch from review, audit, or external
feedback: apply the bounded repairs, revalidate, review, and commit locally.
May include modularization when it is explicitly part of the repair batch
(`references/size.md`). Never triggered automatically after `REVIEW` or
`DELIVER`; only on explicit user request.
