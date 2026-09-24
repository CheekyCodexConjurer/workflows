# File Size and Modularity

Language-independent guidance for file size and modularity, applying to any
stack (TypeScript/JavaScript, Python, Rust, Go, Java, C#, C/C++, PowerShell,
shell, HTML, CSS, Vue, Svelte, hand-written SQL, and equivalents) without
per-language rules. The philosophy is structural, not syntactic.

Size is a signal of possible structural complexity, never a quality metric by
itself and never a hard limit. 300 lines is the target, 500 is a strong signal,
800 requires a good reason. Never split a file only to satisfy a line counter,
and prefer one large coherent file over several small files without a clear
responsibility.

## Thresholds (orientative)

- Up to 300 lines: healthy.
- 301-500 lines: attention.
- Above 500 lines: strong candidate for division.
- Above 800 lines: explicit structural debt, unless there is a concrete reason
  to keep the file whole.

## When to split

Split when the file holds naturally separable responsibilities, for example
domain + infrastructure, logic + presentation, parsing + execution, API +
persistence, types + implementation, independent components, independent
commands, unrelated utilities, configuration + behavior, or several concepts
that change for different reasons. Extraction moves complete responsibilities.

Avoid fragmentation that makes the code harder to navigate: files created only
to lower a counter, useless wrappers, a single function with no identity of its
own, exaggerated import chains, and abstractions without real benefit.

## Touched files

Apply the policy mainly to the area the task really touches; never refactor
every large file found in the repository.

- Up to 300 lines: continue normally; size alone requires no action.
- 301-500: keep the responsibility clear and avoid growing the file
  significantly when a natural extraction is available; refactor is not
  mandatory.
- Above 500: if the task makes a material change, evaluate whether a
  responsibility can be extracted safely and usefully, and prefer modularizing
  when it reduces real complexity. A trivial fix never triggers a large
  refactor just because the file was already large.
- Above 800: treat as explicit structural debt; a material change normally
  includes some reduction or modularization, and any exception must be
  explainable in simple terms.

## Growth

When a new feature would add a clearly independent responsibility, create an
appropriate module instead of enlarging an already large file. Ask whether the
change belongs conceptually in the file, not merely whether it still fits.

## Exceptions

The thresholds do not apply to files whose size does not represent monolithic
code: databases (including SQLite files), other database files, binaries,
images, audio and video, datasets, generated files, bundles, minified code,
lockfiles, generated snapshots, vendored or third-party code, build artifacts,
caches, dumps, coverage output, large data fixtures and test data files,
migrations whose division would change semantics or history, declarative
schemas, and large tables or lists where keeping the data together is
structurally clearer. The list is not exhaustive: judge by the nature of the
file. An exception is valid because the size does not represent monolithic
code, not because splitting is work.

## Modularizing

When splitting a file: preserve behavior; preserve public APIs when possible;
move complete responsibilities; update imports and references; avoid circular
dependencies; avoid artificial abstractions; run adequate tests and validation;
and confirm the split really improved cohesion or separation of
responsibilities. A smaller line count alone is not success.

Counting tools may help locate candidates, but the decision stays semantic.
This policy is guidance, not enforcement: it requires no CI, hook, linter, or
script.
