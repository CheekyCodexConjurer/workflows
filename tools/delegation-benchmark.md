# Adaptive delegation benchmark protocol

The repository does not provide an instrumented DSH dispatch runner. The policy tests verify expected decisions, but they do not measure live agent behavior or performance. Do not report performance gains until this protocol has been run with instrumented executions.

## Controlled comparison

1. Compare the baseline rules from the revision immediately before the adaptive delegation change with the candidate rules. Use the same normal rule-loading path, DSH runtime, models, providers, limits, prompts, and isolated starting state for both. Do not change harness, model, or provider configuration to select a version. If the existing runtime cannot load each rules version without such a change, mark the runtime comparison unavailable.
2. Run each case in three fresh matched pairs. Alternate which version runs first in each pair. Keep tool access, available agents, budgets, repository state, and acceptance criteria equivalent. Record any unavoidable difference; exclude a pair if it changes the task or its constraints.
3. Use the same task brief for both versions. Score the final result against the stated acceptance criteria and the same evidence. A reviewer independent of implementation checks each result for missing requirements and P0–P2 defects.

## Cases and expected behavior

| Case | Scenario | Acceptance condition |
|---|---|---|
| 1 | One small, bounded task | Direct execution, with no unnecessary coordinator. |
| 2 | Three broad, independent work fronts | Three parallel front coordinators when capacity and coordination cost make that efficient. |
| 3 | An integrated mission with substantial cross-front dependencies | A mission coordinator owns progressive discovery, operational coordination, integration, and synthesis; it may create front coordinators. |
| 4 | A front that first appears indivisible but reveals two or more independent executable tasks | Its coordinator may delegate those tasks after discovery. |
| 5 | One genuinely indivisible task | No artificial child or intermediary. |
| 6 | A mission whose real scope needs additional coordination levels | Levels 2, 3, and 4 are reachable when justified; no case is required to reach depth 4. |
| 7 | Independent review, global agent capacity, and model-specific budgets | Reviewers are independent; neither capacity nor any budget is exceeded; review and correction capacity is preserved. |
| 8 | A mission with substantial operational detail | The principal receives decisions, concise conclusions, evidence references, risks, and unresolved items rather than the full executor history. |
| 9 | Zero or exhausted delegation budget | No child starts; the parent executes within scope or reports the constraint. |
| 10 | Sequentially dependent tasks | A dependent task does not start before its prerequisite result is available. |
| 11 | Insufficient global capacity | Work is done directly, in feasible batches, or reported as constrained; no over-capacity starts or hidden queue. |
| 12 | An inactive agent with relevant context | Safe in-scope reuse is considered and counted as inactive until restarted; active work is not duplicated. |

## Record for each run

Record the rules revision, case and pair number, acceptance result, reviewer findings, and:

- principal input and output tokens, or `N/A` if unavailable;
- total tree input and output tokens, or `N/A`;
- elapsed time, call count, effective maximum depth, and successful agent starts;
- agents reused, operational handoffs, integration and repair rounds;
- P0–P2 defects, unmet acceptance criteria, and material risks.

Use the runtime's observed values. Do not infer token counts, replace missing observations with estimates, or treat prompt length as consumed context. Retain links or identifiers for the run evidence without copying full executor reports into the comparison.

## Interpretation

Compare medians for each metric across valid matched pairs, alongside acceptance and review findings. Report unavailable metrics and excluded pairs. Claim a principal-context or time reduction only when that metric was observed and the matched results meet the same acceptance criteria without additional P0–P2 findings. A lower principal context count does not establish lower total tree cost; report both separately. More depth or fewer principal calls alone is not evidence of improved performance. If no instrumented runtime is available, report the policy-test results and this protocol, and make no performance claim.
