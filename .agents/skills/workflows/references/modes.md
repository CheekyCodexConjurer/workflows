# Mode Notes

The matrix (capabilities, change permission, done gate) lives in `SKILL.md`.
This reference adds only the operating notes a mode needs beyond its row. Load
the section for the active mode.

## Planning, research, and quality

- `PLAN.AUTO` — read-only. Prove the route and the next steps with the smallest
  sufficient inspection. Under structural uncertainty, recommend `P.DEEP` or
  `RESEARCH.DEEP` instead of guessing.
- `PLAN` — read-only. Deliver a plan backed by evidence: scope, steps, risks,
  validation, and open questions. No implementation.
- `P.DEEP` — read-only plus research. Produce a phase graph and a claim map,
  joining evidence for each material claim before proposing phases.
- `RESEARCH.DEEP` — no-edit. Follow `references/research.md`. Never implement,
  publish, or change configuration inside the mode.
- `REWORK` — no-edit. Deliver a rework roadmap backed by evidence: what to
  redesign, why incremental fixes degrade the architecture, and the bounded
  sequence. Never implement inside the mode.
- `TN.SKILL` — no-edit. Quality audit and roadmap. Profiles: observe (inspect
  and report proven obligations), verify (inspect a diff and block structural
  regression), audit (full no-edit review), enforce (at most one bounded
  opportunistic paydown unit when the paydown gate passes: touched or owned
  file, causal complexity rather than size alone, full file read before a
  split, behavior and public contracts preserved, one reversible unit, and
  targeted validation before and after). Classify findings as new debt,
  task-coupled debt, opportunistic debt, or strategic debt. Route structural
  work to `P.DEEP` or `IMPL.PHASE` instead of improvising inside the audit.
- `CONSULT` — strictly read-only. Collect the repository identity (remote,
  branch, short commit), the local unpushed state, the core dilemma, and the
  constraints; then deliver a single copy-pasteable markdown prompt for an
  external assistant, including the options in analysis and the requested
  response format. Do not execute the consultation itself.

## Write delivery modes

`IMPL.AUTO` and `DELIVER.AUTO` are identical aliases: automated end-to-end
delivery without intermediate approval prompts. `IMPL` validates the scoped
behavior. `IMPL.PHASE` validates each phase before the next and is the only
mode with explicit per-phase user gates. All of them run the delivery gate in
`references/review.md` and `references/commit.md`.

Autonomy inside write modes: local tests use disposable fixtures without
production access. Run them, fix failures caused by the change, and rerun the
affected tests without stopping to ask for approval at each step. Do not stop
after a partial draft or first pass; persist until the implementation is
running, tested, reviewed, and committed locally.

## Bug and repair modes

- `BUG.INV` — read-only, including read-only test execution and diagnostics.
  Prove the root cause with evidence-backed hypotheses before any production
  code change; never modify a code file.
- `BUG.FIX` — fix a proven defect, then prove the regression check passes
  before closing.
- `DEBUG` — functional gate first, then a clean gate. Prove the root cause
  before editing; refactor as part of the fix only when the structure is
  causal.
- `R.A.F.V` — repair batch revalidation. Strictly a separate manual mode
  triggered explicitly by the user, never run automatically after delivery and
  never expanded beyond the requested repair batch.

## Review and commit

- `REVIEW` — no-write. Deliver proven findings from a non-author, clean
  read-only context. Close immediately upon delivering the findings.
- `COMMIT` — git-only. Classify staged, unstaged, and untracked candidates;
  block without changing the index on secrets, generated, cache, or local
  candidates, reporting path, category, and suggested rule. Preserve existing
  staged content as an explicit first unit; never repartition it. Never alter
  `.gitignore`, never push, and never touch anything outside the Git index.
  See `references/commit.md`.
