# Validation and Independent Review

## Validation

- Before editing: state the failure signature, the affected behavior, and the
  smallest meaningful check; record the claim map, allowed paths, invariants,
  risks, and validation.
- During delivery: run targeted deterministic validation first, then broaden to
  integrated regression as the blast radius requires. Prefer fast local CLI
  cleanup and formatting (`ruff check --fix` / `ruff format` for Python,
  `biome check --write` for JS/TS) and `ast-grep` for repetitive multi-file AST
  transforms when available; continue without blocking if not installed.
- Inspect the integrated diff, including unintended paths and generated files.
- Reuse valid evidence while its inputs, relevant code, configuration, and
  environment remain applicable; a change that invalidates it requires new
  validation. Do not re-run whole suites by ritual, and never present stale or
  invalidated evidence as current proof.

## Independent review

Material code delivery gets one integrated independent review at the end:

- The author is never the only reviewer. Open a fresh non-author subagent or an
  equivalent clean context when the review is needed; no reviewer slot has to
  be reserved or kept idle during the work.
- Review the stable integrated diff. If anything changes after review, the
  change needs re-validation before commit.
- No per-microtask reviews and no reviewer-reviewing-the-reviewer cascades.
- The reviewer checks the five pillars: requirements and completeness; primary,
  alternate, and historical compatibility paths; negative cases, failure
  handling, concurrency, and security; test strength and resistance to
  static-only false greens; integration, invariants, backcompat, and scope.
- The reviewer tries to refute each blocking finding before it blocks, and
  states the scope and limits of its evidence.

## Runtime proof

When the change touches a live service or process, persistence or migration,
concurrency, routing, external integration, realistic data volume, or a web UI
route, collect observed runtime evidence on the reviewed diff: health or
readiness latency, persistent state, or a local browser check with a screenshot
artifact. Static inspection and green unit tests alone are not proof. If the
proof is unavailable or unsafe, never invent it: the affected unit stays
unapproved until the evidence exists or the user explicitly accepts the
limitation.

## Severity and verdict

- `P0` data loss or corruption, critical security flaw, total unavailability, or
  a product that cannot run at all — blocks.
- `P1` agreed requirement missing, severe regression without a viable
  alternative, or a crash or defect with broad reach — blocks.
- `P2` measurable logic defect, proven contract violation, common edge case
  with deterministic failure, or a localized defect with a clear workaround —
  blocks.
- `P3` cosmetic inconsistency or optional refactor — advisory.
- `P4` style preference, naming, formatting — advisory.

Calibrate by real impact, reach, and conditions: a localized crash is not
automatically the same P0 as data loss or total unavailability. File size alone
never blocks: excessive growth or mixed responsibilities are findings, and only
concrete structural impact, unsafe maintenance, or a clear responsibility
violation blocks under the normal severity rules (`references/size.md`).

A P0-P2 defect can be sustained by a reproduction, a failing test, or an
unambiguous static demonstration of the code or contract path; a failing test
is not required in every case. State the nature and the limits of the evidence
— suspicion never becomes a defect through model confidence. Required
validation that is unavailable never becomes a P0-P2 defect by itself: the
affected unit stays unapproved until the evidence exists or the user explicitly
accepts the limitation, and it is reported as unvalidated.

`APPROVED` requires green validation and zero proven P0-P2 blockers; `BLOCKED`
requires a proven P0-P2 defect with observed evidence. P3/P4 are recorded as
notes and never force repair cycles. One review round per delivery, with the
repair loop re-reviewing only the corrected delta; no subjective reply loops. A legitimately partial or blocked close is not a
blocking finding by itself: review the units actually delivered, report the
unvalidated or pending ones as such, and never fabricate approval for them.

## Repair loop

- Fix the blockers in a new pass — the same agent or another capable one.
- Re-run deterministic validation and re-review the corrected delta.
- Never repeat an identical failed attempt without new information: a falsified
  hypothesis still counts as information, so use it to change direction. Stop
  and fail closed only on a genuine authority, access, or user-decision block,
  or when no safe path exists.

## Commit

The delivery commit gate lives in `references/commit.md`: commit only approved
content, follow-up fixes are new commits, and never amend, reset, rebase, or
push.
