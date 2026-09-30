# Commit Series

Use this reference for the delivery-commit gate of write modes and for
`COMMIT`. Commit a coherent, validated series rather than collapsing an
unrelated worktree into one commit. Only one executor changes the Git index or
creates commits at a time; subagents may analyze suggested groupings in
parallel.

## Delivery commit gate

Write modes (`DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX`) close with a validated,
reviewed, scoped local commit series; never push. `AUDIT.FIX` is explicitly
requested only, never run automatically after `REVIEW` or `DELIVER`.

- Confirm the baseline before work — the repository state (status, staged and
  unstaged diffs, untracked files, branch, any merge or rebase in progress) and
  which paths this task owns. Proportional: a quick look for a small, known
  scope; the full state for a broad or cross-cutting change. A check, not a
  stored record.
- The series contains only owned changes: never pre-existing, staged, or
  other-front changes. Block without changing the index on ambiguous overlap,
  secrets, or generated/cache/local/ignored candidates.
- The delivery gets integrated independent review — stable parts reviewed as
  they are developed, several reviewers in parallel when useful, the final
  approval reusing the valid reviews — and the review must yield an `APPROVED`
  verdict with zero blockers covering the committed content before the first
  commit (`references/review.md`).
- Commit only the approved content: immediately before committing, confirm the
  staged paths and content still match what the review approved. Follow-up
  fixes are new commits: no amend, reset, rebase, or rewrite; never push.
- Blocked reviews use the repair loop in `references/review.md`.
- An audit without confirmed defects ends without artificial repairs or an
  empty commit. A partial close reports coverage and pendings, requires no
  fictional approval, and commits only validated, approved content;
  independently finished, approved units may close separately while the rest is
  preserved.

## COMMIT

Git-only. `COMMIT` organizes the worktree into logical local commits and never
discards work. It stays on Git inspection, semantic diff understanding,
staging, and well-formed commits — no scripts, ledger, or metadata
infrastructure.

- With prior task context, the scope is that task's changes: commit them in
  logical units and preserve unrelated pre-existing or staged changes.
- Called isolated (`$workflows mode=COMMIT` with no prior task), the explicit
  call is authorization to organize the entire worktree — staged, unstaged,
  and untracked — without asking for a second confirmation. Reconstruct the
  probable intent from diffs, imports, dependencies, tests, filenames,
  documentation, related changes, and Git history; never invent intent when
  the signals are insufficient.

A messy worktree is evidence, not garbage: it may come from another agent that
implemented correctly and forgot to commit. Truly ambiguous changes are
preserved and reported as pending, never discarded.

### Logical units

Split by intent, never by file and never by a fixed count. Each commit is a
cohesive change with a clear intention that makes sense, reads, and (when
reasonable) reverts on its own. Typical units: feature, bug fix, structural
refactor, tests, documentation, configuration, `.gitignore`, artifact cleanup,
migration, tooling. Keep code and tests together when they are one logical
unit, split a file's hunks only when each part stands alone, and never join
unrelated changes just to reduce the count, and do not pulverize a change into
commits that only work when applied together: if a hunk cannot stand alone, it
belongs to the same unit. The question is always: do these changes belong to
the same intention?

### Flow

```text
INSPECT -> CLASSIFY -> ORGANIZE -> BUILD COMMIT MAP -> STAGE ONE LOGICAL UNIT
-> VERIFY STAGED DIFF -> COMMIT WITH TITLE + BODY -> REPEAT -> FINAL STATUS
```

Build an internal commit map before the first commit: an ordered list of
`{purpose, files/hunks, dependencies, title, body}`. It is internal guidance,
not an approval gate.

### Existing staging

Staged content is not absolute authority. In an isolated `COMMIT`, reorganize
staging as needed to build the logical units, as long as no content is lost,
nothing is discarded, and everything stays traceable. With prior task context,
preserve staged content that is clearly outside the task scope.

### `.gitignore`

In an isolated `COMMIT`, `.gitignore` may be updated only for clearly
non-versionable files: caches, builds, logs, temporary files, local IDE files,
generated artifacts, local runtime, and known transient files. Never add
something just because it is inconvenient or unknown, and never hide code,
important configuration, potentially needed files, unknown data, migrations,
or files with legitimate changes. Never commit secrets or credentials and
never hide them without analysis: block that unit and report it.

### Safety

`COMMIT` never runs reset, rebase, pull, merge, push, force-push, `git clean`,
destructive checkout, amend of previous commits, or any action that discards
changes or overwrites history. Never lose work to leave the tree clean:
preserve everything that may be legitimate work.

### Author

Use the Git identity configured in the repository or environment
(`git config user.name`, `git config user.email`). Never invent a name or
email and never override `--author`. If no valid identity is configured, block
before creating commits and report what is missing; never change the global
Git configuration automatically. Do not add `Co-authored-by` for agents by
default.

### Message

```text
type(scope): imperative summary

What changed and why, in 1-4 lines. Include behavior, risk, or migration
notes when they matter.
```

Titles are short, specific, and intent-oriented, preferably Conventional
Commits (`feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `build`, `ci`,
`perf`) when that improves clarity, around 50-72 characters when possible.
Never vague titles like "update files", "changes", or "misc", and never
restate the title in the body.

### Validation and close

Before each commit: confirm the staged files and staged diff, that they belong
to the same logical unit, that there are no secrets or accidental junk, and
that the commit is not capturing unwanted external changes. Run quick,
relevant tests when available; do not run giant suites just to organize
commits. After the series, verify the final status and report the compact
summary:

```text
4 commits created
1. feat: simplify workflow modes (5 files)
2. docs: update workflow documentation (3 files)
3. chore: ignore local runtime artifacts (1 file)
Worktree clean. Not pushed.
```

If the worktree cannot be fully clean because of ambiguous or blocked changes,
report exactly what remained and why. Never push.
