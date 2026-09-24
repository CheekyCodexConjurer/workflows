---
name: workflows
description: Canonical `$workflows` mode contract. Use when a prompt invokes `$workflows mode=<MODE>` or asks for a workflow mode. Defines ALINHAMENTO (default no-write state), explicit modes with capabilities, change permission and done gates, free native-subagent use, validation, independent review, commit discipline, and the progress checklist.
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

## Subagents

Use native subagents freely when they help finish the task faster, split
context, or improve quality. You decide autonomously whether to delegate, how
many subagents to use, what each one does, and what runs in parallel; the only
limit is what the host application really exposes. Delegating needs no user
authorization and no formal justification.

- Permissions come from the active mode, never from an agent type. In
  `no-write` modes every subagent stays strictly read-only; in `write` modes
  subagents may edit; `git-only` keeps its own restrictions. A subagent
  strategy never widens the mode's permissions.
- Subagents are general executors: the same agent can investigate, read,
  implement, test, correct, and review as far as the mode allows.
- Parallelize independent work aggressively. Separate investigations,
  documentation research, independent components, and independent checks can
  all start immediately; do not work serially when the parts can advance
  together.
- Two protections only: do not duplicate work without benefit, and give every
  writer clear ownership so two agents never edit the same files or
  responsibility at the same time without coordination.
- Work directly when delegation adds no advantage, and never create agents just
  because capacity exists.

Keep delegation communication compact. A request states the objective, the
relevant scope or files, the context actually needed, important constraints,
and how to know it is done. A return states the result, changed files,
validation, and blockers. No versioned work orders, criterion IDs, fingerprints,
or formal schemas for normal tasks, and never repeat the whole history.

The main agent keeps the request, the direction, the integration of results,
contradiction resolution, final verification, and the final answer. It does not
redo material delegated work just to double-check it; use evidence proportional
to the risk. See `references/delegation.md` for practical guidance and the
progress checklist.

## Lifecycle (mental guide, not a protocol)

```text
FRAME -> WORK -> VERIFY -> REVIEW -> DONE
```

- FRAME: goal, expected behavior, validation, and done gate before acting.
- WORK: do the work directly or with subagents; parallelize independent fronts.
- VERIFY: prove the affected behavior with deterministic validation and inspect
  the integrated diff. Prefer fast local CLI linters and formatters (for example
  `ruff` for Python, `biome` for JS/TS) and AST transforms (`ast-grep`) when
  available; fail open cleanly if unavailable.
- REVIEW: for material code delivery, run the independent review
  (`references/review.md`).
- DONE: close the deliverable; in write modes, close the local commit series
  after approval.

A subagent that fails, is interrupted, or returns nothing usable is
unavailable: keep the gate open and retry, reassign, or finish directly. Never
present unverified work as done.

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

## Delivery gate (write modes)

Write modes (`IMPL.AUTO`, `IMPL`, `IMPL.PHASE`, `DELIVER.AUTO`, `BUG.FIX`,
`DEBUG`) and manual `R.A.F.V` end with a validated, reviewed, scoped local
commit series; never push. `references/review.md` and `references/commit.md`
own the gate details:

- Record the baseline and path ownership before work; commit only the changes
  this task owns, never pre-existing, staged, or other-front changes.
- Run deterministic validation and inspect the integrated diff. When the change
  touches live services, persistence, concurrency, routing, external
  integration, realistic scale, or a web UI, capture observed runtime proof;
  never invent evidence or assume a pass.
- A non-author reviewer independently checks the integrated delivery against
  the five pillars in `references/review.md`. Only proven P0-P2 defects block;
  P3/P4 are advisories and never force repair cycles. One integrated review at
  the end is enough; no per-microtask reviews and no reviewer cascades.
- Blocked reviews are fixed in a new pass (by any capable agent), revalidated,
  and re-reviewed on the corrected delta. Never repeat an identical failed
  attempt without new information; stop only on a genuine authority, access, or
  user-decision block.
- Commit only the approved content, after re-checking that what was reviewed is
  still what is being committed. Follow-up fixes are new commits: no amend,
  reset, rebase, or rewrite.

## No-write closure and final audit

In no-write modes (`PLAN.AUTO`, `PLAN`, `P.DEEP`, `RESEARCH.DEEP`, `REVIEW`,
`BUG.INV`, `REWORK`, `TN.SKILL`, `CONSULT`), the done gate is strictly the mode
deliverable; delivery review and commit series do not apply.

Before the final response in write delivery modes, report: delegated work
integrated, deterministic validation run, approved review with zero blockers
and runtime proof when triggered, local commit series closed without push, and
remaining risks. Never declare success with an open required gate.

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
- `references/delegation.md` — practical subagent guidance and the progress checklist
- `references/review.md` — validation, independent review, repair loop, and commit gate
- `references/commit.md` — delivery commit gate, `COMMIT` preflight, commit map, and message template
- `references/research.md` — `RESEARCH.DEEP` source ledger and output
