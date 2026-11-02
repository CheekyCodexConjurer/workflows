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
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
const delegation = readFileSync(join(root, 'RULES-delegate.md'), 'utf8');
const review = readFileSync(join(root, 'RULES-review.md'), 'utf8');
const research = readFileSync(join(root, 'RULES-research.md'), 'utf8');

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
  assert.ok(line, `receipt setup: no line matches ${patterns.map(String).join(' + ')}`);
  return line;
}

const workerRoute = ['openai-codex', 'gpt-6-luna'];
const retiredWorkerProviders = ['opencode-go', 'command-code', 'open-design'];

test('scenario 1: simple work stays flat', () => {
  requireMatch(delegation, /不可分工作不制造.{0,16}(任务|子任务|中间人)|不拆清晰或不可分工作/, 'simple work stays direct');
  requireMatch(delegation, /不插入(?:使命)?协调者/, 'simple work has no empty coordinator');
});

test('scenario 2: three broad independent fronts are delegated in parallel', () => {
  requireMatch(delegation, /宽使命交 `coordinator`/, 'broad missions may use a coordinator');
  requireMatch(delegation, /授权、容量足且 `depth<3` 时，≥2条须一线一子代理并行/, 'parallel fronts are assigned one per child when eligible');
  requireMatch(agents, /人数与层级按收益、权限和容量定|协调者必须分派≥2条实质/, 'coordinator count follows useful work and capacity');
});

test('scenario 3: integrated missions can start with a general coordinator', () => {
  requireMatch(delegation, /集成和依赖重大时.{0,12}整个使命交给总协调者/, 'integrated missions may use mission delegation');
  requireMatch(delegation, /即使子任务未发现/, 'unknown subwork need not block the brief');
});

test('scenario 4: discovery requires recursive delegation of eligible fronts', () => {
  requireMatch(delegation, /`coordinator` 在新线、依赖解除、范围\/阶段变化及深入前重评/, 'discovery triggers reassessment');
  requireMatch(delegation, /可独立验收、无未解依赖、可隔离且并行收益高于协调成本/, 'eligible fronts are independent and worth parallelizing');
  requireMatch(delegation, /授权、容量足且 `depth<3` 时，≥2条须一线一子代理并行/, 'eligible fronts must be delegated');
  requireMatch(delegation, /`agent\/pre-step` 按持久角色注入规则/, 'delegation recurses through the persisted coordinator role');
  requireMatch(delegation, /文件、测试、症状不算/, 'file and test counts alone do not trigger artificial splits');
  requireMatch(delegation, /不得固定分叉、重叠派工或拆分清晰交付/, 'low-value or overlapping candidates are not artificially split');
  requireMatch(delegation, /原因闭集/, 'topology receipts record closed-set reasons for non-dispatch');
});

test('scenario 5: indivisible work does not create artificial children', () => {
  requireMatch(delegation, /不可分.{0,24}不制造.{0,20}中间人/, 'indivisible work stays direct');
});

test('scenario 6: depth three is a ceiling, not a target', () => {
  requireMatch(agents + delegation, /depth=3`? (?:终止|不生子代理)/, 'depth is a terminal boundary');
  requireMatch(delegation, /`coordinator`.*递归重评|`agent\/pre-step` 按持久角色注入规则/, 'coordinator roles retain recursive delegation');
  requireMatch(delegation, /`depth=3` 不生子代理/, 'depth three does not dispatch children');
  assert.doesNotMatch(agents + delegation + review + research, /depth4|depth\s*=\s*4|<0-4>/i, 'policy documents cannot advertise a fourth layer');
});

test('scenario 7: independent review and global resource limits remain', () => {
  requireMatch(review, /不能审自己或下级作品/, 'author cannot review own work');
  requireMatch(review, /最终集成结果必须由独立审查者审查/, 'final integration receives independent review');
  requireMatch(review, /≥2条真实独立、无依赖、可并行且责任不同的线时，`reviewer` 仅向各审计线分派不同的只读 `role=reviewer` 子代理/, 'independent review fronts are split to read-only reviewers when eligible');
  requireMatch(review, /仍负责完整集成审查/, 'split reviews retain integrated coverage');
  requireMatch(agents, /全树并发由 `maxActiveSubagents` 硬限20/, 'the per-mission active pool is hard-capped at twenty');
  requireMatch(agents, /活动代理与预留合计不得超限/, 'active agents and creation reservations share the limit');
  assert.doesNotMatch(agents, /≤19/, 'AGENTS.md: no fabricated numeric capacity is baked into the policy');
  requireMatch(agents, /满额拒绝不排队/, 'overflow is rejected immediately instead of queued');
  assert.doesNotMatch(agents, /单池|同池|主占1槽/, 'AGENTS.md: the false per-pool 10 ceiling is gone');
  requireMatch(delegation, /须留独审.{0,5}修正余量/, 'review and correction capacity is reserved');
});

test('scenario 8: the principal receives evidence summaries, not operation logs', () => {
  requireMatch(delegation, /父代理.{0,32}(结论|摘要).{0,32}(证据|风险)/, 'parent receives a decision summary');
  requireMatch(delegation, /不转发.{0,16}(全文|历史|日志)/, 'operational logs are not copied upward');
});

test('sequential dependencies and insufficient capacity stay bounded', () => {
  requireMatch(delegation, /依赖按序/, 'sequential dependencies remain ordered');
  requireMatch(delegation, /满额不排队/, 'insufficient capacity is rejected without queueing');
  requireMatch(agents, /满额拒绝不排队/, 'the runtime rejects overflow without queueing');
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

test('PLANNING and RESEARCH permissions remain unchanged', () => {
  requireMatch(delegation, /RESEARCH 只读/, 'RESEARCH stays read-only');
  requireMatch(delegation, /PLANNING 不派工/, 'PLANNING does not delegate');
  requireMatch(agents, /\| DELIVER \|/, 'DELIVER mode remains available');
});

// --- Canonical delegation header and removal of manual budget bookkeeping ---

test('canonical delegation header is only mode=<MODE> depth=<1..3>', () => {
  requireMatch(agents, /`mode=<MODE> depth=<1\.\.3>`/, 'AGENTS.md: canonical delegation first line');
  requireMatch(agents, /`front=<slug>`/, 'AGENTS.md: canonical delegation second line');
  requireMatch(agents, /`role=coordinator\|executor\|reviewer`/, 'AGENTS.md: canonical delegation third line');
  requireMatch(agents, /缺省executor，非法拒绝/, 'AGENTS.md: omitted role defaults to executor and invalid roles are denied');
  requireMatch(delegation, /子简报前三行依次为 `mode=<MODE> depth=<1\.\.3>`、`front=<slug>`、`role=coordinator\|executor\|reviewer`/, 'RULES-delegate.md: canonical child-brief lines carry role assignment');
  assert.doesNotMatch(delegation, /\b(?:extra_)?budget\s*=\s*\d+/i, 'RULES-delegate.md: no numeric quota field is carried in a brief');
});

test('persistent role assignments control recursive authority and review permissions', () => {
  requireMatch(agents, /运行时持久化并强制角色；缺省executor，非法拒绝/, 'AGENTS.md: runtime persists role and applies the executor default');
  requireMatch(delegation, /`coordinator` 在新线、依赖解除、范围\/阶段变化及深入前重评/, 'RULES-delegate.md: coordinators retain recursive reassessment duties');
  requireMatch(delegation, /`executor` 不自动造子树/, 'RULES-delegate.md: executors do not create child trees');
  requireMatch(review, /持久赋予 `reviewer` 并强制只读/, 'RULES-review.md: reviewer role is persisted and read-only');
  requireMatch(review, /非作者独立审查者/, 'RULES-review.md: independent review remains non-author');
  requireMatch(delegation, /`depth=3` 不生子代理/, 'RULES-delegate.md: the terminal depth stays non-delegating');
  requireMatch(delegation, /`depth=1\.\.3` 子代理均不继承主模型/, 'RULES-delegate.md: role changes do not change model inheritance');
  requireMatch(delegation, /角色不改既有模型、提供方、模式或权限/, 'RULES-delegate.md: role assignment preserves routes, modes, and permissions');
});

test('front accounting is task-scoped, not a numeric cap or a concurrency setting', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation], ['RULES-review.md', review]]) {
    assert.doesNotMatch(text, /\b(?:extra_)?budget\s*=\s*\d+/i, `${name}: no numeric delegation budget in the prompt envelope`);
    assert.doesNotMatch(text, /maxTotalSubagents\s*=/i, `${name}: no arbitrary total-agent configuration`);
    assert.doesNotMatch(text, /双池|账单|实派/, `${name}: no dual-pool billing remains`);
  }
  requireMatch(delegation, /front=<slug>/, 'RULES-delegate.md: each child is tied to a declared work-front ID');
  requireMatch(delegation, /maxActiveSubagents/, 'RULES-delegate.md: peak concurrency remains a separate runtime limit');
  assert.doesNotMatch(delegation, /budget=0/, 'RULES-delegate.md: budget=0 is not a closed-set reason');
  assert.doesNotMatch(review, /maxTotalSubagents\s*=/i, 'RULES-review.md: review does not introduce an arbitrary total cap');
});

// --- Brain vs Worker routing on the single fixed worker route ---

test('role and model are separate: the principal keeps the user model and every child uses the fixed route', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /`openai-codex` \/ `gpt-6-luna`/, `${name}: the fixed route runs the single OpenAI Codex route`);
    requireMatch(text, /reasoning_effort="max"/, `${name}: the fixed route uses reasoning_effort=max`);
    requireMatch(text, /`depth=0` (?:为 Brain 并保留用户模型|保留用户模型)/, `${name}: the principal retains the user model`);
    requireMatch(text, /`depth=1\.\.3` 子代理(?:均)?不继承主模型/, `${name}: child agents do not inherit the principal model`);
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
  // A single route means no rotation chain: the arrow chain may not appear anywhere.
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    assert.doesNotMatch(text, /`(?:opencode-go|command-code|open-design|openai-codex)`\s*（[^）]*）\s*→/, `${name}: no provider rotation chain remains`);
  }
});

test('the single worker route has no fallback provider and cools down on failure', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /(?:无备用提供方|Worker 路线无备用)/, `${name}: there is no fallback worker provider`);
    requireMatch(text, /冷却/, `${name}: the failing route cools down`);
    assert.ok(!text.includes('轮换'), `${name}: no provider rotation wording remains`);
  }
  requireMatch(agents, /配额耗尽/, 'AGENTS.md: quota exhaustion is named as a route failure');
  assert.ok(!/切到下一可用提供方|切下一可用方/.test(delegation), 'RULES-delegate.md: no next-provider fallback remains');
});

test('an unusable single worker route stops every worker and returns control to depth=0', () => {
  requireMatch(delegation, /不可用时运行时停该树 Worker/, 'RULES-delegate.md: the unusable-route condition');
  requireMatch(agents + delegation, /交.{0,24}`depth=0` 报告/, 'route unavailability returns a report to the principal');
  requireMatch(delegation, /策略不得手工计费或改派提供方/, 'RULES-delegate.md: exhaustion does not permit manual provider changes');
  requireMatch(agents, /路线不可用时运行时停该树 Worker 并交 `depth=0` 报告/, 'AGENTS.md: same full-stop rule');
});

// --- Automatic recursive division injection ---

test('the runtime injects conditional recursive division and depth=3 remains the ceiling', () => {
  requireMatch(delegation, /`agent\/pre-step` 按持久角色注入规则并在启动前执行准入/, 'RULES-delegate.md: runtime injects recursive rules based on assigned role');
  requireMatch(delegation, /授权、容量足且 `depth<3` 时，≥2条须一线一子代理并行/, 'RULES-delegate.md: meaningful independent fronts remain mandatory');
  requireMatch(delegation, /并行收益高于协调成本/, 'RULES-delegate.md: delegation accounts for expected coordination benefit');
  requireMatch(delegation, /`depth=3` 不生子代理/, 'RULES-delegate.md: depth three remains a hard ceiling');
  requireMatch(delegation, /front=<slug>/, 'RULES-delegate.md: every new child uses one declared work-front ID');
  assert.doesNotMatch(delegation, /depth=2.{0,150}必须.{0,100}≥2条.{0,100}depth=3/, 'RULES-delegate.md: no unconditional binary split at depth 2');
  assert.doesNotMatch(agents, /`depth=2` 的 Worker 须先向 `depth=3` 分出≥2条/, 'AGENTS.md: no mandatory two-child floor at depth 2');
});

test('children are not required to read rule files manually or report rule paths', () => {
  assert.doesNotMatch(delegation, /实读项目与安装根/, 'RULES-delegate.md: no manual rule-read obligation');
  assert.doesNotMatch(delegation, /并回报(?:实读)?路径/, 'RULES-delegate.md: no path report-back obligation');
  assert.doesNotMatch(review, /要求实读项目与安装根/, 'RULES-review.md: no manual rule-read obligation');
  assert.doesNotMatch(review, /并回报(?:实读)?路径/, 'RULES-review.md: no path report-back obligation');
  requireMatch(delegation, /宿主自动加载 AGENTS 而非 RULES 正文/, 'RULES-delegate.md: the host injects AGENTS only, not the RULES bodies');
  requireMatch(delegation, /细则按 `rulesRoot` 读/, 'RULES-delegate.md: RULES bodies are read from rulesRoot on demand');
  requireMatch(delegation, /不假设继承/, 'RULES-delegate.md: nothing is inherited implicitly');
  requireMatch(agents, /宿主只注入AGENTS/, 'AGENTS.md: the host injects AGENTS only');
  requireMatch(agents, /`rulesRoot`/, 'AGENTS.md: RULES-*.md live under rulesRoot');
  assert.doesNotMatch(delegation, /下级无需手工读取/, 'RULES-delegate.md: no false claim that rules are loaded automatically');
  assert.doesNotMatch(review, /规则由宿主自动加载，审查者无需手工读取/, 'RULES-review.md: no false claim that rules are loaded automatically');
});

// --- Topology receipt contract ---

const canonicalReceipt = /topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-3> nao_divididas=<frente:motivo,\.\.\.\|nenhuma>/;

test('receipt format: canonical line declared once in RULES-delegate, keys in fixed order', () => {
  assert.equal(countOccurrences(delegation, /topologia etapa=/g), 1, 'receipt format: the canonical line must appear exactly once');
  requireMatch(delegation, canonicalReceipt, 'receipt format: the full line is spelled out');
  assert.equal(countOccurrences(agents, /topologia etapa=/g), 0, 'receipt format: AGENTS.md only references the line');
  assert.equal(countOccurrences(review, /topologia etapa=/g), 0, 'receipt format: RULES-review.md only references the line');
  const keys = ['etapa', 'frentes', 'paralelas', 'despachados', 'profundidade', 'nao_divididas'];
  const line = delegation.match(canonicalReceipt)[0];
  const offsets = keys.map((key) => line.indexOf(`${key}=`));
  assert.ok(offsets.every((offset) => offset >= 0), 'receipt format: every key is present');
  assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b), 'receipt format: keys follow etapa, frentes, paralelas, despachados, profundidade, nao_divididas');
  requireMatch(delegation, /阶段关闭前发出/, 'receipt format: emitted before each stage closes');
});

test('receipt per stage: all six stages emit one and none advances without it', () => {
  const stageLine = lineContaining(delegation, /摸底/, /收尾/);
  for (const stage of ['摸底', '规划', '实现', '独立审查', '修复', '独立复审', '收尾']) {
    assert.ok(stageLine.includes(stage), `receipt per stage: ${stage} missing from the stage list`);
  }
  requireMatch(delegation, /缺行即该阶段未完成/, 'receipt per stage: a missing receipt leaves the stage incomplete');
  requireMatch(delegation, /缺行不得推进/, 'receipt per stage: no receipt blocks the next stage');
  requireMatch(delegation, /下一阶段先核对上一行回执存在且自洽/, 'receipt per stage: the next stage checks the previous receipt first');
  requireMatch(delegation, /上一行回执/, 'receipt per stage: the previous receipt is the thing checked');
  requireMatch(agents, /①–⑥阶段边界必发，下一阶段核验前行，缺行不得推进/, 'receipt per stage: AGENTS.md sets the same gate');
});

test('stage mapping: etapa 1..6 map literally onto the six-phase loop', () => {
  requireMatch(
    delegation,
    /`etapa` 1–6 为摸底\/规划、实现、独立审查、修复、独立复审、收尾/,
    'stage mapping: the literal 1..6 mapping is spelled out',
  );
});

test('closed vocabulary: exactly seven non-split motives, out-of-set is invalid', () => {
  const motiveLine = lineContaining(delegation, /原因闭集/);
  const motives = ['unica', 'dependente', 'escrita_compartilhada', 'sequenciada', 'capacidade', 'limite_profundidade', 'instrucao_usuario'];
  for (const motive of motives) {
    assert.ok(motiveLine.includes(`\`${motive}\``), `closed vocabulary: motive ${motive} missing from the closed list`);
  }
  const motiveTokens = /`(?:unica|dependente|escrita_compartilhada|sequenciada|capacidade|limite_profundidade|instrucao_usuario)`/g;
  assert.equal(countOccurrences(motiveLine, motiveTokens), 7, 'closed vocabulary: exactly seven motives are enumerated');
  assert.ok(!motiveLine.includes('`budget=0`'), 'closed vocabulary: budget=0 is no longer a motive');
  requireMatch(motiveLine, /仅此七个/, 'closed vocabulary: the list is explicitly closed');
  requireMatch(motiveLine, /闭集外一律无效/, 'closed vocabulary: a motive outside the set is invalid');
  requireMatch(delegation, /原因越界/, 'closed vocabulary: an out-of-set motive is a violation');
});

test('field semantics: profundidade, paralelas and despachados keep their definitions', () => {
  requireMatch(delegation, /`profundidade` 子树实际最深，全局根为 0/, 'fields: depth starts at 0 for the root');
  requireMatch(delegation, /`paralelas` 真正同时推进的线数，顺序执行为 1/, 'fields: sequential execution reports one parallel line');
  requireMatch(delegation, /`despachados` 实际启动成功数，续接不新增/, 'fields: resumed agents are not counted again');
});

test('escape 2: a no-parallel-load prompt only postpones and orders, never merges fronts', () => {
  requireMatch(agents, /容量只推迟排序，不并线/, 'escape: load limits authorize postponing and ordering only');
  requireMatch(agents, /不并线/, 'escape: two fronts cannot be merged into one');
  // The same anti-merge rule must reach independent review fronts: capacity only defers them.
  const reviewSingle = lineContaining(review, /容量不足只推迟排序/);
  requireMatch(reviewSingle, /记`capacidade`后续单派/, 'escape: a deferred review front stays independent and is dispatched later');
  requireMatch(reviewSingle, /不得并线/, 'escape: deferred review fronts are never merged into one reviewer');
  const postpone = lineContaining(delegation, /后续波次/, /保持独立/);
  requireMatch(postpone, /保持独立/, 'escape: the postponed front stays independent');
  requireMatch(postpone, /后续单派/, 'escape: the postponed front is dispatched alone later');
  requireMatch(postpone, /并入另一条无效/, 'escape: merging the postponed front is invalid');
  requireMatch(postpone, /(记|记录).{0,4}sequenciada.{0,6}capacidade/, 'escape: the postponement is recorded with a closed-set motive');
});

test('escape 3: provider exhaustion stops the worker tree without changing routes', () => {
  requireMatch(agents, /路线不可用时运行时停该树 Worker 并交 `depth=0` 报告/, 'escape: the single route stops the worker tree only when unavailable');
  requireMatch(delegation, /策略不得手工计费或改派提供方/, 'escape: provider exhaustion does not authorize manual route changes');
  // The full-stop scope is Workers; the depth=1 orchestrator stops only after handing back state.
  const fullStop = lineContaining(agents, /路线不可用时运行时停该树 Worker/);
  requireMatch(fullStop, /`depth=1` 交接后同停/, 'escape: the depth=1 coordinator halts after handing off');
  assert.doesNotMatch(fullStop, /停该树 depth>0 子代理/, 'escape: the stop scope is no longer the ambiguous depth>0 blanket');
});

test('stage 1 exploration: reading effort follows expected value, not a fixed read count', () => {
  const readingLine = lineContaining(agents, /探索可直读或按收益委派/);
  const readLine = lineContaining(delegation, /不因读取次数自动委派/);
  requireMatch(readingLine, /按收益委派/, 'stage 1: exploration delegates by benefit rather than fixed read count');
  requireMatch(readLine, /不因读取次数自动委派/, 'stage 1: a read count alone does not create a reader agent');
  assert.doesNotMatch(agents + delegation + review, /派前产品读取最多 ?3 ?次/);
});

test('recursion to depth three is proven by child receipts and checked by the parent', () => {
  requireMatch(delegation, /depth=3.{0,6}不再创建子代理/, 'recursion: depth three is the stop boundary');
  const proof = lineContaining(delegation, /每层/, /回执/);
  requireMatch(proof, /每层六阶段各发一行拓扑回执/, 'recursion: every layer writes its own receipt');
  requireMatch(proof, /父代理核全树回执链/, 'recursion: the parent checks the whole tree chain from the child receipts');
});

test('review consequence: invalid receipts are P2 and block APROVADA and commit', () => {
  const consequence = lineContaining(review, /回执缺失/, /P2/);
  const invalidCases = lineContaining(delegation, /后果/);
  for (const [label, pattern] of [
    ['missing receipt', /回执缺失/],
    ['empty frentes with work done', /frentes`? 为空却有工作/],
    ['motive outside the closed set', /原因越界/],
    ['bare motive or missing front:motivo', /nao_divididas`? 用裸原因或缺 `?frente:motivo`?/],
    ['unfulfilled sequenciada', /sequenciada`? 未落实/],
    ['incoherent despachados', /despachados`? 不符/],
  ]) {
    requireMatch(invalidCases, pattern, `review consequence: ${label} counts`);
  }
  requireMatch(invalidCases, /(?<!不)记 P2/, 'review consequence: graded P2');
  requireMatch(invalidCases, /(?<!不)阻断批准与提交/, 'review consequence: the rules block approval and commit');
  requireMatch(consequence, /回执缺失/, 'review consequence: a missing receipt is named');
  requireMatch(consequence, /原因越界/, 'review consequence: an out-of-set motive is named');
  requireMatch(consequence, /(?<!不)记 P2/, 'review consequence: graded P2 in review');
  requireMatch(consequence, /(?<!不)阻断.{0,12}APROVADA.{0,6}与提交/, 'review consequence: blocks APROVADA and commit');
});

test('review checks stage 1 and 2 receipts, stage 5 rechecks, gate line comes from them', () => {
  const stage3 = lineContaining(review, /阶段③/);
  requireMatch(stage3, /阶段③独立审查核对 `etapa=1`、`etapa=2` 回执/, 'review: stage three checks the stage one and two receipts');
  requireMatch(stage3, /etapa=1/, 'review: the stage one receipt is checked');
  requireMatch(stage3, /etapa=2/, 'review: the stage two receipt is checked');
  requireMatch(stage3, /读取可直接完成，也可按收益委派/, 'review: stage one reading is delegated only when useful');
  requireMatch(stage3, /不因次数要求创建读取代理/, 'review: no fixed read count requires an agent');
  requireMatch(stage3, /despachados/, 'review: dispatch counts are checked');
  requireMatch(stage3, /派工前的 `workfronts` 计划/, 'review: the parent plan is checked before dispatch');
  requireMatch(delegation, /`depth=0`计划与创建调用必须分属回复/, 'review: the principal plan is completed before child-creation calls');
  requireMatch(stage3, /获准的每个父级前线 ID 仅有一个新启动/, 'review: each approved parent front gets only one new start');
  requireMatch(stage3, /核计划、实际启动与 `despachados`/, 'review: workfront assignments and dispatch counts are checked against actual starts');
  requireMatch(delegation, /`sequenciada` 时限[^\n]*任何阶段记过 `sequenciada` 的前线必须在更晚阶段已派发，否则记 P2/, 'review: postponed fronts must be resolved before closure');
  assert.doesNotMatch(agents, /派前产品读取最多 ?3 ?次/, 'review: no arbitrary product-read cap remains');
  const stage5 = lineContaining(review, /阶段⑤/);
  requireMatch(stage5, /复审核对/, 'review: stage five rechecks');
  requireMatch(stage5, /etapa=3/, 'review: the stage three receipt is rechecked');
  requireMatch(stage5, /etapa=4/, 'review: the stage four receipt is rechecked');
  requireMatch(stage5, /受修正影响阶段/, 'review: every stage affected by the correction is rechecked');
  requireMatch(stage5, /修正改拓扑须重发计划和回执/, 'review: topology changes need a reissued plan and receipt');
  requireMatch(stage5, /旧回执无效/, 'review: stale receipts do not survive a topology change');
  const gate = lineContaining(review, /review-gate/);
  requireMatch(gate, /review-gate/, 'review: the commit gate is named');
  requireMatch(gate, /复制了六个阶段的回执行/, 'review: the final report reproduces the six receipts');
  requireMatch(gate, /须是所核回执行之一/, 'review: the gate line comes from the checked receipts');
  requireMatch(gate, /且为其中最新签发的一行/, 'review: the gate line is the newest issued receipt');
  requireMatch(gate, /不得另编/, 'review: the gate line cannot be invented');
});

test('closing: six receipt lines reach the report and the gate registers a checked one', () => {
  requireMatch(delegation, /每层六阶段各发一行拓扑回执并复制进最终报告/, 'closing: all six receipt lines are copied into the final report');
  requireMatch(delegation, /提交门登记最新已核对行/, 'closing: the gate line comes from the newest checked receipt');
});

test('single-front work still emits a receipt with nao_divididas=<a>:unica and real dispatch counts', () => {
  const single = lineContaining(delegation, /单线任务/);
  requireMatch(single, /单线任务\*\*同样发回执：/, 'single front: a receipt is still required');
  requireMatch(single, /paralelas=1/, 'single front: one parallel line');
  requireMatch(single, /despachados=<实际>/, 'single front: the dispatch count is whatever actually started, never a fixed value');
  requireMatch(single, /frentes=<a>/, 'single front: the front name is filled in');
  requireMatch(single, /nao_divididas=<a>:unica/, 'single front: motivo unica is written in the gate-accepted form');
  requireMatch(single, /不加字段/, 'single front: no artificial ceremony');
  requireMatch(delegation, /不可分.{0,24}不制造.{0,12}(子任务|中间人)/, 'single front: no artificial children');
});

test('runtime validates despachados and profundidade in memory; no manual draft or first-line package', () => {
  const whoChecks = lineContaining(delegation, /谁发谁核/);
  requireMatch(whoChecks, /运行时以 `workfronts` 计划与 `subagent\/start` 核验授权 ID、唯一启动数、最深深度/, 'validation: runtime checks authorized front IDs, starts and depth');
  requireMatch(whoChecks, /校验收尾回执 `frentes\/despachados`/, 'validation: runtime checks receipt fronts and dispatch counts');
  requireMatch(whoChecks, /无需抄录子代理首行或另建草稿/, 'validation: manual copying is removed');
  assert.doesNotMatch(delegation, /并附每个子代理的回报首行/, 'validation: child first-report lines are no longer a package requirement');
  assert.doesNotMatch(delegation, /主代理交含六行的最终报告草稿/, 'validation: the six-line draft handoff is gone');
  const stage5 = lineContaining(review, /阶段⑤/);
  requireMatch(stage5, /遥测（`subagent\/start\/end`、`listDescendants`）/, 'validation: review uses runtime telemetry');
});

test('sequenciada covers one stage and must be dispatched later or graded P2 at etapa=6', () => {
  const sequence = lineContaining(delegation, /只覆盖一个阶段/);
  requireMatch(sequence, /只覆盖一个阶段/, 'sequenciada: it is valid for a single stage');
  requireMatch(sequence, /下一阶段必须重评并派发或改记原因/, 'sequenciada: the next stage reassesses and dispatches');
  requireMatch(sequence, /etapa=6`? 时任何阶段记过 `?sequenciada`? 的前线必须在更晚阶段已派发，否则记 P2/, 'sequenciada: closing demands a later dispatch or P2');
  requireMatch(delegation, /sequenciada`? 未落实/, 'sequenciada: an unfulfilled postponement is a violation');
});

test('small-change shortcut still emits receipts', () => {
  requireMatch(agents, /小改捷径.{0,60}回执照发/, 'shortcut: the small-change path still emits a receipt');
});

test('closing: stage six topology is frozen and each commit registers an already-checked line', () => {
  const closing = lineContaining(delegation, /阶段⑤核六行/);
  requireMatch(closing, /阶段6不改拓扑/, 'closing: stage six does not change the topology');
  requireMatch(closing, /提交门登记最新已核对行/, 'closing: the gate line is a checked receipt');
  const reviewClosing = lineContaining(review, /收尾提交登记/);
  requireMatch(reviewClosing, /收尾提交登记阶段⑤已核对的 `etapa=6` 行/, 'closing: review pins the closing commit to the checked stage six line');
  requireMatch(reviewClosing, /中间提交登记最近一行已核对行/, 'closing: review pins intermediate commits to the latest checked line');
});

test('instrucao_usuario: the current-turn instruction must be quoted in the report', () => {
  requireMatch(
    delegation,
    /`instrucao_usuario` 用户本轮明确指示不派子代理，须在回报中引用原句，往轮指示无效/,
    'instrucao_usuario: the current-turn instruction is quoted in the report',
  );
  requireMatch(delegation, /现成计划、顺序要求或负载限制不算/, 'instrucao_usuario: plans, ordering and load limits do not qualify');
});

test('traceable evidence: the report to the parent cites a path, a test or another verifiable location', () => {
  requireMatch(
    delegation,
    /可核验证据引用（路径、测试或可核位置）/,
    'evidence: a path, a test or another verifiable location is required',
  );
});

test('instrucao_usuario quote: stage three compares the quote with the current-turn sentence word by word', () => {
  const stage3 = lineContaining(review, /阶段③/);
  requireMatch(
    stage3,
    /`instrucao_usuario` 须逐字引用本轮原句/,
    'quote: the reviewer requires a verbatim current-turn instruction quote',
  );
});

test('responsibility split: DSH runtime vs Workflows strategic policy is explicit in AGENTS and RULES-delegate', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /dsh-delegation-enforcement/, `${name}: names dsh-delegation-enforcement`);
    requireMatch(text, /maxDepth=3/, `${name}: runtime owns maxDepth=3 enforcement`);
    assert.doesNotMatch(text, /maxActiveSubagents=19/, `${name}: the capacity value belongs to the runtime configuration, not the policy text`);
    requireMatch(text, /coordinator.{0,100}executor.{0,100}reviewer/, `${name}: roles are explicit and independent of depth`);
    requireMatch(text, /`depth=3` (?:终止|终端)/, `${name}: depth three remains terminal`);
  }
  const runtimeBoundary = agents + delegation;
  requireMatch(runtimeBoundary, /ActivationPool|原子准入/, 'runtime boundary: admission is atomic across the task tree');
  requireMatch(runtimeBoundary, /maxActiveSubagents/, 'runtime boundary: active concurrency has a dedicated limit');
  requireMatch(runtimeBoundary, /遥测/, 'runtime boundary: child lifecycle telemetry remains runtime-owned');
  requireMatch(runtimeBoundary, /完成\/取消/, 'runtime boundary: child lifecycle remains runtime-owned');
  requireMatch(runtimeBoundary, /agent\.steer\(\)/, 'runtime boundary: turn-stopping is owned by the plugin');
});

test('mode delegation policy: PLANNING, RESEARCH, DELIVER, and DEBUG boundaries and non-escalation', () => {
  requireMatch(agents, /\|\s*PLANNING\s*\|[^|\n]*禁委派/, 'AGENTS.md: PLANNING forbids delegation');
  requireMatch(agents, /\|\s*RESEARCH\s*\|[^|\n]*可派只读研究子代理至 depth=3[^|\n]*不计划\/实现\/交付审/, 'AGENTS.md: RESEARCH delegates read-only up to depth=3 without delivery gates');
  requireMatch(agents, /\|\s*DELIVER\s*\|[^|\n]*可委派授权调查\/实现\/修复\/独审前线至 depth=3/, 'AGENTS.md: DELIVER delegates up to depth=3');
  requireMatch(agents, /\|\s*DEBUG\s*\|[^|\n]*可委派授权调查\/修复\/独审前线至 depth=3/, 'AGENTS.md: DEBUG delegates up to depth=3');
  requireMatch(agents, /委派不扩权/, 'AGENTS.md: delegation never widens permissions');

  requireMatch(delegation, /PLANNING.{0,12}不派工（禁委派）/, 'RULES-delegate.md: PLANNING forbids delegation');
  requireMatch(delegation, /RESEARCH 只读，可派只读研究子代理至 `depth=3`，不计划\/实现\/交付审/, 'RULES-delegate.md: RESEARCH allows read-only delegation to depth=3 without delivery review gates');
  requireMatch(delegation, /DELIVER 与 DEBUG 可委派授权调查、实现、修复与独立审查前线至 `depth=3`/, 'RULES-delegate.md: DELIVER and DEBUG delegate to depth=3');
  requireMatch(delegation, /委派不扩权/, 'RULES-delegate.md: delegation never widens permissions');

  requireMatch(research, /可按 `RULES-delegate\.md` 派只读研究子代理至 `depth=3`，委派不扩权/, 'RULES-research.md: RESEARCH read-only delegation to depth=3');
});

test('plans can precede child creation and delegated stages may start locally', () => {
  requireMatch(delegation, /`depth=0`计划与创建调用必须分属回复/, 'plans: depth=0 retains the strict separate-reply contract');
  requireMatch(delegation, /`depth>=1`有效计划须先于调用，可同回复授权/, 'plans: recursive agents may dispatch from a valid same-response plan');
  requireMatch(delegation, /计划可提前发，也可与初始读取\/检查分开/, 'plans: allow an initial read or inspection step without child creation');
  requireMatch(delegation, /`depth=0`按使命`etapa=1\.\.6`顺序推进/, 'stages: the principal advances mission stages sequentially');
  requireMatch(delegation, /`depth=1\.\.2`的`coordinator`\/`reviewer`首次计划\/回执可用本地`etapa=1`或当前使命活动`etapa`（如审查`etapa=3`），不补未参与的前置本地阶段/, 'stages: child coordinators and reviewers may start at local stage one or the active mission stage');
  requireMatch(review, /depth=1\.\.2审查子代理首次计划\/回执可记本地etapa=1或使命当前活动etapa（如审查etapa=3），不补未参与的前置阶段/, 'review stages: independent review does not require nonexistent child-stage receipts');
});

test('mapped delivery stays at depth one and wider or independent work gets the matching role', () => {
  requireMatch(agents, /交付物及独占写区已映射.*`depth=0`\s*直派\s*`depth=1`\s*`executor`.*无中间人.*无写冲突/, 'AGENTS.md: mapped work goes directly to a shallow executor');
  requireMatch(delegation, /交付物\/独占写区已映射.*直派`depth=1` `executor`.*不设协调中间层.*写区无冲突/, 'RULES-delegate.md: mapped work skips an intermediate coordinator');
  requireMatch(agents, /仅待发现并需拆多个独立子域的宽子系统才派 `depth=1` `coordinator`/, 'AGENTS.md: coordinator is reserved for broad discovery and decomposition');
  requireMatch(delegation, /仅仍需发现并拆多个独立子域的宽子系统派`depth=1` `coordinator`/, 'RULES-delegate.md: coordinator is reserved for broad discovery and decomposition');
  requireMatch(agents, /独审跨不同子域时派 `depth=1` `role=reviewer`.*审计线隔离于 `depth=2` 且无写冲突/, 'AGENTS.md: distinct audit subdomains receive isolated reviewers');
  requireMatch(delegation, /独审跨不同子域时派`depth=1` `role=reviewer`.*`depth=2`隔离.*无写冲突/, 'RULES-delegate.md: distinct audit subdomains receive isolated reviewers');
});

test('recursive coordinator and reviewer splits stay within independent subdomains and capacity', () => {
  for (const [name, text, splitPattern, filePattern] of [
    ['AGENTS.md', agents, /`depth=1\.\.2` 的 `coordinator`\/`reviewer` 向 `depth=2\.\.3` 再拆时，每阶段仅2–4条真实独立子域/, /禁按单文件、函数、测试或症状拆/],
    ['RULES-delegate.md', delegation, /`depth=1\.\.2` 的 `coordinator`\/`reviewer` 向`depth=2\.\.3`拆分时，每阶段限2–4条真实独立子域/, /不得按文件、函数、测试或症状拆/],
    ['RULES-review.md', review, /`depth=1\.\.2`的`reviewer`向`depth=2\.\.3`再拆时，每阶段仅2–4条真实独立审计子域/, /禁按单文件、函数、测试或症状拆/],
  ]) {
    requireMatch(text, splitPattern, `${name}: recursive review/delegation is capped at 2–4 real subdomains per stage`);
    requireMatch(text, filePattern, `${name}: files, functions, tests, and symptoms are not split fronts`);
    requireMatch(text, /maxActiveSubagents=20/, `${name}: recursive splits respect the global active-agent cap`);
  }
});

test('runtime recursive directives align depth-specific guidance with the enforced limit', () => {
  const principal = buildRecursiveDivisionDirective(0, 3, 'principal');
  assert.match(principal, /useful wave is often 5–10 only when the work supports it/);
  assert.match(principal, /bounded fronts directly to executors \(role=executor\)/);
  assert.match(principal, /broad missions to coordinators \(role=coordinator\)/);
  assert.match(principal, /known write zones directly to depth=1 executors \(role=executor\)/);
  assert.match(principal, /coordinator only for broad missions.*multiple independent subdomains/);

  for (const role of ['coordinator', 'reviewer']) {
    const directive = buildRecursiveDivisionDirective(1, 3, role);
    assert.match(directive, /At depth>=1, when division has worthwhile parallel gain, split only across 2–4 real independent subdomains per stage/);
    assert.match(directive, /genuinely atomic or indivisible single-front work local and close it with unica/);
    assert.match(directive, /never by single file, function, test, or symptom/);
    assert.doesNotMatch(directive, /5–10/);
  }
  assert.equal(MAX_RECURSIVE_SUBFRONTS_PER_STAGE, 4);
});

test('recursive subfront configuration cannot raise the absolute four-front hard cap', () => {
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 10 }), 4);
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 4 }), 4);
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 3 }), 3);
  assert.equal(resolveMaxRecursiveSubfrontsPerStage({ maxRecursiveSubfrontsPerStage: 1 }), 4);
});

test('recursive briefs forbid delegation sabotage and limit instrucao_usuario to the root user', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /depth<3.{0,40}coordinator.{0,24}reviewer/, `${name}: the brief guard covers coordinators and reviewers below depth three`);
    requireMatch(text, /BRIEF_FORBIDS_DELEGATION/, `${name}: runtime blocks briefs that suppress delegation`);
    requireMatch(text, /(?:禁止委派(?:指令|语句)|禁写“不要创建子代理”)/, `${name}: briefs cannot instruct children not to delegate`);
    requireMatch(text, /despachados=0.{0,32}nao_divididas=unica/, `${name}: briefs cannot prefill a zero-dispatch unica receipt`);
    requireMatch(text, /instrucao_usuario.{0,80}depth=0/, `${name}: instrucao_usuario is reserved for direct root-user instructions`);
    requireMatch(text, /父代理给子代理的指示/, `${name}: parent instructions never qualify as instrucao_usuario`);
  }
});

test('recursive initial prompts inject the mandatory three-step child protocol', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /depth=1\.\.2.{0,40}coordinator.{0,24}reviewer/, `${name}: recursive instructions target depth-one and depth-two coordinators and reviewers`);
    requireMatch(text, /(?:读盘前.{0,30}(?:首答|首次回复).{0,30}决定计划|先计划再读|读盘前决定计划)/, `${name}: the child decides its plan before reading files`);
    requireMatch(text, /运行时.{0,24}(?:父级 ?brief|brief).{0,32}注入/, `${name}: the runtime and parent brief inject the protocol into the initial prompt`);
    requireMatch(text, /先发(?:含)?2–4条真实(?:独立)?(?:子)?前线(?:的`workfronts`)?/, `${name}: the recursive agent plans two to four real fronts before dispatch`);
    requireMatch(text, /(?:可在同一或后续回复并行派`depth=2\.\.3`（计划先于调用且可同回复授权）|(?:再)?同回复或后续回复并行派`depth=2\.\.3`（计划先于调用且可同回复授权）|有效计划可同回复并行派`depth=2\.\.3`但须先于调用)/, `${name}: a valid plan may authorize same-response recursive dispatch`);
    requireMatch(text, /(?:再)?综合并发`topologia`(?:收口)?/, `${name}: the parent consolidates children and closes the topology receipt`);
  }
});

test('root role threshold and mandatory recursive delegation blocks lazy unica receipts', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /原子\/小型单模块.{0,32}少于5个文件.{0,32}无多个交付物/, `${name}: depth-one executors are limited to small atomic single-module work`);
    requireMatch(text, /多交付物、多模块或≥5个文件.{0,80}(?:摸底映射|映射).{0,20}实现.{0,16}修正/, `${name}: broad mapping, implementation, and correction require coordination`);
    requireMatch(text, /COORDINATOR_ROLE_REQUIRED/, `${name}: runtime rejects an executor label for coordinator-required work`);
    requireMatch(text, /可分的多文件\/多项范围.{0,48}2–4条真实独立子前线/, `${name}: divisible multi-file or multi-item work opens real subfronts`);
    requireMatch(text, /MULTI_FRONT_DELEGATION_REQUIRED/, `${name}: runtime blocks lazy zero-dispatch unica receipts`);
    requireMatch(text, /despachados=0.{0,32}unica/, `${name}: divisible work cannot be closed with despachados=0 or unica`);
  }
});

test('review briefs preserve recursive reviewers and integrated review for multiple modules', () => {
  requireMatch(review, /depth=1\.\.2.{0,36}role=reviewer.{0,16}brief.{0,80}不派子审查者/, 'review: reviewer briefs cannot forbid child reviewers');
  requireMatch(review, /despachados=0.{0,32}nao_divididas=unica/, 'review: reviewer briefs cannot prefill a zero-dispatch unica receipt');
  requireMatch(review, /BRIEF_FORBIDS_DELEGATION/, 'review: runtime blocks briefs that suppress reviewer delegation');
  requireMatch(review, /多个责任不同、无未解依赖、可隔离且并行收益明确的模块\/文件组时，才拆为2–4条审计子域.{0,32}depth=2\.\.3.{0,24}role=reviewer/, 'review: only independent and parallelizable modules or file groups split into child reviewers');
  requireMatch(review, /仅有多个模块或文件组不自动要求拆分/, 'review: module count alone does not imply independent review fronts');
  requireMatch(review, /父审查者仍综合证据并负责完整集成审查/, 'review: the parent reviewer retains integrated review responsibility');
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
