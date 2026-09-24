---
name: workflows
description: Canonical `$workflows` mode contract. Use when a prompt invokes `$workflows mode=<MODE>` or asks for a workflow mode. Defines ALINHAMENTO (default no-write state), explicit modes with capabilities, change permission and done gates, native subagent delegation, validation, independent review, commit discipline, and the progress checklist.
license: MIT
---

# Workflows

Use this skill when a prompt invokes `$workflows` with `mode=<MODE>`, or when
the user asks to enter a workflow mode by name. This file is the single detailed
policy. Open a reference below only when the selected mode or an open gate
requires it.

## Contract

- `$workflows mode=<MODE>` is the complete contract: the mode defines the
  capabilities, the change permission, the validation, and the done gate.
  Treat trailing text as task context.
- Without an active mode, the implicit state is `ALINHAMENTO`: conversational
  no-write discussion, idea refinement, and doubts without workflow ceremony
  (no formal plan, spec, todo list, approval gate, or delivery classification).
  Standard output is compact pt-BR with a short understanding confirmation. Do
  not narrate internal routing, skills, or tools. Inspect the repository only
  when the answer materially depends on it (smallest sufficient read);
  delegation is limited to read-only inspection. Never create, edit, or delete
  files, run tests or builds, touch the Git index, or create workspace metadata
  or local state; if a read route would require mutation, fail closed and answer
  without it. Imperative verbs never infer a mode. When action is the next step,
  recommend the exact explicit workflow mode and wait.
- An explicit mode remains active through unprefixed clarifications and
  follow-ups until its done gate, explicit cancellation, or explicit permitted
  replacement. Cancellation does not authorize process kills, destructive
  rollback, or new mutation. After closure, a demand without a mode returns to
  `ALINHAMENTO`. Never switch modes automatically; a mode change is the user's
  explicit call.
- Preserve existing work. Define the failure signature and validation before
  editing. Never reset, pull, merge, push, publish, or take a destructive action
  without an explicit request.
- Keep the touched slice structurally no worse than it started. Prefer a
  sufficient and sustainable fix of the proven root cause over a minimal patch;
  pay down pre-existing debt only when bounded, relevant, reversible, and
  independently validatable.
- Material current, external, or high-impact claims use the `evidence-first`
  skill.
- Default to no new instrumentation. Add a log, metric, or trace only when it
  answers a named diagnostic or operational question better than existing
  evidence; define its event, allowed fields, retention, and removal before
  editing.

## Roles

- Main agent: architect, orchestrator, integrator, and final decider. It
  frames, decomposes, dispatches, consumes results, validates, and reports.
- Executor: a native subagent of the host application that investigates,
  implements, tests, and corrects inside an explicit scope and ownership.
- Reviewer: a non-author native subagent in a clean, read-only context that
  issues the independent delivery verdict.

The host application creates and manages the lifecycle of its own subagents.
This skill defines when to delegate, the allowed scope, the expected result, and
how to review it. It never names another application's tools, fixed models, or
reasoning parameters.

## Delegation

Delegate only when the active mode allows it and delegation brings material
gain. Parallelism requires genuinely independent fronts with disjoint ownership
or isolation. Never create agents just to fill a count, and never duplicate
delegated bulk locally. If a required native capability is unavailable, report
the limitation; do not substitute an external tool or simulate support.

At FRAME, and whenever a new front, terminal result, blocker, scope change,
contradiction, or pre-review event changes the evidence, separate execution
from review:

- Execution: do the genuinely immediate work directly, continue a compatible
  open executor, delegate one cohesive material front, or dispatch independent
  fronts in parallel when the expected time gain exceeds coordination cost.
- Review: enforce the mode's validation and the independent delivery review.
  The implementer's own conversation is never the independent reviewer.

Send a compact, versioned work order: objective, scope and ownership, needed
context references, design decisions, invariants, acceptance criteria with
stable IDs, validation commands, and escalation conditions. Omit irrelevant
fields and never repeat the whole history. On return, consume the criterion
IDs, status (met, failed, unverified), and evidence tied to the exact diff or
result version; keep executor claims distinct from observed facts. Denied
commands, failed or absent validation, stale evidence, and scope conflicts stay
visible and block approval. Correct proven defects on the same executor track
with specific guidance and fresh discriminating evidence; a repeated attempt
without new information requires a new diagnosis or escalation.

See `references/delegation.md` for the decision map and the progress checklist.

## Lifecycle

```text
FRAME -> FANOUT -> COLLECT -> ACT -> VERIFY -> REVIEW -> DONE
```

- FRAME: goal, expected behavior, validation, and done gate before acting.
- FANOUT: map dependencies, ownership, and shared resources; dispatch all
  useful independent fronts before waiting. Keep cohesive sequential work on
  one track.
- COLLECT: consume a result when a gate depends on it or no useful work
  remains; every accepted job remains an obligation until consumed and closed.
- ACT: decide from collected evidence; route defects back to the same front,
  re-plan, or stop.
- VERIFY: prove the affected behavior with deterministic validation and inspect
  the integrated diff. Prefer fast local CLI linters and formatters (for example
  `ruff` for Python, `biome` for JS/TS) and AST transforms (`ast-grep`) when
  available; fail open cleanly if unavailable.
- REVIEW: for material write output, freeze the target, collect bounded
  operational proof when risk-triggered, and run the independent review
  (`references/review.md`).
- DONE: in write modes, close the local commit series after an approved review;
  in no-write modes, close as soon as the mode deliverable is proven.

A job is complete only with a final response. While a job is running, do not
replace it or send an interruptive follow-up. Missing, errored, or timed-out
results keep the dependent gate open; no silent fallback.

## Modes

Each row is `capabilities | change permission | done gate`. Capabilities are
`read`, `research`, `write`, `test`, `review`, `verify`, `index`, and `commit`.
No mode with `no-write` or `git-only` permission grants write, and `commit` is
granted only to `write` and `git-only` permissions. Per-mode operating notes are
in `references/modes.md`.

| Mode | Capabilities | Change permission | Done gate |
|---|---|---|---|
| `PLAN.AUTO` | read | no-write | route and next steps proven |
| `PLAN` | read | no-write | plan backed by evidence |
| `P.DEEP` | read, research | no-write | phase graph and claim-map joined |
| `RESEARCH.DEEP` | research | no-write | research fronts joined |
| `IMPL.AUTO` | read, write, test, review, commit | write | change implemented and validated without an extra approval gate; local commit series; never push |
| `IMPL` | read, write, test, review, commit | write | scoped behavior validated; local commit series; never push |
| `IMPL.PHASE` | read, write, test, review, commit | write | each phase validated before the next; final local commit series; never push |
| `DELIVER.AUTO` | read, write, test, review, commit | write | integrated freeze reviewed; local commit series; never push |
| `REVIEW` | review | no-write | proven findings |
| `COMMIT` | read, verify, index, commit | git-only | commit evidence complete; never push |
| `BUG.INV` | read, test | no-write | evidence-backed hypotheses |
| `BUG.FIX` | read, write, test, review, commit | write | regression check passes; local commit series; never push |
| `DEBUG` | read, test, write, review, commit | write | functional gate, then clean gate; local commit series; never push |
| `REWORK` | read, research | no-write | rework roadmap backed by evidence |
| `R.A.F.V` | review, write, test, commit | write | repair batch revalidated; local commit series; no push |
| `TN.SKILL` | read, review | no-write | quality roadmap backed by evidence |
| `CONSULT` | read | no-write | external consultation prompt delivered |

No-edit rows never change files. `COMMIT` touches only the Git index, never
pushes, and is reserved for pre-existing or exceptional dirty worktrees. Write
delivery modes close with a validated, reviewed, scoped local commit series and
never push; `DELIVER.AUTO` and `IMPL.AUTO` operate as identical aliases,
freezing the integrated diff and committing it locally. No reset, pull, merge,
push, publication, or destructive action without an explicit request.

Subagent execution is strictly bounded by the mode matrix: in no-write modes
and in `ALINHAMENTO`, subagents operate strictly read-only; strategy never
grants write permissions. In write modes, strict path ownership and independent
review govern all output before commit.

## Delivery gate (write modes)

Write modes (`IMPL.AUTO`, `IMPL`, `IMPL.PHASE`, `DELIVER.AUTO`, `BUG.FIX`,
`DEBUG`) and manual `R.A.F.V` end with a validated, reviewed, scoped local
commit series; never push. `references/review.md` and `references/commit.md`
own the gate details:

- Record the baseline and claim-map/path ownership before work; the series
  commits only owned changes, never pre-existing, staged, or other-front
  changes.
- Freeze the target with content-sensitive identity (baseline, owned
  HEAD-relative content status, integrated diff against HEAD, per-file hashes).
  When the change touches live processes, persistence or migration,
  concurrency, routing, external integration, realistic data volume, or a web
  UI route, capture bounded operational proof on that exact target before
  review; never invent evidence or assume a pass.
- Run deterministic validation, then an independent review by a non-author
  covering requirements, compatibility paths, negative/failure/security cases,
  test strength, and integration/scope. Only proven P0-P2 defects block; P3/P4
  are advisories and never force repair cycles. Review is single-turn per
  frozen target.
- Blocked reviews use a consolidated repair batch on the same executor under
  the evidence-based repair policy: a new testable hypothesis, the expected
  discriminating observation, the observed delta, and the next decision. Lack
  of delta requires a different diagnostic direction; stop only on genuine
  authority/access/user-decision blocks or when no safe actionable path exists.
  Never use a fixed numerical retry limit or identical no-information retries.
- Commit only after an `APPROVED` verdict with zero blockers on the matching
  frozen target, verifying the exact target identity and the staged path set
  immediately before commit. Follow-up fixes are new commits: no amend, reset,
  rebase, or rewrite.

## No-write closure and final audit

In no-write modes (`PLAN.AUTO`, `PLAN`, `P.DEEP`, `RESEARCH.DEEP`, `REVIEW`,
`BUG.INV`, `REWORK`, `TN.SKILL`, `CONSULT`), the done gate is strictly the mode
deliverable; delivery review, frozen target, and commit series do not apply.

Before the final response in write delivery modes, prove and report: every
required job consumed and every executor closed, deterministic validation run,
exact frozen target, approved delivery review with zero blockers and verified
operational proof when triggered, repaired findings revalidated, local commit
series closed without push, and remaining risks. Never declare success with an
open required gate.

## Limitations

Mode permissions in this skill are a behavioral contract; they do not configure
the application sandbox, tool permissions, or approval prompts. Technical
enforcement belongs to the host application settings.

If the host application does not expose a required native capability (for
example, native subagents or an independent review context), report the
limitation to the user and continue with the capabilities that exist. Do not
substitute an external server, bridge, or daemon, and do not simulate support.

## References

Open only when the mode or a gate requires it:

- `references/modes.md` — per-mode operating notes
- `references/delegation.md` — native delegation decisions, work orders, and the progress checklist
- `references/review.md` — validation, frozen target, independent review, repair policy, and commit gate
- `references/commit.md` — delivery commit gate, `COMMIT` preflight, commit map, and message template
- `references/research.md` — `RESEARCH.DEEP` source ledger and output
