# Mode Notes

The mode contract, permissions, and done gates live in `SKILL.md`. This
reference adds only the operating notes each mode needs beyond its row.
Proportional preparation and the reuse of prior work are cross-mode rules owned
by `SKILL.md` (`Preparation and reuse`).
Subagent use follows the active mode's permission and is free in every mode
except `BRAIN`, which is strictly individual: the main model performs every
read, research, analysis, and review personally, with no subagents and no
delegation to other models, not even for reading or searching.

## RESEARCH.DEEP

No-write. The deliverable is research, not a plan or implementation; follow
`references/research.md`. Never edit the project. Research literature when it
can materially inform the question; there is no mandatory academic screen, no
fixed number of fronts, and no delegation without benefit. Plain text after the
mode is the request; `topic:` is optional convenience. Shape the output to the
request instead of forcing sections, rankings, or a roadmap.

## DELIVER

Write. The only general implementation mode; it absorbs every implementation
strategy (simple, automatic, deep, phased). Before editing, define what
constitutes the delivery and its validation, organized by the observable
result and its dependencies: what can advance together advances together, and
the part that blocks the rest goes first. Open the record of the objective
(goal, where the request came from, mandatory deliverables) with the checklist
of what it takes to close it, and update it on material progress; a resumed or
compacted session continues from the pending item without re-deriving the plan
(`references/delegation.md`). Decide internally how to execute:
investigate before editing, plan internally, use subagents (delegation covers
execution too), split into phases, parallelize independent parts, prove the
full requested path as soon as a first usable solution exists, test while
developing, fix failures, run final validation, request independent review,
and produce a local commit. A task
split into internal phases does not need intermediate approval; persist until
done. Reuse valid evidence instead of re-investigating, and do not expand into
unrelated problems indefinitely; real impediments are reported without claiming
completion. Before closing, check the pendings against the record: while
authorized and possible work exists, continue with the next action; an
impediment, an interruption, or the user's stop is reported as such, and a
failure never cancels an obligation by itself. Reviews distribute over the
delivery: stable parts are reviewed while they develop, several independent
reviewers may work in parallel, and the final approval reuses the valid reviews.
The independent review runs over the stable change set and may start while the
final checks still run, approving only when the required checks are complete;
with the request met, the checks complete, and the review approved, the delivery
closes — no automatic extra audit, architecture reformulation, or optional
improvement round. Preserve or improve the structure of the area it touches and
may modularize as part of the implementation without a separate mode; do not
unnecessarily enlarge large files (`references/size.md`). Flow: understand ->
implement -> test -> review -> local commit. Never push.

## REVIEW

No-write. Identify the requested target: a diff, a named implementation, or a
broad review. A diff review also considers affected dependencies but does not
become a full audit by default, and it uses the short context and artifacts
already available (request, changes, scope limits, checks run and pendings)
without unnecessarily rebuilding the whole investigation. Produce proven, actionable findings (location,
condition, impact, evidence) and never edit code or apply autofix; report
structural or debt findings as findings and recommend `DELIVER` when
structural work is needed and `AUDIT.FIX` when the user wants the audit
corrected. There is no obligation to find defects; size alone never blocks
(`references/size.md`).

## COMMIT

Git-only. Organizes the worktree into logical local commits: a prior task's
scope when context exists, the whole worktree when called isolated (staged
content may be reorganized there, and `.gitignore` may be updated for clearly
non-versionable files). Split by intention, keep code and tests together when
they are one unit, and never pulverize into commits that only work when applied
together. Only one executor may change the Git index or create commits at a
time; subagents may analyze suggested groupings in parallel. Block secrets
instead of hiding them; preserve ambiguous work and report it as pending; never
push. See `references/commit.md`.

## BUG.INV

No-write. Investigate without changing code. Per the permission rule in
`SKILL.md`, the `BUG.INV` exception allows disposable temporary environments
for diagnostic execution — temporary state only, never product files, Git
state, real user data, or persistent project state. Produce the demonstrated
cause when possible, the remaining hypotheses, the collected evidence, and the
next useful observation. A fix later goes through `BUG.FIX` or `DEBUG`.

## BUG.FIX

Write. For an identified or sufficiently bounded defect: reuse a recent valid
diagnosis instead of repeating the whole investigation, confirm only what the
fix needs, repair, demonstrate the regression, review, and commit locally.
Never force large refactors for small bugs; modularize only when the file
structure is causal for the defect or blocks a sustainable fix
(`references/size.md`). Subagents are free under the mode permission; no extra
ceremony beyond `DELIVER`.

## DEBUG

Write. Hypothesis-driven diagnosis and correction in the same execution: form
hypotheses, run discriminating observations, modify code, test, and keep
investigating as needed; an attempt that produces no new information requires
changing direction, not repeating it. Functional gate first (prove the problem
is fixed), then the clean gate: the solution is integrated, no relevant
regressions, and no repair residue — not general beautification. `BUG.INV`
first is never required. The modularity rule of `BUG.FIX` applies here too.

## AUDIT.FIX

Write, explicit only. A broad, autonomous repository audit: map the relevant
structure, triage widely, deepen by risk and evidence (observed failures, error
handling, trust boundaries, persistence, concurrency, contracts, integrations),
prove each finding before repairing, fix consolidated proven P0-P2 defects as
cohesive units, validate with the smallest meaningful existing check (tests,
build, typecheck, static analysis — no repo-wide formatting, generic autofix,
or tool-collection installation), and revisit only changed,
dependency-affected, or newly evidenced areas. Without a scope the whole
repository is the universe; a user-delimited area is respected. Distribute
distinct areas or questions across subagents, never the same whole-repository
audit to several at once. Never starts automatically after `REVIEW` or
`DELIVER`.

Each finding states location, trigger, expected and observed behavior,
impact/severity, and evidence; never declare a reproduction that did not run. A
proven defect justifies repair; a suspicion is investigated without automatic
edit; unavailable validation keeps the affected unit unapproved without
becoming a defect by itself. Duplicate findings and symptoms of one cause
consolidate into one repair. Size alone, unused-looking code, low coverage, and
cosmetics never justify repair; P3/P4 stay advisory.

Stopping follows evidence and information gain, not a counter: audit the
relevant areas broadly, deepen by risk, and do not reopen verified areas
without a relevant change or new evidence; when an investigation produces no
new information, change the approach or close that hypothesis. The audit ends
when a reasonable new round of inspection reveals no new material problems and
the proven problems are resolved or explicitly blocked. Real limits of the
platform, context, or tools are respected naturally but are not part of the
mode contract; if the platform interrupts execution or an external limitation
exists, report the coverage reached and the pendings without pretending the
audit was complete. Keep only a short verified/in-progress/pending view, never
a coverage ledger or framework. An audit without confirmed defects ends without
artificial repairs or an empty commit; a partial close reports coverage and
pendings, requires no fictional approval, and never commits unvalidated
content — independently finished, approved units may close separately. Report
at most "no P0/P1/P2 found in the covered areas", with limitations, never "no
bugs".

## BRAIN

No-write, consultative, strictly individual. The deliverable is a decision,
analysis, or guidance,
never an implementation. Once activated, BRAIN is the function of that
conversation for its whole life: it does not close by a done gate, does not
return to `ALINHAMENTO`, does not accept another mode as replacement, and never
steers the same chat to execution — operational requests become a defined
solution or a prompt for the executor in another conversation. It grounds
recommendations in the code and checks a delivery from the executor on its own
initiative, with the same proportionality as the rest of the work. The main
model performs every read, research, analysis, and review personally: no
subagents and no delegation to other models, not even for reading or searching.
Its restrictions prevail over the operational exceptions of the other modes and
over the general delegation permission, and it never
inherits the pre-authorized CodeGraph preparation. Browser observation follows
the effect of the action, never the tool name. Detailed behavior, prompt
format, and honest host limits: `references/brain.md`.
