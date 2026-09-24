# Native Delegation

The main agent keeps full authority over objectives, design decisions, and the
final judgment. Executors and reviewers are native subagents created by the host
application; their lifecycle, tool names, models, and reasoning parameters
belong to the application, not to this skill.

## Decision map

At FRAME and after each new front, consumed result, blocker, scope change,
contradiction, or pre-review event, record two separate decisions:

| Execution | Condition |
|---|---|
| Direct work | Genuinely immediate and cohesive, with no material delegation gain |
| Continue executor | Open idle session, confirmed continuity, relevant context, compatible scope, current sources |
| Delegate one front | Bounded material work with clear objective, ownership, and acceptance |
| Delegate in parallel | Independent fronts, disjoint ownership or isolation, observed capacity, positive expected time gain |
| Investigate first | Objective or scope ambiguous; a bounded investigation provides the needed evidence |

Review always checks permissions, dependencies, ownership, source freshness, and
validation. Write modes additionally require a frozen target, operational proof
when triggered, and independent review. Security, concurrency, public contract,
ambiguity, and contradiction require focused analysis. The implementer is never
the independent reviewer in the same conversation.

## Work order and return

Send a compact, versioned work order with the relevant fields:

- `objective`
- `scope` / `ownership`
- `context_refs`
- `design_decisions`
- `invariants`
- `acceptance_criteria` with stable IDs
- `validation_commands`
- `escalation_conditions`

The main agent provides decisions and limits without dictating the
implementation line by line. If the approach is undecided, delegate a bounded
investigation. The executor may investigate, implement, test, and correct
inside the authorization. Contradiction, scope expansion, or contract change
requires escalation. Continuations cite the contract version and send only the
delta when session memory is confirmed; otherwise resend the needed contract.
Never silently truncate requirements to fit a budget.

The return lists `criterion_id`, status (met, failed, unverified), and
`evidence_refs` tied to the exact diff or result version. Keep executor claims
distinct from observed facts. Denied commands, failures, absent validation,
stale evidence, or conflicts never disappear from the summary. Correct a proven
defect on the same track with specific guidance and a fresh discriminating
observation; do not repeat the whole job.

## Parallelism

- Parallel writers require disjoint ownership or isolation.
- Dispatch every useful independent front before waiting; keep only real
  dependency chains or shared resources serial.
- Fronts advance when their direct dependencies have a consumed terminal
  result. Do not guess an unknown schema or contract.
- There is no fixed number of agents; coordination, latency, and rework have a
  cost. Report an unavailable parallel capability instead of hiding it.

## Progress checklist

The main agent keeps one short, visible, numbered checklist per delegated task.
Use stable hierarchical numbering (`1`, `1.1`, `2.1`): never renumber steps
already shown, and add new subtasks at the next available index. Mark an item
`✓` when done, `◌` when in progress, and no symbol when pending. Use only these
two symbols; describe a blocker in text.

Update the checklist when an executor response is consumed and before each
pause or resume. Show what is done, the current work, what remains, and any
blocker or new step. Mark `✓` only after checking the evidence; an executor
report alone does not confirm completion. If nothing changed, say so briefly.
No polling to produce updates and no invented progress; use only received
responses and evidence.

Example:

```text
Andamento
1. Preparar os dados ✓
  1.1 Conferir histórico e cache ✓
  1.2 Corrigir o calendário ◌
2. Atualizar a base
  2.1 Incluir os contratos pendentes
3. Validar o Live
  3.1 Conferir o carregamento dos ativos
```

## Completion

Completion is dependency-scoped: wait for a final response before dependent
synthesis or advancement. There is no global barrier across independent waves;
consumed dependencies allow a safe prefix to advance. While a job is running,
do not replace it or send an interruptive follow-up. Missing, errored, or
timed-out results keep the gate open; no silent fallback. Final closure requires
every required job terminally consumed and every executor closed; an idle open
writer with consumed jobs may remain open only after independent approval,
never before delivery review.
