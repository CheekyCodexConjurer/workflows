# Subagent Guidance

The rules live in `SKILL.md`: use subagents freely in any stage, permissions
come from the active mode, two protections (no duplicated work, no conflicting
edits), and compact communication. This reference is the practical guide.

## When to delegate

- The work is material and bounded: investigation, research, implementation,
  testing, or review that can run on its own.
- The task splits context: a subagent can read a large area and return only
  what matters.
- Independent parts can advance in parallel: separate investigations, separate
  components, separate checks.
- A fresh, independent reviewer is needed for a material code delivery — open
  that context when the review is needed; no reviewer slot has to be reserved
  or kept idle during the work.

Work directly when the task is small, cohesive, or when writing the request
would take longer than doing the work.

## Requests

A request states the objective, the scope (files or area), the applicable
permission (especially whether writing is allowed), the relevant constraints,
and the expected result.

For multi-front work, also say how the work is split, whether to wait for all
fronts before continuing, and which compact summary each returns. A return
states the result, changed files, validation, and blockers — never the whole
history, raw logs, or file dumps.

Example request:

> With writing allowed, investigate X in these files and fix Y if you find the
> cause. Run the related tests. Return a summary, changed files, test results,
> and any blocker.

## Parallelism

Parallelize aggressively when the parts are independent. Writing in parallel is
fine when paths do not overlap; when they must overlap, serialize those edits
or split ownership explicitly. A one-line scope statement in the request is
enough; no tracking system is needed.

Before reassigning a write whose executor went silent, confirm that it finished
or was interrupted by the native mechanism; lost contact is not proof that it
stopped. Never let two writers hold the same area with unknown state.

For structural questions, answer directly with CodeGraph instead of delegating
a file-reading exploration; when a subagent must explore, tell it to use
CodeGraph first.

## Progress checklist

Keep one short, visible checklist per task when it helps the user follow along.
Update it only on material progress, not on every internal event, and keep
numbering stable when adding subtasks. Mark `✓` only after checking evidence,
`◌` for in-progress, and no symbol for pending. The checklist is for the user;
it does not govern subagent architecture.

Example:

```text
Andamento
1. Preparar os dados ✓
  1.1 Conferir histórico e cache ✓
  1.2 Corrigir o calendário ◌
2. Atualizar a base
3. Validar o Live
```
