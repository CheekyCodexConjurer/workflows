# Validation and Independent Review

## Before a change

- State the failure signature, the affected behavior, and the smallest
  meaningful check.
- Apply the correction adequacy rule: a sufficient and sustainable fix of the
  proven root cause, bounded by the approved blast radius, instead of a minimal
  patch.
- Read the relevant path directly and collect the required evidence.
- Record the claim map, allowed paths, invariants, risks, and validation.

## During delivery

- Run targeted deterministic validation first; broaden to integrated
  regression as the blast radius requires.
- Prefer fast local CLI cleanup and formatting (`ruff check --fix` /
  `ruff format` for Python, `biome check --write` for JS/TS) before full test
  batteries when available; continue without blocking if not installed.
- Prefer `ast-grep` (`sg`) for repetitive multi-file AST transformations.
- Inspect the integrated diff, including unintended paths and generated files.

## Frozen target

Before independent review, freeze the target and record:

- Baseline: base commit, branch, upstream.
- Content status relative to HEAD for the owned paths (`M`, `A`, `D`),
  independent of staging.
- Integrated diff against HEAD and per-file SHA256 hashes for owned paths.
- Deterministic validation evidence (exact commands and outputs).
- Raw working-tree state captured as observational evidence, outside the
  digest.

The identity is content-sensitive and staging-invariant: placing files in the
index must not change it, and a timestamp-only identifier is never acceptable.
Any concurrent content edit invalidates the target and requires a new freeze
and revalidation.

## Operational proof

Collect bounded operational proof on the exact frozen target whenever the
change touches:

1. A live process, service, or daemon (startup, lifecycle, readiness).
2. Persistence or migration (schemas, transactions, locks, integrity).
3. Concurrency or exactly-once semantics.
4. Routing between providers or models.
5. External integration (external APIs, protocols, managed subprocesses).
6. Behavior sensitive to realistic data volume or resource scale.
7. A web UI or browser route (automated local browser verification with a
   screenshot artifact and console error check, run by the executor to spare
   the main agent's context).

Pure static utilities without active servers or UI do not trigger operational
proof. The proof must be observed runtime evidence, never static configuration
inspection or assumptions. If the required proof is unavailable, unsafe,
unauthorized, or not representative of the real scale: never invent evidence,
never assume a pass, and keep the verdict `BLOCKED` until the evidence exists
or the user explicitly approves a documented scope change or limitation.

## Independent review

The reviewer must be a non-author in a clean, read-only context. The reviewer
reconstructs the original requirements and the claim map, then evaluates the
frozen target and the observed operational proof across five pillars:

1. Requirements and completeness.
2. Primary, alternate, and historical compatibility paths.
3. Negative cases, failure handling, concurrency, and security.
4. Test strength, operational proof, and resistance to static-only false
   greens.
5. Integration, invariants, backcompat, and scope (no unrequested cosmetic
   refactors, unnecessary dependencies, or out-of-scope changes).

A single integrated reviewer per frozen target does not prohibit useful
intermediate independent sharding of deterministic checks or partial audits.

## Severity and verdict

- `P0` (crash, broken build, data loss or corruption, critical security flaw,
  total unavailability) — blocker.
- `P1` (agreed requirement missing, severe regression without a viable
  alternate path) — blocker.
- `P2` (measurable logic defect, proven contract violation, common edge case
  with deterministic failure; in a web UI, structural layout breaks or proven
  console errors) — blocker.
- `P3` (cosmetic inconsistency, optional refactor opportunity) — advisory.
- `P4` (style preference, naming, formatting) — advisory.

`BLOCKED` is emitted only for a proven P0, P1, or P2 defect with observed
evidence, reproduction steps, and a failing deterministic test. With green
deterministic validation and zero P0-P2 blockers, the verdict is `APPROVED`;
P3/P4 advisories are recorded as notes and never force repair cycles. Review
runs single-turn per frozen target: no subjective reply loops.

## Repair policy (when blocked)

- Consolidate all blockers into one repair batch on the same executor.
- Require a new distinct testable hypothesis, the expected discriminating
  observation, the observed delta, and the next decision. Record them in a
  local debug ledger (for example `.scratchpad/debug_ledger.md`).
- A falsified hypothesis or narrowed possibilities count as useful information
  even if the symptom remains. An identical no-information retry is forbidden
  and requires a different diagnostic direction or replanning.
- Stop and fail closed only on a genuine authority, access, or user-decision
  block, or when no safe actionable path exists. Never use a fixed numerical
  retry limit or disguised counters.
- After repairs: rerun deterministic validation, produce a new frozen target,
  and run a closure review focused on the corrected blockers and the affected
  blast radius while revalidating the full target identity.

## Commit gate

Local delivery commit is authorized only when:

1. The review verdict is `APPROVED` with zero blockers.
2. The exact target identity is verified immediately before staging.
3. Staging contains exactly the approved owned path set.
4. Immediately before commit, the recomputed identity equals the approved
   target, the staged path set matches the approved set, and every staged blob
   equals the approved content after Git normalization.
5. Every required job is consumed and every executor and reviewer is closed.

Follow-up fixes are new commits: no amend, reset, rebase, or rewrite; never
push.

## Final audit

Before the final response in write modes, report: every required job consumed
and every executor closed, deterministic validation run, exact frozen target,
approved review with zero blockers and operational proof when triggered,
repaired findings revalidated, local commit series closed without push, and
remaining risks. Never declare success with an open required gate.
