import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as enforcement from "../plugins/dsh-delegation-enforcement/index.mjs";
import { runAllBenchmarks } from "./delegation-benchmark-runner.mjs";

test("matched probes execute the plugin module supplied by the caller", async () => {
  let applyCalls = 0;
  const pluginModule = {
    ...enforcement,
    apply(ctx, config) {
      applyCalls += 1;
      return enforcement.apply(ctx, config);
    },
  };

  const outputDir = mkdtempSync(join(tmpdir(), "dsh-delegation-benchmark-test-"));
  try {
    const results = await runAllBenchmarks({ pluginModule, outputDir });
    assert.equal(applyCalls, results.scenarios.length);
    assert.equal(results.scenarios.every((scenario) => scenario.status === "PASS"), true);
    assert.ok(
      results.scenarios.some(
        (scenario) => scenario.id === "principal_assessment_without_lexical_cues"
      ),
      "the matched-probe runner includes a principal brief without lexical front cues"
    );
    assert.deepEqual(
      readdirSync(outputDir).sort(),
      ["delegation-benchmark-report.md", "delegation-benchmark-results.json"],
      "the runner writes only to the test's isolated temporary directory"
    );
    for (const file of ["delegation-benchmark-report.md", "delegation-benchmark-results.json"]) {
      assert.equal(existsSync(join(outputDir, file)), true);
    }
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
});
