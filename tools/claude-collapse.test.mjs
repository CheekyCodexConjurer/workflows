// Behavioural proof of the Claude 5.5 collapse in the installed dsh-agy adapter.
//
// Reads the INSTALLED bytes from their real path (never a copy), stubs only the
// one host package the adapter imports, and drives the real merge, resolve and
// translate functions. Skips cleanly on a machine without the plugin or without
// the captured upstream payload.
//
//   node --test tools\claude-collapse.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
const LIB = "file:///C:/Users/mathe/.dsh/profiles/desktop/node_modules/dsh-agy/lib/";
const PAYLOAD = "E:\\HermesData\\temp\\agy-argon-probe\\fetchAvailableModels.raw.json";

test("installed dsh-agy collapses each Claude 5.5 family onto one level-selectable row", async (t) => {
  if (!existsSync(PAYLOAD) || !existsSync("C:\\Users\\mathe\\.dsh\\profiles\\desktop\\node_modules\\dsh-agy\\lib\\models-D_54Ro5z.mjs")) {
    t.skip("requires the local dsh-agy install and the captured upstream payload");
    return;
  }
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@deepseek-ai/dsh-llm") return { url: "stub:dsh-llm", shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === "stub:dsh-llm") {
        return { format: "module", source: "export const ReasoningEffortId = (id) => id;\nexport const ToolCallId = (id) => id;\n", shortCircuit: true };
      }
      return next(url, context);
    },
  });

  const models = (await import(LIB + "models-D_54Ro5z.mjs")).r;
  const tr = await import(LIB + "translate-vh3M5H_9.mjs");
  const payload = JSON.parse(readFileSync(PAYLOAD, "utf8"));
  const rows = models.mergeModelCatalog(payload);
  const claudeRows = rows.filter((row) => row.id.startsWith("claude-"));

  assert.equal(claudeRows.length, 2, "one row per Claude 5.5 family");
  assert.ok(claudeRows.some((row) => row.id === "claude-opus-5-5-medium" && row.name === "Claude Opus 5.5"));
  assert.ok(claudeRows.some((row) => row.id === "claude-sonnet-5-5-medium" && row.name === "Claude Sonnet 5.5"));
  assert.equal(rows.filter((row) => row.id.startsWith("gemini-4-argon-")).length, 1, "argon collapse untouched");

  const efforts = (models.resolveAgyModel("agy", "claude-opus-5-5-medium").reasoning?.efforts ?? []).map((e) => e.id);
  assert.deepEqual(efforts, ["low", "medium", "high"]);

  const base = { model: "claude-opus-5-5-medium", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
  assert.equal(tr.t({ ...base, reasoningEffort: "high" }, {}).model, "claude-opus-5-5-high");
  assert.equal(tr.t({ ...base, reasoningEffort: "low" }, {}).model, "claude-opus-5-5-low");
  assert.equal(tr.t({ ...base }, {}).model, "claude-opus-5-5-medium");
  assert.equal(tr.t({ ...base, model: "claude-sonnet-5-5-low" }, {}).model, "claude-sonnet-5-5-low", "a stored level id keeps its level");
  assert.equal(tr.t({ ...base }, {}).request?.generationConfig?.thinkingConfig, undefined, "Default sends no budget");
  assert.equal(tr.t({ ...base, reasoningEffort: "high" }, {}).request?.generationConfig?.thinkingConfig?.thinkingLevel, "high");
});

