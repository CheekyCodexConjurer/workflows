import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildRecursiveDivisionDirective,
  MAX_RECURSIVE_SUBFRONTS_PER_STAGE,
  resolveMaxRecursiveSubfrontsPerStage,
} from '../plugins/dsh-delegation-enforcement/index.mjs';

// These are policy-contract checks, not execution tests for the DSH runtime.
// The contract is deliberately split in two: hard protections (roles, depth,
// capacity, provider health, reviewer isolation) must be promised, while
// planning/receipt/stage-order/split/parallelism guidance must stay advisory.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
const delegation = readFileSync(join(root, 'RULES-delegate.md'), 'utf8');
const review = readFileSync(join(root, 'RULES-review.md'), 'utf8');
const research = readFileSync(join(root, 'RULES-research.md'), 'utf8');
const ruleDocs = [['AGENTS.md', agents], ['RULES-delegate.md', delegation], ['RULES-review.md', review]];

function countWords(text, blockOnly = false) {
  let target = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (blockOnly) {
    const start = target.indexOf('<!-- WORKFLOWS_START -->');
    const end = target.indexOf('<!-- WORKFLOWS_END -->');
    assert.ok(start >= 0 && end > start, 'managed block markers must exist in AGENTS.md');
    target = target.slice(start, end + '<!-- WORKFLOWS_END -->'.length);
  }
  const seg = new Intl.Segmenter('zh-CN', { granularity: 'word' });
  let words = 0;
  for (const s of seg.segment(target)) {
    if (s.isWordLike) words += 1;
  }
  return words;
}

function requireMatch(text, pattern, scenario) {
  assert.ok(pattern.test(text), `${scenario}: expected ${pattern}`);
}

function countOccurrences(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function lineContaining(text, ...patterns) {
  const line = text.split('\n').find((entry) => patterns.every((pattern) => pattern.test(entry)));
  assert.ok(line, `setup: no line matches ${patterns.map(String).join(' + ')}`);
  return line;
}

const workerRoute = ['openai-codex', 'gpt-6-luna'];
const retiredWorkerProviders = ['opencode-go', 'command-code', 'open-design'];

test('scenario 1: simple work stays flat', () => {
  requireMatch(delegation, /不可分工作不制造.{0,16}(任务|子任务|中间人)|不拆清晰或不可分工作/, 'simple work stays direct');
  requireMatch(delegation, /不插入(?:使命)?协调者/, 'simple work has no empty coordinator');
});

test('scenario 2: broad independent fronts are delegated in parallel', () => {
  requireMatch(delegation, /宽使命/, 'broad missions may use a coordinator');
  requireMatch(delegation, /只要存在2–3条真实独立子域就必须一线一子代理并行派工|只要任务可并行就必须并行委派/, 'parallelizable fronts are delegated one per child');
});

test('scenario 3: integrated missions can start with a general coordinator', () => {
  requireMatch(delegation, /集成和依赖重大时.{0,12}整个使命/, 'integrated missions may use mission delegation');
  requireMatch(delegation, /即使子任务尚未发现/, 'unknown subwork need not block the brief');
});

test('scenario 4: discovery reassesses fronts with at most three parallel fronts per stage', () => {
  requireMatch(delegation, /`coordinator` 在新线、依赖解除、范围\/阶段变化及深入前重评/, 'discovery triggers reassessment');
  requireMatch(delegation, /可独立验收、无未解依赖、可隔离且并行收益高于协调成本/, 'eligible fronts are independent and worth parallelizing');
  requireMatch(delegation, /每协调者每阶段至多 3 条真实独立子域/, 'each orchestrator dispatches at most three real subdomains per stage');
  requireMatch(delegation, /`agent\/pre-step` 按持久角色注入规则/, 'delegation recurses through the persisted coordinator role');
  requireMatch(delegation, /文件数、测试或症状本身不算前线/, 'file and test counts alone do not define a front');
  requireMatch(delegation, /不固定分叉、不重叠派工、不拆清晰交付/, 'low-value or overlapping candidates are not artificially split');
});

test('scenario 5: indivisible work does not create artificial children', () => {
  requireMatch(delegation, /不可分.{0,24}不制造.{0,20}中间人/, 'indivisible work stays direct');
});

test('scenario 6: depth two is a ceiling, not a target', () => {
  requireMatch(agents + delegation, /`depth=2`[^\n]{0,16}(?:终止|终端|不再创建子代理)/, 'depth two is a terminal boundary');
  requireMatch(delegation, /`coordinator` 在新线、依赖解除、范围\/阶段变化及深入前重评/, 'coordinator roles retain recursive reassessment');
  requireMatch(delegation, /`depth=2` 是终端：不再创建子代理/, 'depth two does not dispatch children');
  assert.doesNotMatch(agents + delegation + review + research, /depth[34]|depth\s*=\s*[34]|<0-[34]>|<1\.\.3>/i, 'policy documents cannot advertise a third or fourth layer');
});

test('scenario 7: independent review and per-stage parallel management remain without a 20-subagent cap', () => {
  requireMatch(review, /不能审自己或下级作品/, 'author cannot review own work');
  requireMatch(review, /最终集成结果必须由独立审查者审查/, 'final integration receives independent review');
  requireMatch(review, /拆给不同审查子代理收益最高/, 'independent review fronts are split to read-only reviewers');
  requireMatch(review, /不得把审查工作交给 `executor` 或 `coordinator`/, 'review work never goes to executors or coordinators');
  requireMatch(review, /仍须覆盖跨线契约和完整集成结果/, 'split reviews retain integrated coverage');
  requireMatch(agents, /插件不设20子代理上限（无 `ACTIVATION_LIMIT_REACHED` 阻断）/, 'the 20-subagent plugin block is removed');
  requireMatch(agents, /无累计创建上限/, 'there is no cumulative creation limit across tasks or stages');
  assert.doesNotMatch(agents, /≤19|硬限20/, 'AGENTS.md: no 19 or 20 active-subagent cap remains in policy');
  assert.doesNotMatch(agents, /单池|同池|主占1槽/, 'AGENTS.md: the false per-pool 10 ceiling is gone');
  requireMatch(delegation, /须留独审.{0,5}修正余量/, 'review and correction capacity is considered across waves');
});

test('scenario 8: the principal receives evidence summaries, not operation logs', () => {
  requireMatch(delegation, /父代理.{0,32}(结论|摘要).{0,32}(证据|风险)/, 'parent receives a decision summary');
  requireMatch(delegation, /不转发.{0,16}(全文|历史|日志)/, 'operational logs are not copied upward');
});

test('sequential dependencies and capacity postponement stay bounded', () => {
  requireMatch(delegation, /依赖按序/, 'sequential dependencies remain ordered');
  requireMatch(delegation, /容量不足只推迟排序，不并线/, 'insufficient capacity postpones and orders without merging fronts');
});

test('inactive agents can be safely reused within the inherited scope', () => {
  requireMatch(delegation, /inactive.{0,32}(复用|重用)/, 'inactive agents may be reused');
  requireMatch(delegation, /角色、权限与范围兼容时复用/, 'reuse stays within existing role, permissions, and scope');
});

test('the principal reserves strategic decisions and final acceptance', () => {
  requireMatch(agents, /主代理.{0,40}(战略|重大).{0,40}(最终验收|最终接收)/, 'principal retains final acceptance');
  requireMatch(delegation, /重大.{0,24}(范围|验收).{0,24}(上报|主代理)/, 'material decisions are escalated');
});

test('mission and execution delegation remain separate contracts', () => {
  requireMatch(delegation, /使命委派\*{0,2}[：:]/, 'mission delegation is explicit');
  requireMatch(delegation, /执行委派\*{0,2}[：:]/, 'execution delegation is explicit');
  requireMatch(delegation, /使命简报含.{0,80}(边界|验收)/, 'mission brief carries an acceptance boundary');
  requireMatch(delegation, /执行简报含.{0,80}(交付物|功能范围)/, 'execution brief carries a concrete task');
});

test('PLANNING, RESEARCH, and BUG.INV read-only permissions stay explicit', () => {
  requireMatch(delegation, /RESEARCH 与 BUG\.INV 只读/, 'RESEARCH and BUG.INV stay read-only');
  requireMatch(delegation, /PLANNING 不派工/, 'PLANNING does not delegate');
  requireMatch(agents, /\| DELIVER \|/, 'DELIVER mode remains available');
});

// --- Canonical delegation header and role/model contract ---

test('canonical delegation header is only mode=<MODE> depth=<1..2>', () => {
  requireMatch(agents, /`mode=<MODE> depth=<1\.\.2>`/, 'AGENTS.md: canonical delegation first line');
  requireMatch(agents, /`front=<slug>`/, 'AGENTS.md: canonical delegation second line');
  requireMatch(agents, /`role=coordinator\|executor\|reviewer`/, 'AGENTS.md: canonical delegation third line');
  requireMatch(agents, /缺省executor，非法角色拒绝/, 'AGENTS.md: omitted role defaults to executor and invalid roles are denied');
  requireMatch(delegation, /子简报前三行依次为 `mode=<MODE> depth=<1\.\.2>`、`front=<slug>`、`role=coordinator\|executor\|reviewer`/, 'RULES-delegate.md: canonical child-brief lines carry role assignment');
  assert.doesNotMatch(delegation, /\b(?:extra_)?budget\s*=\s*\d+/i, 'RULES-delegate.md: no numeric quota field is carried in a brief');
});

test('persistent role assignments control recursive authority and review permissions', () => {
  requireMatch(agents, /运行时持久化并强制角色；缺省executor，非法角色拒绝/, 'AGENTS.md: runtime persists role and applies the executor default');
  requireMatch(delegation, /`coordinator` 在新线、依赖解除、范围\/阶段变化及深入前重评/, 'RULES-delegate.md: coordinators retain recursive reassessment duties');
  requireMatch(delegation, /`executor` 不自动造子树/, 'RULES-delegate.md: executors do not create child trees');
  requireMatch(review, /持久赋予 `reviewer` 并强制只读/, 'RULES-review.md: reviewer role is persisted and read-only');
  requireMatch(review, /非作者独立审查者/, 'RULES-review.md: independent review remains non-author');
  requireMatch(delegation, /`depth=2` 是终端：不再创建子代理/, 'RULES-delegate.md: the terminal depth stays non-delegating');
  requireMatch(delegation, /`depth=1\.\.2` 子代理均不继承主模型/, 'RULES-delegate.md: role changes do not change model inheritance');
  requireMatch(delegation, /角色不改既有模型、提供方、模式或权限/, 'RULES-delegate.md: role assignment preserves routes, modes, and permissions');
});

test('front accounting is task-scoped, not a numeric cap or a concurrency setting', () => {
  for (const [name, text] of ruleDocs) {
    assert.doesNotMatch(text, /\b(?:extra_)?budget\s*=\s*\d+/i, `${name}: no numeric delegation budget in the prompt envelope`);
    assert.doesNotMatch(text, /maxTotalSubagents\s*=/i, `${name}: no arbitrary total-agent configuration`);
    assert.doesNotMatch(text, /双池|账单|实派/, `${name}: no dual-pool billing remains`);
  }
  requireMatch(delegation, /front=<slug>/, 'RULES-delegate.md: each child is tied to a declared work-front ID');
  requireMatch(delegation, /无累计创建上限/, 'RULES-delegate.md: no cumulative subagent creation limit');
  assert.doesNotMatch(delegation, /budget=0/, 'RULES-delegate.md: budget=0 is not a bookkeeping reason');
});

test('role and model are separate: the principal keeps the user model and every child uses the fixed route', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /`openai-codex` \/ `gpt-6-luna`/, `${name}: the fixed route runs the single OpenAI Codex route`);
    requireMatch(text, /reasoning_effort="max"/, `${name}: the fixed route uses reasoning_effort=max`);
    requireMatch(text, /`depth=0` (?:为 Brain 并保留用户模型|保留用户模型)/, `${name}: the principal retains the user model`);
    requireMatch(text, /`depth=1\.\.2` 子代理(?:均)?不继承主模型/, `${name}: child agents do not inherit the principal model`);
    requireMatch(text, /角色不改.{0,24}(模型|路线)/, `${name}: an assigned role does not change the model route`);
    requireMatch(text, /不选模/, `${name}: no manual model selection`);
  }
  requireMatch(agents, /不调 `list_subagent_models`/, 'AGENTS.md: the model catalog is not consulted to pick a route');
  requireMatch(agents, /`coordinator\/executor\/reviewer` 的分配\/持久化\/强制/, 'AGENTS.md: the runtime persists the role separately from depth');
  requireMatch(delegation, /`coordinator`/, 'RULES-delegate.md: the assigned coordinator role remains explicit');
  requireMatch(review, /角色与深度、固定模型路线分开/, 'RULES-review.md: reviewer role is distinct from depth and model route');
});

test('prefix cache reuse: clean subagent across the route boundary, fork or inactive reuse within the same route', () => {
  requireMatch(agents, /前缀缓存/, 'AGENTS.md: names prefix cache reuse');
  requireMatch(agents, /跨路由 Brain→`depth=1` 子代理用干净 `subagent` 与封闭简报/, 'AGENTS.md: the cross-route handoff uses a clean depth=1 subagent');
  requireMatch(agents, /同路由代理间可 `subagent_fork` 或复用 `inactive`/, 'AGENTS.md: same-route agents may fork or reuse an inactive agent');
  requireMatch(delegation, /前缀缓存/, 'RULES-delegate.md: names prefix cache reuse');
  requireMatch(delegation, /Brain 跨路由派给 `depth=1` 子代理用干净 `subagent`/, 'cache: the cross-route boundary is Brain to a depth=1 child');
  requireMatch(delegation, /可 `subagent_fork` 或 `send_message` 复用 `inactive` 代理/, 'cache: same-route agents reuse inactive context when appropriate');
  requireMatch(delegation, /角色.{0,30}范围兼容时复用/, 'cache: reuse preserves role and scope compatibility');
});

test('worker routing is the single OpenAI Codex route with reasoning_effort=max', () => {
  const [provider, model] = workerRoute;
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, new RegExp('`' + provider + '`'), `${name}: names the single ${provider} route`);
    requireMatch(text, new RegExp('`' + model + '`'), `${name}: names the single ${model} model`);
    requireMatch(text, /reasoning_effort="max"/, `${name}: the worker route runs at reasoning_effort=max`);
    for (const retired of retiredWorkerProviders) {
      assert.ok(!text.includes(retired), `${name}: the retired worker provider ${retired} is gone`);
    }
    assert.ok(!text.includes('DeepSeek V4.1 Flash'), `${name}: no DeepSeek worker route remains`);
  }
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    assert.doesNotMatch(text, /`(?:opencode-go|command-code|open-design|openai-codex)`\s*（[^）]*）\s*→/, `${name}: no provider rotation chain remains`);
  }
});

test('the single worker route has no fallback provider and cools down on failure', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(
      text,
      /(?:无备用提供方|Worker 路线无备用|只有一条路线且不设备用)/,
      `${name}: the default worker roster has no fallback provider`
    );
    requireMatch(text, /冷却/, `${name}: the failing route cools down`);
    assert.ok(!text.includes('轮换'), `${name}: no provider rotation wording remains`);
  }
  requireMatch(agents, /配额耗尽/, 'AGENTS.md: quota exhaustion is named as a route failure');
  assert.ok(!/切到下一可用提供方|切下一可用方/.test(delegation), 'RULES-delegate.md: no next-provider fallback remains');
  // The default has no fallback, but an explicit multi-route configuration is
  // still honoured: the doc must not read as a ban on a legal roster.
  requireMatch(
    delegation,
    /显式配置的多条路线按配置生效/,
    'RULES-delegate.md: an explicit multi-route roster stays supported'
  );
});

test('an unusable single worker route stops every worker and returns control to depth=0', () => {
  requireMatch(delegation, /不可用时运行时停该树 Worker/, 'RULES-delegate.md: the unusable-route condition');
  requireMatch(agents + delegation, /交.{0,24}`depth=0` 报告/, 'route unavailability returns a report to the principal');
  requireMatch(delegation, /策略不得手工计费或改派提供方/, 'RULES-delegate.md: exhaustion does not permit manual provider changes');
  requireMatch(agents, /路线不可用时运行时停该树 Worker 并交 `depth=0` 报告/, 'AGENTS.md: same full-stop rule');
});

// --- Workfront/topologia bookkeeping is optional, never a gate ---

const canonicalReceipt = /topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-2> nao_divididas=<frente:motivo,\.\.\.\|nenhuma>/;

test('bookkeeping lines are declared once as optional aids with a stable shape', () => {
  assert.equal(countOccurrences(delegation, /topologia etapa=/g), 1, 'bookkeeping: the canonical line is declared exactly once');
  requireMatch(delegation, canonicalReceipt, 'bookkeeping: the full line is spelled out');
  assert.equal(countOccurrences(agents, /topologia etapa=/g), 0, 'bookkeeping: AGENTS.md only references the line');
  assert.equal(countOccurrences(review, /topologia etapa=/g), 0, 'bookkeeping: RULES-review.md only references the line');
  const keys = ['etapa', 'frentes', 'paralelas', 'despachados', 'profundidade', 'nao_divididas'];
  const line = delegation.match(canonicalReceipt)[0];
  const offsets = keys.map((key) => line.indexOf(`${key}=`));
  assert.ok(offsets.every((offset) => offset >= 0), 'bookkeeping: every key is present');
  assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b), 'bookkeeping: keys keep their documented order');
});

test('bookkeeping is explicitly optional: it never blocks progress, review, approval or commit', () => {
  requireMatch(delegation, /两者都是可选记录，不是阶段门/, 'optional: both lines are described as optional records');
  requireMatch(delegation, /缺失不阻碍推进、审查、批准或提交/, 'optional: missing lines block nothing');
  requireMatch(agents, /不是阶段门：缺行不阻碍推进、审查或提交/, 'AGENTS.md: the same non-gating statement');
  requireMatch(delegation, /也不需要抄进最终报告/, 'optional: no report transcription obligation');
  requireMatch(review, /不是审查前置条件/, 'review: receipts are not a review precondition');
  requireMatch(review, /不因缺行、字段缺失或原因越界扣等级/, 'review: missing or malformed lines are not graded');
  const vocabulary = lineContaining(delegation, /原因词/);
  for (const motive of ['unica', 'dependente', 'escrita_compartilhada', 'sequenciada', 'capacidade', 'limite_profundidade', 'instrucao_usuario']) {
    assert.ok(vocabulary.includes('`' + motive + '`'), 'optional vocabulary: ' + motive + ' stays a note-taking word');
  }
  requireMatch(
    vocabulary,
    /可当自由备注|可当备注用语/,
    'optional vocabulary: no rigid format contract in free notes'
  );
  // Optional notes and canonical receipts are different things: a bare motive is
  // fine as a note, while the canonical `topologia` line still needs frente:motivo.
  requireMatch(
    vocabulary,
    /只有写成规范的 `topologia` 行时才要求 `<frente>:<motivo>` 形式/,
    'optional vocabulary: canonical receipts keep the frente:motivo shape'
  );
  requireMatch(
    vocabulary,
    /裸 `unica` 不会被当收据解析/,
    'optional vocabulary: a bare motive in a note is not parsed as a receipt'
  );
  assert.doesNotMatch(delegation, /原因闭集|仅此七个|闭集外一律无效/, 'optional vocabulary: the closed-set blocking contract is gone');
});

test('the old receipt gate contract is gone from every policy document', () => {
  const forbidden = [
    [/缺行不得推进/, 'no stage-advance gate on receipts'],
    [/缺行即该阶段未完成/, 'no incomplete-stage grading on receipts'],
    [/阻断批准与提交/, 'receipts do not block approval and commit'],
    [/登记已核回执|提交门登记/, 'no review-gate receipt registration step'],
    [/复制进最终报告|六行回执|六个回执/, 'no six-line transcription into the final report'],
    [/阶段边界必发|每层六阶段各发一行/, 'no per-layer mandatory receipt emission'],
    [/必须开2–4条|必须凑满3条|必须派满3条/, 'no forced 2-4 or mandatory 3-front quota when fewer fronts exist'],
    [/必须分属回复/, 'no separate-response requirement for plans'],
    [/SEQUENTIAL_IN_PARALLEL_PLAN/, 'no sequential-in-parallel rejection rule'],
  ];
  for (const [name, text] of ruleDocs) {
    for (const [pattern, why] of forbidden) {
      assert.doesNotMatch(text, pattern, name + ': ' + why);
    }
  }
  for (const [name, text] of ruleDocs) {
    for (const code of [
      'COORDINATOR_ROLE_REQUIRED',
      'MULTI_FRONT_DELEGATION_REQUIRED',
      'BRIEF_FORBIDS_DELEGATION',
      'WORKFRONT_DISPATCH_REQUIRED',
    ]) {
      assert.ok(!text.includes(code), name + ': the removed ' + code + ' rejection rule is gone');
    }
  }
});

test('runtime diagnostics never retry, steer or stop a subagent over advisory bookkeeping', () => {
  requireMatch(delegation, /运行时诊断与记账偏差只做记录与提示/, 'runtime: advisory deviations are recorded only');
  requireMatch(delegation, /不重试、不转向、不停止子代理/, 'runtime: no retry, redirect or stop behaviour');
  requireMatch(delegation, /也不阻断提交/, 'runtime: advisory deviations never block a commit');
  requireMatch(agents, /运行时不因计划或前线数偏差重试、转向或停子代理/, 'AGENTS.md: the same advisory-only guarantee');
});

test('a plan is never a precondition for child creation', () => {
  requireMatch(delegation, /计划与创建调用可同回复，也可先计划后派/, 'plans: same-response and plan-first dispatch are both allowed');
  assert.doesNotMatch(agents + delegation, /计划与创建调用必须分属回复/, 'plans: the strict separate-reply contract is gone');
  assert.doesNotMatch(agents + delegation, /有效计划须先于调用/, 'plans: no mandatory plan-before-call ordering');
});

test('role choice guidance is advisory and never rejected by the runtime', () => {
  requireMatch(agents, /交付物与独占写区已映射.*`depth=0`\s*直派\s*`depth=1`\s*`executor`\s*最省/, 'AGENTS.md: mapped work goes directly to a shallow executor');
  requireMatch(delegation, /交付物与独占写区已映射.*直派 `depth=1` `executor` 最省/, 'RULES-delegate.md: mapped work skips an intermediate coordinator');
  requireMatch(agents, /宽使命或多交付物、多模块、≥5个文件的摸底\/实现\/修正交 `coordinator` 更稳/, 'AGENTS.md: coordinator is suggested for broad discovery');
  requireMatch(delegation, /交 `depth=1` `coordinator` 更稳/, 'RULES-delegate.md: coordinator is suggested for broad discovery');
  requireMatch(agents, /独审跨不同子域时可派 `depth=1` `role=reviewer`.*审计线隔离于 `depth=2` 且无写冲突/, 'AGENTS.md: distinct audit subdomains may receive isolated reviewers');
  requireMatch(delegation, /独审跨不同子域时可派 `depth=1` `role=reviewer`.*隔离于 `depth=2`.*无写冲突/, 'RULES-delegate.md: distinct audit subdomains may receive isolated reviewers');
  requireMatch(delegation, /标错角色只影响效率，运行时不拒绝、不阻断/, 'role labels: a mislabel only costs efficiency');
  requireMatch(delegation, /角色取舍（建议）/, 'role labels: the section is explicitly advisory');
});

test('parallel splits are mandatory when divisible and capped at three subdomains per stage without a plugin hard lock', () => {
  for (const [name, text, splitPattern, filePattern] of [
    ['AGENTS.md', agents, /只要任务含2–3条真实独立子域就必须并行委派（每协调者每阶段至多3条并行前线，仅2条时不强凑3条/, /不按单文件、函数、测试或症状拆/],
    ['RULES-delegate.md', delegation, /只要存在2–3条真实独立子域就必须一线一子代理并行派工（每协调者每阶段至多 3 条真实独立子域/, /文件数、测试或症状本身不算前线/],
    ['RULES-review.md', review, /每阶段可拆 2–3 条真实独立审计子域（最多 3 条；仅有 2 条时不强凑 3 条/, /不按单文件、函数、测试或症状拆/],
  ]) {
    requireMatch(text, splitPattern, name + ': parallelizable work is split into two to three real subdomains per stage (max 3)');
    requireMatch(text, filePattern, name + ': files, functions, tests, and symptoms are not split fronts');
    requireMatch(text, /不设20子代理(?:上限|硬限)/, name + ': the 20-subagent plugin cap is gone');
  }
  requireMatch(agents, /父代理须在简报中交待应并行的部分，并指令子代理在执行中若发现新独立部分（`depth<2`）必须加开并行前线（每阶段至多3条）/, 'AGENTS.md: shared parent-child responsibility for parallel splitting');
  requireMatch(delegation, /父代理委派时须在简报中先行列明应并行的部分，并明确要求子代理在执行途中若发现可继续拆分的新独立部分（且 `depth<2`），必须开启新并行前线/, 'RULES-delegate.md: shared parent-child responsibility for parallel splitting');
  for (const [name, text] of ruleDocs) {
    assert.doesNotMatch(text, /2–4\s*条|必须凑满3条|禁以0\/unica关闭/, name + ': the old 2-4 range and forced 3-front quota are gone');
  }
});

// --- depth=2 terminal standardization across stages ---

test('depth=1 coordinators dispatch 2-3 terminal depth=2 executors across every stage and only stay local when indivisible', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    const line = lineContaining(text, /`depth=1`\s*`coordinator`/, /`depth=2`\s*`role=executor`/);
    requireMatch(line, /2–3/, name + ': a splittable depth=1 front has two to three independent parts');
    requireMatch(line, /每阶段至多3条/, name + ': at most three parallel fronts per stage');
    requireMatch(line, /原子/, name + ': the depth=2 children take atomic work');
    requireMatch(line, /摸底\/诊断/, name + ': the rule covers discovery and diagnosis');
    requireMatch(line, /实现/, name + ': the rule covers implementation');
    requireMatch(line, /审查/, name + ': the rule covers review');
    requireMatch(line, /修复/, name + ': the rule covers correction');
    requireMatch(line, /完全不可分/, name + ': only an indivisible front finishes locally at depth=1');
  }
});

test('depth=1 -> depth=2 role assignment is strictly terminal executor or reviewer', () => {
  const handoff = lineContaining(delegation, /`depth=1`\s*->\s*`depth=2`/);
  requireMatch(handoff, /`role=executor\|reviewer`/, 'RULES-delegate.md: depth=2 allows only terminal executor or reviewer');
  requireMatch(handoff, /`depth=2` 禁 `coordinator`/, 'RULES-delegate.md: coordinator is forbidden at depth=2');
  requireMatch(delegation, /缺省 `executor`，非法角色拒绝/, 'RULES-delegate.md: the runtime default for an omitted role is unchanged');
});

test('depth=1 reviewers split into 2-3 terminal depth=2 reviewers when distinct audit fronts exist', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-review.md', review]]) {
    requireMatch(text, /`depth=1`\s*`reviewer`/, name + ': names the depth=1 reviewer');
    const bound = lineContaining(text, /`depth=1`\s*`reviewer`/, /2–3/);
    requireMatch(bound, /`depth=2`\s*`reviewer`/, name + ': the depth=1 reviewer splits into terminal depth=2 reviewers');
    requireMatch(bound, /审计前线/, name + ': splitting requires genuinely distinct audit fronts');
    requireMatch(bound, /每阶段至多3条/, name + ': capped at three per stage');
    requireMatch(bound, /完全不可分.*`depth=1` 本地审完/, name + ': an indivisible subdomain is audited locally at depth=1');
  }
});

test('executors default to the indivisible front but must split below depth=2 when independent subdomains emerge', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    const line = lineContaining(text, /`executor`/, /`depth<2`/);
    requireMatch(line, /2–3/, name + ': the split covers two to three independent subdomains');
    requireMatch(line, /诊断/, name + ': a split is recorded as a diagnostic');
    requireMatch(line, /不阻断/, name + ': the diagnostic never blocks the split');
  }
  const intent = lineContaining(delegation, /`executor` 不自动造子树/);
  requireMatch(intent, /默认直做/, 'RULES-delegate.md: executors still default to doing an indivisible front directly');
  requireMatch(delegation, /`ROLE_DELEGATION_DENIED`/, 'RULES-delegate.md: the runtime records ROLE_DELEGATION_DENIED as a diagnostic');
  assert.doesNotMatch(delegation, /`executor` 不创建子代理/, 'RULES-delegate.md: the hard no-children rule for executors is gone');
  requireMatch(delegation, /`reviewer` 只读，只派只读的审查子代理/, 'RULES-delegate.md: reviewers stay read-only and reviewer-only');
  requireMatch(delegation, /`depth=2` 是终端：不再创建子代理/, 'RULES-delegate.md: depth=2 is the absolute terminal');
  assert.doesNotMatch(agents, /`executor` 不造子树/, 'AGENTS.md: executors are no longer described as never branching');
});

test('runtime recursive directives enforce mandatory parallel delegation up to 3 fronts per stage and keep depth=2 terminal', () => {
  const principal = buildRecursiveDivisionDirective(0, 2, 'principal');
  assert.match(principal, /Parallel delegation is mandatory whenever the task is parallelizable/);
  assert.match(principal, /2-3 genuinely independent fronts per stage/);
  assert.match(principal, /at most 3 parallel fronts per stage/);
  assert.match(principal, /Assign bounded fronts directly to executors/);
  assert.match(principal, /broad missions to coordinators/);
  assert.match(principal, /is not a precondition for dispatch/);
  assert.match(principal, /depth=2 is terminal/);

  for (const role of ['coordinator', 'reviewer']) {
    const directive = buildRecursiveDivisionDirective(1, 2, role);
    assert.match(directive, /Parallel delegation is mandatory whenever the scope is parallelizable/);
    assert.match(directive, /2-3 genuinely independent subdomains per stage/);
    assert.match(directive, /at most 3 parallel fronts per stage/);
    assert.match(directive, /not single files, functions, tests, or symptoms/);
    assert.match(directive, /keep genuinely atomic single-front work local/);
    assert.match(directive, /Optional bookkeeping/);
    assert.match(directive, /is not a precondition for dispatch/);
    assert.match(directive, /depth=2 is terminal/);
    assert.doesNotMatch(directive, /2-4|5-10|ceiling 20/);
  }
  assert.equal(MAX_RECURSIVE_SUBFRONTS_PER_STAGE, 3);
});

test('recursive subfront configuration clamps to the three-front per-stage limit', () => {
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 10 }), 3);
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 4 }), 3);
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 3 }), 3);
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 2 }), 2);
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 1 }), 3);
});

test('briefs keep their canonical header without suppressing delegation by rule', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /`role=coordinator\|executor\|reviewer`/, name + ': brief role line is canonical');
    assert.ok(!text.includes('BRIEF_FORBIDS_DELEGATION'), name + ': the brief-suppression rejection is gone');
  }
  requireMatch(delegation, /`instrucao_usuario` 仅指 `depth=0` 用户本轮直接指示/, 'delegate: instrucao_usuario is reserved for the root user');
  requireMatch(delegation, /父代理给子代理的指示不算/, 'delegate: parent instructions never qualify as instrucao_usuario');
  requireMatch(delegation, /简报保自主权，不预填 `despachados=0`/, 'delegate: briefs nudge autonomy instead of banning delegation');
  requireMatch(review, /简报不预设子审查者数量，不要求禁止委派/, 'review: reviewer briefs carry no suppression guard');
});

test('no document claims that a brief forbidding delegation is rejected', () => {
  for (const [name, text] of ruleDocs) {
    assert.doesNotMatch(text, /不准(?:写|禁止委派)|brief禁写|简报不得禁止委派/, name + ': briefs may carry any delegation wording');
  }
});

test('stage guidance remains a six-phase loop without per-stage receipt gating', () => {
  requireMatch(agents, /①摸底\/规划→②实现→③审查→④修复→⑤复审→⑥收尾，最多三轮/, 'loop: the six phases survive as guidance');
  requireMatch(agents, /③由≥1非作者只读独立审查者审同版全域[^\n]*→④修→⑤独立复审→⑥关旧P0–P2，最多三轮/, 'loop: the independent read-only review gate survives');
  requireMatch(delegation, /计划与创建调用可同回复/, 'loop: stage planning stays informal');
  assert.doesNotMatch(agents + delegation, /`etapa` 1–6 为摸底\/规划、实现、独立审查、修复、独立复审、收尾/, 'loop: no mandatory stage-to-receipt mapping');
  assert.doesNotMatch(agents + delegation, /核验前(?:行|进)|核对上一行回执/, 'loop: no previous-receipt check gate');
});

test('escape: capacity only postpones and orders, never merges fronts', () => {
  requireMatch(delegation, /容量不足只推迟排序，不并线/, 'escape: load limits authorize postponing and ordering only');
  const reviewCapacity = lineContaining(review, /容量不足/);
  requireMatch(reviewCapacity, /后续单派/, 'escape: a deferred review front stays independent and is dispatched later');
  requireMatch(reviewCapacity, /不并线/, 'escape: deferred review fronts are never merged into one reviewer');
});

test('escape: provider exhaustion stops the worker tree without changing routes', () => {
  requireMatch(agents, /路线不可用时运行时停该树 Worker 并交 `depth=0` 报告/, 'escape: the single route stops the worker tree only when unavailable');
  requireMatch(delegation, /策略不得手工计费或改派提供方/, 'escape: provider exhaustion does not authorize manual route changes');
  const fullStop = lineContaining(agents, /路线不可用时运行时停该树 Worker/);
  requireMatch(fullStop, /`depth=1` 交接后同停/, 'escape: the depth=1 coordinator halts after handing off');
  assert.doesNotMatch(fullStop, /停该树 depth>0 子代理/, 'escape: the stop scope is not an ambiguous depth>0 blanket');
});

test('stage 1 exploration: reading effort follows expected value, not a fixed read count', () => {
  const readLine = lineContaining(delegation, /读取按收益直读/);
  requireMatch(readLine, /按收益直读或派只读线/, 'stage 1: exploration delegates by benefit rather than fixed read count');
  requireMatch(readLine, /不因读取次数自动委派/, 'stage 1: a read count alone does not create a reader agent');
  assert.doesNotMatch(agents + delegation + review, /派前产品读取最多 ?3 ?次/);
});

test('review keeps independence, read-only enforcement and the three-round P0-P2 loop', () => {
  requireMatch(review, /审查者只读、不改/, 'review: the reviewer stays read-only');
  requireMatch(review, /通用 `shell`\/`editor` 与写改工具拒绝/, 'review: write and shell tools are denied to reviewers');
  requireMatch(review, /分派只读的审查子代理|只派只读的审查子代理/, 'review: reviewer children are read-only reviewers only');
  requireMatch(review, /P0–P2 修复后继续复审，最多三轮/, 'review: the correction loop is capped at three rounds');
  requireMatch(review, /无未决 P0–P2 且 `APROVADA` 才可提交/, 'review: only APROVADA can be committed');
  requireMatch(review, /`PARCIAL`、`REPROVADA` 或无结论均报遗留、不提交/, 'review: other verdicts report leftovers and do not commit');
  for (const verdict of ['APROVADA', 'PARCIAL', 'REPROVADA']) {
    assert.ok(review.includes(verdict) || agents.includes(verdict), 'review: verdict vocabulary keeps ' + verdict);
  }
  requireMatch(agents, /P0：数据丢失\/损坏、严重安全、全瘫痪/, 'review: P0 severity definition survives');
  requireMatch(agents, /P1：缺需求或无替代严重回归/, 'review: P1 severity definition survives');
  requireMatch(agents, /P2：已证实逻辑\/契约\/实质结构缺陷/, 'review: P2 severity definition survives');
  requireMatch(agents, /内部映射要求→改动→证据/, 'review: requirement-to-change-to-evidence mapping survives');
  requireMatch(review, /只在实现完成并冻结同一版本后开始审查/, 'review: review starts from a frozen version');
  requireMatch(review, /被授权的使命协调者可安排审查范围/, 'review: an authorised coordinator may organise review scope');
});

test('review has no receipt-chain verification duty', () => {
  assert.doesNotMatch(review, /核对回执|回执链|核对六行/, 'review: no receipt-chain audit duty');
  assert.doesNotMatch(review, /阶段③独立审查核对|阶段⑤复审核对/, 'review: no per-stage receipt checklist');
  requireMatch(review, /审查不因缺行、字段缺失或原因越界扣等级/, 'review: missing receipts are never graded');
  requireMatch(review, /不替作者补发、补改/, 'review: reviewers do not repair the author records');
  requireMatch(review, /结论依据始终是实际 diff、测试与提交树/, 'review: verdicts rest on diff, tests and committed tree');
});

test('review-gate registration is no longer a documented step', () => {
  assert.doesNotMatch(agents + delegation + review, /提交前须通过 `review-gate`/, 'closing: the gate pass step is gone');
  assert.ok(!agents.includes('提交前review-gate'), 'AGENTS.md: no gate registration requirement remains');
  requireMatch(review, /报告不代替核对实际 diff、测试或提交树/, 'closing: verification is content-based, not registry-based');
});

test('single-front work needs no receipt but may keep one for traceability', () => {
  requireMatch(agents, /单线记`unica`/, 'single front: AGENTS.md records the single-front label');
  assert.doesNotMatch(agents + delegation, /单线任务\*\*同样发回执/, 'single front: no mandatory receipt wording');
  assert.doesNotMatch(delegation, /缺行不得推进/, 'single front: nothing is blocked by a missing line');
});

test('small-change shortcut does not require a receipt', () => {
  const shortcut = lineContaining(agents, /小改捷径/);
  requireMatch(shortcut, /单文件≤20行单战线自测/, 'shortcut: the small-change path survives');
  requireMatch(shortcut, /不派实现子/, 'shortcut: no implementation child for a tiny change');
  requireMatch(shortcut, /收尾门照常/, 'shortcut: the closing gate still applies');
  assert.doesNotMatch(shortcut, /回执照发/, 'shortcut: no receipt obligation remains');
});

test('instrucao_usuario is optional note-taking vocabulary, not a quoting duty', () => {
  requireMatch(delegation, /`instrucao_usuario` 仅指 `depth=0` 用户本轮直接指示/, 'instrucao_usuario: the root-user restriction survives');
  assert.doesNotMatch(delegation, /须在回报中引用原句/, 'instrucao_usuario: no verbatim quoting duty');
  assert.doesNotMatch(review, /逐字引用本轮原句/, 'review: no verbatim quoting check');
});

test('traceable evidence: the report to the parent cites a path, a test or another verifiable location', () => {
  requireMatch(
    delegation,
    /可核验证据引用（路径、测试或可核位置）/,
    'evidence: a path, a test or another verifiable location is required',
  );
});

test('responsibility split: DSH runtime vs Workflows strategic policy is explicit in AGENTS and RULES-delegate', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /dsh-delegation-enforcement/, name + ': names dsh-delegation-enforcement');
    requireMatch(text, /maxDepth=2/, name + ': runtime owns maxDepth=2 enforcement');
    assert.doesNotMatch(text, /maxActiveSubagents=19|maxActiveSubagents=20/, name + ': no 19 or 20 active-subagent cap remains in policy text');
    requireMatch(text, /coordinator.{0,100}executor.{0,100}reviewer/, name + ': roles are explicit and independent of depth');
    requireMatch(text, /`depth=2`[^\n]{0,16}(?:终止|终端)/, name + ': depth two is terminal');
  }
  const runtimeBoundary = agents + delegation;
  requireMatch(runtimeBoundary, /无累计创建上限/, 'runtime boundary: no cumulative subagent creation limit');
  requireMatch(runtimeBoundary, /不设20子代理(?:上限|硬限)/, 'runtime boundary: no 20-subagent hard limit in plugin');
  requireMatch(runtimeBoundary, /遥测/, 'runtime boundary: child lifecycle telemetry remains runtime-owned');
  requireMatch(runtimeBoundary, /完成\/取消/, 'runtime boundary: child lifecycle remains runtime-owned');
  requireMatch(runtimeBoundary, /agent\.steer\(\)/, 'runtime boundary: turn-stopping is owned by the plugin');
});

test('mode delegation policy: PLANNING, RESEARCH, DELIVER, and BUG.INV boundaries and non-escalation', () => {
  requireMatch(agents, /\|\s*PLANNING\s*\|[^|\n]*禁委派/, 'AGENTS.md: PLANNING forbids delegation');
  requireMatch(agents, /\|\s*RESEARCH\s*\|[^|\n]*可派只读研究子代理至 depth=2[^|\n]*不计划\/实现\/交付审/, 'AGENTS.md: RESEARCH delegates read-only up to depth=2 without delivery gates');
  requireMatch(agents, /\|\s*DELIVER\s*\|[^|\n]*可委派授权调查\/实现\/修复\/独审前线至 depth=2/, 'AGENTS.md: DELIVER delegates up to depth=2');
  requireMatch(agents, /\|\s*BUG\.INV\s*\| 只读诊断（仅主代理可建一个复现测试）：复现、隔离根因、给最小修复\/简化；可派只读调查至 depth=2；不改产品\/配置\/数据\/Git。/, 'AGENTS.md: BUG.INV is read-only diagnosis with the single test-file exception');
  requireMatch(agents, /委派不扩权/, 'AGENTS.md: delegation never widens permissions');

  requireMatch(delegation, /PLANNING.{0,12}不派工（禁委派）/, 'RULES-delegate.md: PLANNING forbids delegation');
  requireMatch(delegation, /RESEARCH 与 BUG\.INV 只读，可派只读子代理至 `depth=2`，不计划\/实现\/修复\/交付审；DELIVER 可委派授权调查、实现、修复与独立审查前线至 `depth=2`；委派不扩权。/, 'RULES-delegate.md: mode delegation boundaries and non-escalation');

  requireMatch(research, /可按 `RULES-delegate\.md` 派只读研究子代理至 `depth=2`，委派不扩权/, 'RULES-research.md: RESEARCH read-only delegation to depth=2');
  requireMatch(research, /## 缺陷诊断（BUG\.INV）/, 'RULES-research.md: BUG.INV diagnosis section exists');
});

test('hard protections stay promised while guidance stays advisory', () => {
  const protections = [
    [agents, /`maxDepth=2`/, 'depth ceiling is enforced'],
    [agents, /运行时持久化并强制角色；缺省executor，非法角色拒绝/, 'valid roles only, with the executor default'],
    [delegation, /`executor` 不自动造子树/, 'executors do not automatically build subtrees'],
    [delegation, /`reviewer` 只读，只派只读的审查子代理/, 'reviewers are read-only and spawn only reviewers'],
    [agents, /不设20子代理上限/, 'no 20-subagent cap in plugin'],
    [agents, /无累计创建上限/, 'no cumulative creation limit'],
    [delegation, /非瞬态错误冷却（含配额耗尽）/, 'provider cooldown and exhaustion are honoured'],
    [agents, /`depth=0` 保留用户模型/, 'the principal keeps the user-selected model'],
    [agents, /`depth=1\.\.2` 子代理不继承主模型/, 'children use the fixed worker route'],
  ];
  for (const [text, pattern, why] of protections) {
    assert.ok(pattern.test(text), 'protection: ' + why);
  }
  const advisory = /建议|可选|按收益|更稳|判断/;
  assert.ok(advisory.test(agents), 'agents: advisory wording is present');
  assert.ok(advisory.test(delegation), 'delegate: advisory wording is present');
});

test('word-count budget invariant: AGENTS.md (--block) and every RULES-*.md file stay within <= 1600 words', () => {
  const agentsWords = countWords(agents, true);
  assert.ok(agentsWords <= 1600, `AGENTS.md (--block) word count ${agentsWords} exceeds 1600`);
  assert.ok(agentsWords <= 1550, `AGENTS.md (--block) word count ${agentsWords} exceeds target 1550`);

  for (const file of ['RULES-delegate.md', 'RULES-review.md', 'RULES-plan.md', 'RULES-code.md', 'RULES-research.md']) {
    const content = readFileSync(join(root, file), 'utf8');
    const words = countWords(content, false);
    assert.ok(words <= 1600, `${file} word count ${words} exceeds 1600`);
    assert.ok(words <= 1550, `${file} word count ${words} exceeds target 1550`);
  }
});
