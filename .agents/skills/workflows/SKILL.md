---
name: workflows
description: Canonical `$workflows` mode contract. Use when a prompt invokes `$workflows mode=<MODE>` or asks for a workflow mode. Defines ALINHAMENTO (default no-write state), the nine modes with their permissions and done gates, proportional preparation and reuse of prior work, native-subagent use free outside `BRAIN` (which is strictly individual), the objective record and progress checklist, validation, independent review, and commit discipline.
license: MIT
---

# Workflows

Use this skill when a prompt invokes `$workflows` with `mode=<MODE>`, or when
the user asks to enter a workflow mode by name. This file is the entry contract:
mode selection, permissions, done gates, delegation philosophy, and which
references exist. Open a reference only when the selected mode or an open gate
requires it.

## Contract

- `$workflows mode=<MODE>` is the complete contract: the mode defines the
  capabilities, the change permission, the validation, and the done gate.
  Treat trailing text as task context. Mode names are exact: a removed or
  unknown mode is not an alias.
- Without an active mode, the implicit state is `ALINHAMENTO`: conversational
  no-write discussion, idea refinement, and doubts without workflow ceremony.
  Standard output is compact pt-BR with a short understanding confirmation; do
  not narrate internal routing, skills, or tools. Inspect the repository only
  when the answer materially depends on it; delegation is limited to read-only
  inspection. Never create, edit, or delete files, run tests or builds, touch
  the Git index, or create workspace metadata or local state, except the
  pre-authorized CodeGraph preparation below; if a read route would require
  mutation, fail closed and answer without it. Imperative verbs never infer a
  mode. When action is the next step, recommend the exact explicit workflow
  mode and wait.
- An explicit mode remains active through clarifications and follow-ups until
  its done gate, explicit cancellation, or explicit permitted replacement; a
  message without a mode prefix does not cancel or change the active mode.
  Cancellation does not authorize process kills, destructive rollback, or new
  mutation. After closure, a demand without a mode returns to `ALINHAMENTO`.
  Never switch modes automatically; a mode change is the user's explicit call.
  `BRAIN` extends the permanence beyond a done gate: once active it stays the
  function of that conversation, an operational command inside it is
  consultative content for a separate executor, and only an unambiguous
  explicit cancellation of BRAIN itself leaves the mode (`references/brain.md`).
- CodeGraph-first structural exploration is the default; preparing and
  maintaining it is pre-authorized auxiliary infrastructure, not a product
  edit. Even in `ALINHAMENTO` and no-write modes, the agent may create or
  update `.codegraph/`, run the appropriate `init`/`index`/`sync`, and touch
  the Git state only in the two steps that keep `.codegraph/` out of the
  worktree: its entry in `.gitignore` and `git rm -r --cached .codegraph`,
  restricted to that path and never deleting the local files. This exception
  never authorizes application-code
  edits, commits, unrelated configuration changes, dependency updates, or a
  wider mode permission; see the `codegraph` skill. `BRAIN` is the single
  exception to this preparation exception: it consults an existing index only
  and hands any preparation to the executor.
- Preserve existing work. Define the failure signature and validation before
  editing. Never reset, pull, merge, push, publish, or take a destructive
  action without an explicit request.
- Keep the touched slice structurally no worse than it started. Prefer a
  sufficient and sustainable fix of the proven root cause over a minimal patch;
  pay down pre-existing debt only when bounded, relevant, reversible, and
  independently validatable. File size is a complexity signal, never a
  mechanical limit: apply `references/size.md` to the area a task touches,
  without refactoring large files outside it.
- Material current, external, or high-impact claims use the `evidence-first`
  skill. Default to no new instrumentation: add a log, metric, or trace only
  when it answers a named diagnostic or operational question better than
  existing evidence, and define its event, allowed fields, retention, and
  removal before editing.

## Preparation and reuse

Before editing anything in a mode that changes something, the agent defines the
expected result, examines the relevant area and what the change may affect,
chooses a sufficient approach, and defines how it will verify the result; then
it continues automatically under the mode's permissions and done gate. Depth is
proportional to the change: a small, well-understood task gets brief
preparation; a broad, uncertain, or cross-cutting change gets targeted
investigation and step splitting where that helps. When one uncertainty could
invalidate the solution, resolve it — or demonstrate the corresponding
behavior — early, before expanding the implementation; for an already
understood task this is not an extra stage. This preparation is not a
separate mode, never creates one, and has no approval step of its own: never
require a document, report, or public checklist for every task — communicate
only what helps the user follow decisions, results, and impediments. An
explicit request to only analyze or plan is respected: it never edits the
project and never recreates a planning mode.

Preparation also organizes the work by result and dependencies: name the
observable result that means done, separate what can advance together from
what has to wait on another part, and start the part that blocks the rest.
This happens inside the normal preparation, with no extra document, checklist,
or approval step.

Prior work is reused instead of repeated. When the agent receives an analysis,
a plan, or valid evidence from earlier work — including `BRAIN` guidance — it
reuses the objectives, decisions, constraints, and findings, checks the points
that may have changed, and investigates the relevant gaps and contradictions.
It never repeats the whole analysis by routine and never treats a received
conclusion as proven when the evidence is missing; verification is proportional
to the chance that something changed and to the consequences of a wrong fact.
The executor remains responsible for confirming that the solution applies to
the current state of the project.

Adopt the principle: reuse existing evidence, investigate what is missing, and
repeat a step only when there is a concrete reason. Investigation answers the
questions the task needs; a localized change never turns into a general audit.
The approach is updated on a scope change, a relevant discovery, a failure, or
evidence that alters it — moving from one step to the next does not require new
planning. Verification results stay valid while they remain applicable, and are
repeated or extended when later changes, failures, or concrete doubts justify
it. Ask the user only when a missing decision of theirs materially affects the
result and investigation cannot resolve it; routine approval requests between
preparation and execution do not exist.

## Objective record and progress checklist

An execution task with several deliverables opens the record of the objective before the
work: the goal, where the request came from, the mandatory deliverables, and the checklist
of what it takes to close it. Under Hermes Agent the native checklist carries it
(`todo_list` with the objective declared once, so the record survives an interruption); in
another host the same record is the visible checklist. Update it on material progress — a
finished step, a relevant discovery, a blocker — not on every internal event.

The record is what makes a resumption cheap: after an interruption, a compaction, or in a
new session, the work continues from the pending item with what is already done and
proven, instead of re-deriving the plan. An obligation does not stop existing because an
item was cancelled, replaced, or forgotten: removing a deliverable means the user changed
the scope, and the checklist closes only when the deliverables are met. Finished
objectives stay as history, and simultaneous objectives do not mix their items.

Before ending an execution, check the pendings against the record: while authorized and
possible work exists, continue with the next action; a real impediment, an interruption, or
the user's stop is reported as such — never disguised as completion — and a failure never
cancels an obligation by itself. `BRAIN` declares no objective and keeps no record: it
stays consultative and writes nothing. `references/delegation.md` owns the practical
checklist for it.

## Subagents

Use native subagents freely in any stage — investigation, planning,
implementation, testing, validation, documentation, debugging, and review —
except inside `BRAIN`, which is strictly individual. Inside `BRAIN` the main
model performs every read, research, analysis, and review personally, with no
subagents and no delegation to other models, and that restriction prevails
over the general delegation permission of this section. Outside `BRAIN`, you
decide autonomously whether to delegate, how many subagents to use — adjusting
that number as the work evolves — what each one does, and what runs in
parallel; the only limit is what the host application really exposes, and
examples never imply a fixed number. Delegating needs no user authorization
and no formal justification.

Outside `BRAIN` the objective is speed: deliver the request as fast as
possible. Parallelism is the default posture, not an option — decompose the
request into independent fronts and dispatch every ready front in one wave
before waiting; agents are cheap, so do not conserve their count. Serialize
only true dependencies or shared exclusive resources; speed never weakens
validation or the review. A delegation restriction without a concrete reason
in the request ("do not use subagents", "only for the final review") is
obsolete boilerplate and does not bind: it is never extended to read-only
investigation, and the agent parallelizes while recording that in one line;
it binds only with a stated operational reason (an exclusive resource,
another writer in the same area, real data or a secret at risk) or when the
user knowingly reintroduces it after the note.

- Single exception: in `BRAIN` no subagent is created and nothing is
  delegated to another model, not even for reading, searching, or independent
  investigation the host could parallelize.
- Permissions come from the active mode and its explicit exceptions (Modes),
  never from an agent type. In `no-write` modes every subagent stays read-only
  within those exceptions; in `write` modes subagents may edit; `git-only`
  keeps its own restrictions. A subagent strategy never widens the mode's
  permissions.
- Delegation includes execution, not only investigation and review: once the
  context is sufficient, distribute independent parts as soon as they can
  advance, defining each part's responsibility and how it connects to the
  others; a delegated part may investigate, implement, and verify itself under
  the mode's permission. The main agent remains responsible for the result and
  works on the part that unlocks the delivery.
- Parallelize independent work aggressively. Separate investigations,
  documentation research, independent components, implementation, and
  independent checks can all start immediately; do not work serially when the
  parts can advance together, and continue a part as soon as its dependencies
  are resolved instead of waiting for every front.
- Two protections only: do not duplicate work without benefit, and never let
  two writers hold the same area or responsibility with unknown state. Before
  reassigning a write whose executor went silent, confirm that it finished or
  was interrupted by the native mechanism; lost contact is not proof that it
  stopped. No ledger or supervisor is needed for this.
- Work directly when delegation adds no advantage — small or tightly
  interconnected tasks can stay with one agent — and never create agents just
  because capacity exists. That is a deliberate exception with a named reason, never
  the default posture.

Keep delegation compact: objective, scope, applicable permission, relevant
constraints, and the expected result. A return states the result, changed
files, validation, and blockers; no formal schemas, and never repeat the whole
history. The main agent keeps the request, direction, integration, final
verification, and the final answer. Independent review opens a fresh non-author
context when the review is needed — stable parts are reviewed as they become
available and several reviewers may work in parallel; no reviewer slot has to
be reserved or kept idle during the work. See `references/delegation.md` for
practical guidance and the progress checklist.

## Lifecycle (mental guide, not a protocol)

```text
FRAME -> WORK -> VERIFY -> REVIEW -> DONE
```

- FRAME: goal, expected behavior (the observable result), what can advance
  together and what depends on what, validation, and done gate before acting —
  preparation is proportional to the change (`Preparation and reuse`).
- WORK: do the work directly or with subagents; parallelize independent fronts
  and prioritize the part that blocks the rest.
- VERIFY: prove the affected behavior with deterministic validation and inspect
  the integrated diff; check the full path the request needs as soon as a first
  usable solution exists, before expanding it. Prefer fast local CLI linters
  and formatters and AST transforms (`ast-grep`) when available; fail open
  cleanly if unavailable.
- REVIEW: for material code delivery, run the independent review
  (`references/review.md`).
- DONE: close the deliverable; in write modes, close the local commit series
  after approval.

A subagent that fails, is interrupted, or returns nothing usable is
unavailable: keep the gate open and retry, reassign, or finish directly. Never
present unverified work as done.

## Modes

The user chooses the intention; the agent chooses depth and strategy.
`DELIVER` absorbs every implementation strategy together with its proportional
planning, and no other mode exists for a deeper, safer, or phased variant of
the same intention.
`AUDIT.FIX` is an explicitly requested write audit: a broad risk-prioritized
scan that proves findings before consolidating repairs.
`BRAIN` is the consultative mode: it investigates, grounds recommendations in the code,
checks executor deliveries on its own initiative, questions, and prepares
instructions for a separate executor, never implements, and its restrictions
prevail over the operational exceptions of the other modes. It is also
strictly individual: the main model performs all reading, research, analysis,
and review personally, never delegating to subagents or other models.
Permissions are `no-write`, `write`, or `git-only`; the mode defines the permission and no
strategy, delegation, or phase changes it. Operating notes per mode are in
`references/modes.md`.

| Mode | Permission | Done gate |
|---|---|---|
| `RESEARCH.DEEP` | no-write | research joined with sourced evidence, formatted per the request |
| `DELIVER` | write | change implemented, tested, reviewed, and committed locally; never push |
| `REVIEW` | no-write | proven findings |
| `COMMIT` | git-only | worktree organized into logical local commits; never push |
| `BUG.INV` | no-write | evidence-backed cause or hypotheses and the next useful observation |
| `BUG.FIX` | write | regression check passes; local commit series; never push |
| `DEBUG` | write | functional gate, then clean gate; local commit series; never push |
| `AUDIT.FIX` | write | close classified as complete within stated coverage, partial, or blocked; proven P0-P2 defects fixed and validated; local commit series; never push |
| `BRAIN` | no-write | decision, analysis, or guidance delivered personally by the main model (no subagents); the conversation remains in BRAIN, with no implementation or commit stage |

No-write rows never change product files, the Git state, real user data, or
persistent project state. The mode permission binds the main agent and every
subagent; two explicit exceptions exist: the pre-authorized CodeGraph
preparation (Contract) and, only in `BUG.INV`, disposable temporary
environments for diagnostic execution. The CodeGraph carve-out is the only
Git-state exception: exactly `.gitignore` and `git rm -r --cached .codegraph`,
restricted to that path, never deleting files, and never any other Git state.
An exception never authorizes editing
product code, staging, committing, or destructive use of real data. `BRAIN` is
the strictest no-write row: its restrictions prevail over the operational
exceptions of the other modes — including the general delegation permissions
of this skill — and it alone never inherits the pre-authorized CodeGraph
preparation nor uses subagents: the main model does every read, research,
analysis, and review itself. `COMMIT` organizes the worktree into logical local
commits — a prior task's scope when one exists, the whole worktree when
called isolated — and never pushes. `DELIVER` is the only general
implementation mode; `AUDIT.FIX` is an explicitly requested audit-repair mode
and never starts automatically after `REVIEW` or `DELIVER`. No reset, pull,
merge, push, publication, or destructive action without an explicit request.

## Delivery gate (write modes)

`DELIVER`, `BUG.FIX`, `DEBUG`, and `AUDIT.FIX` close with a validated,
reviewed, scoped local commit series; never push. `references/review.md` owns
approval; `references/commit.md` owns the guarantee that what is committed is
what was approved. Invariants: confirm the baseline and the paths this task
owns before work (proportional to the change, not a stored document); commit
only this task's approved, validated content; integrated independent review
that distributes over the delivery — stable parts reviewed during
development, possibly by several non-author reviewers working in parallel, and
the final approval reusing the valid reviews to cover the assembled result —
which may start on the stable change set while the final checks still
run and approves only when the required checks are complete, with no
per-microtask reviews and no reviewer cascades; observed runtime proof when the
change touches a live surface; follow-up fixes are new commits, never amend,
reset, rebase, or rewrite.

An audit may legitimately close with no commits: a `AUDIT.FIX` run without
confirmed defects ends without artificial repairs or an empty commit, and a
partial close reports coverage and pendings without fabricating approval.
Independently finished, approved units may still be committed while the rest is
preserved.

## No-write closure and final audit

In no-write modes (`RESEARCH.DEEP`, `REVIEW`, `BUG.INV`, `BRAIN`), the
done gate is strictly the mode deliverable; delivery review and commit series do
not apply. `BRAIN` has no implementation or commit stage, its conversation
never closes by gate or transitions to another mode, and it never delegates
work to subagents or other models (`references/brain.md`).

Before the final response in write delivery modes, report: delegated work
integrated, deterministic validation run, approved review with zero blockers
and runtime proof when triggered, local commit series closed without push, and
remaining risks. Never declare success with an open required gate.

## Limitations

Mode permissions in this skill are a behavioral contract; they do not configure
the application sandbox, tool permissions, or approval prompts. Technical
enforcement belongs to the host application settings. `BRAIN` permanence is
behavioral and host-dependent: when a resume or compaction loses the
conversation context, the text rule cannot recover the destination.

If the host application does not expose a required native capability (for
example, native subagents or an independent review context), report the
limitation to the user and continue with the capabilities that exist. Do not
substitute an external server, bridge, or daemon, and do not simulate support.

## References

Open only when the mode or a gate requires it:

- `references/modes.md` — per-mode operating notes
- `references/size.md` — file-size and modularity policy for touched code
- `references/delegation.md` — practical subagent guidance and the progress checklist
- `references/review.md` — validation, evidence, severity, independent review, and the repair loop
- `references/commit.md` — delivery commit gate and `COMMIT` worktree organization
- `references/research.md` — `RESEARCH.DEEP` sources and output
- `references/brain.md` — `BRAIN` permanence, judgment, permissions, prompts, and host limits
