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
    assert.equal(enforcement.ABSOLUTE_MAX_ACTIVE_SUBAGENTS, 999);
    assert.equal(applyCalls, results.scenarios.length);
    assert.equal(results.scenarios.every((scenario) => scenario.status === "PASS"), true);
    const waveDispatch = results.scenarios.find(
      (scenario) => scenario.id === "mission_wide_wave_dispatch"
    );
    assert.equal(waveDispatch.checks.cumulativeDispatchExceedsTwenty, true);
    assert.equal(waveDispatch.checks.noActivationLimitDenial, true);
    assert.equal(waveDispatch.checks.everyWaveClosedAndEnded, true);
    assert.equal(waveDispatch.checks.eachOrchestratorStageHasAtMostThreeFronts, true);
    assert.ok(waveDispatch.details.cumulativeDispatches > 20);
    assert.equal(waveDispatch.details.successfulEnds, waveDispatch.details.cumulativeDispatches);
    assert.equal(waveDispatch.details.configuredHarnessLimit, 999);
    assert.equal(waveDispatch.details.waves.length, 6);
    assert.equal(waveDispatch.details.recursiveStageClosures.length, 3);
    assert.ok(
      waveDispatch.details.recursiveStageClosures.every((stage) => stage.closed)
    );
    assert.ok(
      waveDispatch.details.waves.every(
        (wave) => wave.closed && wave.successfulStarts === wave.successfulEnds
      )
    );
    assert.ok(
      waveDispatch.details.orchestratorStages.every((stage) => stage.frontCount <= 3)
    );

    const hierarchy = results.scenarios.find(
      (scenario) => scenario.id === "hierarchy_depth_two"
    );
    assert.equal(hierarchy.checks.hierarchyReachedDepthTwo, true);
    assert.equal(hierarchy.checks.depthTwoIsTerminal, true);
    assert.equal(hierarchy.checks.depthTwoToThreeDeniedByPlugin, true);
    assert.equal(hierarchy.details.depthTwoDenial.code, "DEPTH_LIMIT_REACHED");
    assert.equal(hierarchy.details.maxDepthReached, 2);

    const hybridRoles = results.scenarios.find(
      (scenario) => scenario.id === "hybrid_role_enforcement"
    );
    assert.equal(hybridRoles.checks.hierarchyUsesDepthZeroOneTwo, true);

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
