# File Size and Modularity

Language-independent guidance for any stack, structural rather than syntactic.
Size is a signal of possible structural complexity, never a quality metric,
never a hard limit, and never the goal of a delivery.

- Up to 300 lines: healthy.
- 301-500: attention; keep the responsibility clear and avoid growing the file
  significantly when a natural extraction is available.
- Above 500: strong candidate for division when a material change touches it.
- Above 800: explicit structural debt; a material change normally includes some
  reduction or modularization, and any exception must be explainable simply.

Split when the file holds naturally separable responsibilities, for example
domain vs infrastructure, logic vs presentation, parsing vs execution, API vs
persistence, types vs implementation, or independent commands. Extraction moves
complete responsibilities. Never split only to satisfy a line counter, and
prefer one large coherent file over fragments, useless wrappers, or artificial
abstractions.

Apply the policy to the area the task really touches, never to every large file
in the repository: a trivial fix never triggers a large refactor, and
modularization outside the touched slice is out of scope.

The thresholds do not apply when size does not represent monolithic code:
databases, binaries, media, datasets, generated files, bundles, lockfiles,
generated snapshots, vendored or third-party code, build artifacts, caches,
coverage output, large data fixtures, migrations whose division would change
semantics, declarative schemas, and large tables that are clearer together.
Judge by the nature of the file.

When splitting: preserve behavior and public APIs when possible, move complete
responsibilities, update imports and references, avoid circular dependencies,
run adequate tests, and confirm the split improved cohesion — a smaller line
count alone is not success. This policy is guidance, not enforcement: it
requires no CI, hook, linter, or script.
