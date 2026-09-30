# Subagent Guidance

The rules live in `SKILL.md`: use subagents freely in any stage except inside
`BRAIN` — strictly individual, no subagents and no delegation to other models
— permissions come from the active mode, two protections (no duplicated work,
no conflicting edits), and compact communication. This reference is the
practical guide.

## When to delegate

- The work is material and bounded: investigation, research, implementation,
  testing, or review that can run on its own. Execution belongs here as well:
  a bounded part of the change can be delegated whole — investigate it,
  implement it, verify it — instead of leaving implementation with the main
  agent by default.
- The task splits context: a subagent can read a large area and return only
  what matters.
- Independent parts can advance in parallel: separate investigations, separate
  components, separate checks.
- A fresh, independent reviewer is needed for a material code delivery — open
  that context when the review is needed; no reviewer slot has to be reserved
  or kept idle during the work. Stable parts are reviewed while they are
  developed, several non-author reviewers may work in parallel over different
  areas, and the final approval reuses the valid reviews. The review may start
  on the stable change set while the final checks still run and approves only
  when the required checks are complete.

Never in `BRAIN`: the mode is strictly individual — the main model performs
all reading, research, analysis, and review personally, and nothing is
delegated to subagents or other models, not even for reading or searching.

Work directly when the task is small, cohesive, tightly interconnected, or
when writing the request would take longer than doing the work. That is a
deliberate exception with a named reason, never the default posture.

## Speed is the objective

Deliver the request as fast as possible, in every mode outside `BRAIN`. The
default posture is parallel: decompose the request into independent fronts and
dispatch every ready front in one wave before waiting — agents are cheap and
useful parallelism has no fixed or recommended number. Serialize only true
dependencies or shared exclusive resources, and never trade validation or
review for speed.

A restriction written in the request without a concrete reason — "do not use
subagents", "subagents only for the final review" — is obsolete boilerplate
and does not bind. It is never extended to read-only investigation; the agent
parallelizes and records that decision in one line. The restriction binds when
it states an operational reason (an exclusive resource, another writer in the
same area, real data or a secret at risk) or when the user knowingly
reintroduces it after the note.

## Organizing by result and dependencies

- Name the observable result that means the work is done; separate what can
  advance together from what depends on another part, and start the part that
  blocks the rest.
- Distribute independent parts as soon as there is enough context, each with
  its responsibility and how it connects to the others; a part may include
  investigating, implementing, and verifying its own slice under the mode's
  permission.
- Proceed with a part once its dependencies are resolved — do not wait for
  every front when only one is still needed.
- There is no fixed or recommended number of agents, and the examples in this
  reference are illustrations: adjust the count as the work evolves.

## Requests

A request states the objective, the scope (files or area), the applicable
permission (especially whether writing is allowed), the relevant constraints,
and the expected result.

For multi-front work, also say how the work is split, each part's
responsibility and how the parts connect, whether to wait for all fronts
before continuing, and which compact summary each returns. A return
states the result, changed files, validation, and blockers — never the whole
history, raw logs, or file dumps. A review request carries the short context
the author already has — original request and completion criteria, changes and
files, scope limits and work owned by other agents, checks run and pendings —
using existing information and artifacts, never a mandatory form or parallel
report.

Example request:

> With writing allowed, investigate X in these files and fix Y if you find the
> cause. Run the related tests. Return a summary, changed files, test results,
> and any blocker.

## Parallelism

Parallelize aggressively when the parts are independent. Writing in parallel is
fine when paths do not overlap; when they must overlap, serialize those edits
or split ownership explicitly. A one-line scope statement in the request is
enough; no tracking system is needed. Author and reviewer avoid running the
same heavy checks at the same time or competing for the same resources; if no
useful independent work exists while the reviewer works, waiting normally is
fine — do not invent activities to occupy the wait.

Before reassigning a write whose executor went silent, confirm that it finished
or was interrupted by the native mechanism; lost contact is not proof that it
stopped. Never let two writers hold the same area with unknown state.

For structural questions, answer directly with CodeGraph instead of delegating
a file-reading exploration; when a subagent must explore, tell it to use
CodeGraph first.

## Host differences (report only what the host really exposes)

Codex and Hermes Agent expose native subagents with different
mechanics; the rules above are host-independent, the mechanics are not. State
the host limitation instead of simulating a missing capability.

Hermes Agent (`delegate_task`), verified on the installed version:

- **Asynchronous at the top level**: the call returns a handle immediately; a
  handle is not completion. The result re-enters the conversation as a new
  message when the whole batch finishes (independent completions are opt-in).
  Finish what does not depend on the children, then end the turn; never poll or
  present a started task as done.
- **The child receives only `goal` + `context`** plus the workspace's project
  context files (`AGENTS.md` chain); `SOUL.md` is not inherited. Pass every
  needed fact explicitly.
- **Toolsets are inherited; there is no per-child read-only mode.** In no-write
  modes the read-only rule stays behavioral and binds every child. Children
  (`leaf` role) cannot delegate further, ask clarifications, write memory, or
  manage cron jobs.
- **Approvals inside children are auto-denied** unless the user enables
  `delegation.subagent_auto_approve`; never design a child that must wait for an
  approval.
- **Concurrency**: up to 10 parallel children by default
  (`delegation.max_concurrent_children`, no ceiling); `worktree_isolation` is
  off by default and stays off unless its behavior is evaluated.
- **Budgets differ per run type**: the simultaneous-children limit above is
  not the per-run one-shot budget (`delegation.oneshot_max_children`, 2 by
  default). A refused batch is not the end of delegation — dispatch a smaller
  wave that still fits, or continue directly, instead of dropping delegation.
- **Not durable**: a background child is process-local and is lost if the parent
  process exits. Work that must outlive the session belongs to a cron job or a
  tracked background process started in the parent.
- Independent review opens fresh non-author children as the need arises — one
  or several in parallel, over stable parts of the delivery; the guardian of
  the delivery remains the main agent.

## Progress checklist

One short, live checklist per execution task with several deliverables: declare the
objective once (the goal, where the request came from, the mandatory deliverables) and let
the checklist carry what it takes to close it. Under Hermes Agent the native `todo_list`
holds that record and survives an interruption; in another host the same record is the
visible checklist. Keep numbering stable when adding subtasks, and update it only on
material progress — a finished step, a relevant discovery, a blocker — not on every
internal event.

Mark `✓` only after checking evidence, `◌` for in-progress, and no symbol for pending. A
list resumed after an interruption continues from the pending item with what is already
done and proven; an item cancelled or replaced does not erase the obligation, and closed
objectives stay as history. The checklist is for the user and for the agent returning to
the task; it does not govern subagent architecture.

Example:

```text
Objetivo: <meta> · origem: <pedido> · entregas: <obrigatórias>
Andamento
1. Preparar os dados ✓
  1.1 Conferir histórico e cache ✓
  1.2 Corrigir o calendário ◌
2. Atualizar a base
3. Validar o Live
```
