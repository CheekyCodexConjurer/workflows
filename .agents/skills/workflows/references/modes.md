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
work is needed and `AUDIT.FIX` when the user wants the audit corrected. May
report excessive growth or mixed responsibilities as findings; size alone never
blocks (`references/size.md`).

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

## AUDIT.FIX

Write, explicit only. A broad, autonomous repository audit: map the relevant
structure, triage widely, deepen by risk (observed failures, error handling,
trust boundaries, persistence, concurrency, contracts, integrations), prove
each finding before repairing, fix consolidated proven P0-P2 defects as
cohesive units, validate with the smallest meaningful existing check (tests,
build, typecheck, static analysis — no repo-wide formatting, generic autofix,
or tool-collection installation), and revisit only changed,
dependency-affected, or newly evidenced areas. Without a scope the whole
repository is the universe; a user-delimited area is respected. Distribute
distinct areas or questions across subagents, never the same whole-repository
audit to several at once. Never starts automatically after `REVIEW` or
`DELIVER`.

Each finding states location, trigger, expected and observed behavior,
impact/severity, and evidence; never declare a reproduction that did not run. A
proven defect justifies repair; a suspicion is investigated without automatic
edit; unavailable validation keeps the affected unit unapproved without becoming
a defect by itself. Duplicate findings and symptoms of one cause consolidate
into one repair. Size alone, unused-looking code, low coverage, and cosmetics
never justify repair; P3/P4 stay advisory.

Set a finite budget before scanning — proportional to the repository's size and
observed risk, respecting a user-given limit, covering subagents, and reserving
room to validate, review, and close — and never raise it silently. Budget only
on limits the host really exposes (time, work, measured tokens or cost); never
invent consumption, promise a token ceiling, or build measurement
infrastructure. Keep only a short verified/in-progress/pending view, never a
coverage ledger or framework. When the budget ends, stop new exploration, keep
started repairs safe and validated, and close as partial with pending areas
stated; that partial close is legitimate here and does not conflict with the
persistence of implementation modes. Classify every close as complete within
the stated coverage, partial, or blocked by a concrete reason (authority,
access, or user decision), and report coverage, results, and pendings: at most
"no P0/P1/P2 found in the covered areas", with limitations, never "no bugs".
