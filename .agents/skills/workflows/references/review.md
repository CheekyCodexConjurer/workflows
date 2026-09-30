# Validation and Independent Review

## Validation

- Before editing: state the failure signature, the affected behavior, and the
  smallest meaningful check. Depth is proportional to the change: a small,
  well-understood task needs only that; a broad or cross-cutting change also
  maps the affected paths, invariants, and risks. This is working context, not
  a mandatory document.
- When one uncertainty could invalidate the solution, resolve it — or
  demonstrate the corresponding behavior — early, before expanding the
  implementation; for an already understood task this is not an extra stage.
- As soon as a first usable version of the solution exists, prove the full
  path the request needs end to end — under the mode's permissions — before
  expanding or polishing details: a completed intermediate step is not proof
  that the requested behavior works. That result stays valid as evidence while
  its inputs are applicable.
- During delivery: start with the checks that demonstrate the requested
  behavior and directly related breakage, then broaden to integrated regression
  as the blast radius requires. Repeat or extend tests when a change, a
  failure, an affected dependency, or a concrete doubt justifies it — never run
  every suite by ritual. Prefer fast local CLI cleanup and formatting
  (`ruff check --fix` / `ruff format` for Python, `biome check --write` for
  JS/TS) and `ast-grep` for repetitive multi-file AST transforms when
  available; continue without blocking if not installed.
- Before attributing a failure to the project, rule out the session's own
  settings: run the check in an adequate, controlled environment — expected
  tool and version, deliberate configuration — when the ambient one could
  differ, and fix the environment instead of reporting a defect.
- Never add tests only to mirror the implementation, demand phrases, or inflate
  the number of checks.
- Inspect the integrated diff, including unintended paths and generated files.
- Reuse valid evidence while its inputs, relevant code, configuration, and
  environment remain applicable; a change that invalidates it requires new
  validation, and stale or invalidated evidence is never presented as current
  proof.
- Executor and reviewer share the same results when they correspond to the
  code, configuration, and environment examined; independence requires the
  reviewer's own judgment over the implementation and the evidence, not
  repeating every command. The reviewer states which results were available and
  which were pending in the run examined.

## Independent review

Material code delivery gets integrated independent review: the delivery as a
whole is covered, and relevant parts already stable are reviewed while they
are being developed — reviews happen during the work, not only at the end:

- The author is never the only reviewer. Open a fresh non-author subagent or an
  equivalent clean context when the review is needed; no reviewer slot has to
  be reserved or kept idle during the work.
- Reviews distribute over the delivery: one delivery may have several
  independent non-author reviewers working in parallel, divided by area, risk,
  and the relations between the parts, and a part is reviewed as soon as it is
  stable — the review of one part continues while other parts are still being
  implemented. The number of reviewers follows useful opportunities and the
  host's real capacity, never a fixed count; a native call that opens a single
  reviewer is a tool, not an obligation to concentrate the whole review in it.
- The review runs over the stable change set and may start while the final
  checks still run: the reviewer is told which results are already available
  and which are pending, and approval happens only when the required checks are
  complete and no blocking finding remains. Author and reviewer avoid running
  the same heavy checks at the same time or competing for the same resources;
  if no useful independent work exists while the reviewer works, waiting
  normally is fine — do not invent activities to fill the wait. The same
  applies when only the remaining required dependency is pending.
- The reviewer receives the context the author already has, as a short summary
  over existing information and artifacts: the original request and the
  completion criteria; the changes and files involved; the scope limits and
  work owned by other agents; and the checks run, their results, and the
  pendings. Never a mandatory form, parallel report, or tracking system. The
  reviewer examines the implementation and checks the evidence on its own,
  without unnecessarily rebuilding the whole investigation.
- If the implementation changes during the review, the change is reported and
  only the affected validation and review are updated, covering the changed
  part and its consequences; an earlier version is never treated as approved
  for the new one.
- No per-microtask reviews and no reviewer-reviewing-the-reviewer cascades.
- Final approval covers the assembled result and reuses the valid reviews: it
  joins the part reviews, confirms the connections between the parts and the
  changes made after each review, and requires the necessary checks complete
  and zero proven P0-P2 blockers — without a single reviewer repeating
  coverage another valid review already provides.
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

There is no "approved with reservations" that softens a blocking finding: a
proven P0-P2 blocks approval and goes through the repair loop, while P3/P4 stay
notes. `APPROVED` requires green validation and zero proven P0-P2 blockers;
`BLOCKED` requires a proven P0-P2 defect with observed evidence. P3/P4 never
force repair cycles. A valid review is not repeated without a concrete change;
the repair loop re-reviews only the corrected delta; no subjective reply loops.
A legitimately partial or blocked close is not a blocking finding by itself:
review the units actually delivered, report the unvalidated or pending ones as
such, and never fabricate approval for them.

When the request is met, the required checks are complete, and the review is
approved, the delivery closes. P3/P4 observations do not reopen it, and no
further audit, architecture reformulation, or optional improvement round starts
automatically.

## Repair loop

- Fix the blockers in a new pass — the same agent or another capable one.
- Validate the fix and its consequences, and get independent review of the
  changed part; reuse the reviewer and the previous context when available,
  preserving the validity of everything the fix did not affect.
- Never repeat an identical failed attempt without new information: a falsified
  hypothesis still counts as information, so use it to change direction. Stop
  and fail closed only on a genuine authority, access, or user-decision block,
  or when no safe path exists.

## Commit

The delivery commit gate lives in `references/commit.md`: commit only approved
content, follow-up fixes are new commits, and never amend, reset, rebase, or
push.
