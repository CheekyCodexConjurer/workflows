import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('scenario 1: simple work stays flat', () => {
  requireMatch(delegation, /简单或不可分直接执行/, 'simple work stays direct');
  requireMatch(delegation, /不插入(?:使命)?协调者/, 'simple work has no empty coordinator');
});

test('scenario 2: three broad independent fronts are delegated in parallel', () => {
  requireMatch(delegation, /多条宽广前线.{0,8}协调者/, 'broad independent fronts may coordinate');
  requireMatch(delegation, /至少两条真实独立且无未解依赖.{0,40}必须分派给直接子代理/, 'parallel fronts are assigned');
  requireMatch(delegation, /数量与层级按收益和容量定/, 'coordinator count is adaptive');
});

test('scenario 3: integrated missions can start with a general coordinator', () => {
  requireMatch(delegation, /集成和依赖重大时.{0,12}整个使命交给总协调者/, 'integrated missions may use mission delegation');
  requireMatch(delegation, /即使子任务未发现/, 'unknown subwork need not block the brief');
});

test('scenario 4: discovery requires recursive delegation of eligible fronts', () => {
  requireMatch(delegation, /发现新线、依赖解除、范围变化、进入新阶段时重评/, 'discovery triggers reassessment');
  requireMatch(delegation, /至少两条真实独立.{0,40}必须分派给直接子代理/, 'eligible fronts must be delegated');
  requireMatch(delegation, /子代理接任务后重复此评估/, 'delegation recurses at every level');
  requireMatch(delegation, /未证实的共同原因不单独作不拆理由/, 'an unproven shared cause does not block parallel diagnosis');
  requireMatch(delegation, /文件、测试或症状只是候选/, 'file and test counts alone do not trigger artificial splits');
  requireMatch(delegation, /不得为保留预算绕过应分派/, 'available budget is not hoarded to avoid delegation');
  requireMatch(delegation, /有两条以上候选线却单干须在 `?nao_divididas`? 写出被评估线与闭集原因/, 'skipping a multi-front split requires a reason');
});

test('scenario 5: indivisible work does not create artificial children', () => {
  requireMatch(delegation, /不可分.{0,24}不制造.{0,20}中间人/, 'indivisible work stays direct');
});

test('scenario 6: depth four is a ceiling, not a target', () => {
  requireMatch(delegation, /depth=4`? 是上限而非目标/, 'depth is a ceiling');
  requireMatch(delegation, /任何层级.{0,24}递归委派/, 'lower levels retain delegation authority');
  requireMatch(delegation, /depth=4.{0,6}不再创建子代理/, 'depth four does not dispatch children');
});

test('scenario 7: independent review and global resource limits remain', () => {
  requireMatch(review, /审查者不能审自己/, 'author cannot review own work');
  requireMatch(review, /最终集成结果必须由独立审查者审查/, 'final integration receives independent review');
  requireMatch(review, /至少两条真实独立.{0,60}须按.{0,30}分派/, 'independent review fronts are split when eligible');
  requireMatch(review, /协调审查者仍须覆盖.{0,24}完整集成结果/, 'split reviews retain integrated coverage');
  requireMatch(agents, /DeepSeek\s*子代理≤9/, 'DeepSeek global cap remains');
  requireMatch(agents, /Gemini\s*子代理≤10/, 'Gemini global cap remains');
  requireMatch(agents, /预留审查与修正余量/, 'review and correction capacity is reserved');
});

test('scenario 8: the principal receives evidence summaries, not operation logs', () => {
  requireMatch(delegation, /父代理.{0,32}(结论|摘要).{0,32}(证据|风险)/, 'parent receives a decision summary');
  requireMatch(delegation, /不转发.{0,16}(全文|历史|日志)/, 'operational logs are not copied upward');
});

test('zero budget, sequential dependencies, and insufficient capacity stay bounded', () => {
  requireMatch(delegation, /两项额度都耗尽时不派子代理/, 'zero budget is honored');
  requireMatch(delegation, /依赖按序/, 'sequential dependencies remain ordered');
  requireMatch(delegation, /容量不足.{0,32}(不排队|报告)/, 'insufficient capacity is reported without a queue');
});

test('inactive agents can be safely reused within the inherited scope', () => {
  requireMatch(delegation, /inactive.{0,32}(复用|重用)/, 'inactive agents may be reused');
  requireMatch(delegation, /复用.{0,32}(权限|范围|上下文)/, 'reuse stays within existing scope');
});

test('the principal reserves strategic decisions and final acceptance', () => {
  requireMatch(agents, /主代理.{0,40}(战略|重大).{0,40}(最终验收|最终接收)/, 'principal retains final acceptance');
  requireMatch(delegation, /重大.{0,24}(范围|验收|预算).{0,24}(上报|主代理)/, 'material decisions are escalated');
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

// --- Topology receipt contract (rewritten delegation and review rules) ---

function countOccurrences(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function lineContaining(text, ...patterns) {
  const line = text.split('\n').find((entry) => patterns.every((pattern) => pattern.test(entry)));
  assert.ok(line, `receipt setup: no line matches ${patterns.map(String).join(' + ')}`);
  return line;
}

const canonicalReceipt = /topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-4> nao_divididas=<frente:motivo,\.\.\.\|nenhuma>/;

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
  requireMatch(agents, /无回执不得推进/, 'receipt per stage: AGENTS.md sets the same gate');
});

test('stage mapping: etapa 1..6 map literally onto the six-phase loop', () => {
  requireMatch(
    delegation,
    /`etapa` 1–6 为摸底\/规划、实现、独立审查、修复、独立复审、收尾/,
    'stage mapping: the literal 1..6 mapping is spelled out',
  );
});

test('closed vocabulary: exactly eight non-split motives, out-of-set is invalid', () => {
  const motiveLine = lineContaining(delegation, /原因闭集/);
  const motives = ['unica', 'dependente', 'escrita_compartilhada', 'sequenciada', 'capacidade', 'budget=0', 'limite_profundidade', 'instrucao_usuario'];
  for (const motive of motives) {
    assert.ok(motiveLine.includes(`\`${motive}\``), `closed vocabulary: motive ${motive} missing from the closed list`);
  }
  const motiveTokens = /`(?:unica|dependente|escrita_compartilhada|sequenciada|capacidade|budget=0|limite_profundidade|instrucao_usuario)`/g;
  assert.equal(countOccurrences(motiveLine, motiveTokens), 8, 'closed vocabulary: exactly eight motives are enumerated');
  requireMatch(motiveLine, /仅此八个/, 'closed vocabulary: the list is explicitly closed');
  requireMatch(motiveLine, /闭集外一律无效/, 'closed vocabulary: a motive outside the set is invalid');
  requireMatch(delegation, /原因越界/, 'closed vocabulary: an out-of-set motive is a violation');
});

test('field semantics: profundidade, paralelas and despachados keep their definitions', () => {
  requireMatch(delegation, /`profundidade` 子树实际最深，全局根为 0/, 'fields: depth starts at 0 for the root');
  requireMatch(delegation, /`paralelas` 真正同时推进的线数，顺序执行为 1/, 'fields: sequential execution reports one parallel line');
  requireMatch(delegation, /`despachados` 实际启动成功数，续接不新增/, 'fields: resumed agents are not counted again');
});

test('escape 1: a ready-made plan does not replace coordination', () => {
  requireMatch(agents, /现成计划.{0,8}不替代协调/, 'escape: AGENTS.md rejects a ready plan as a substitute for coordination');
  requireMatch(delegation, /现成计划.{0,24}不算/, 'escape: a ready plan is not a closed-set motive');
});

test('escape 2: a no-parallel-load prompt only postpones and orders, never merges fronts', () => {
  requireMatch(agents, /只授权推迟并排序/, 'escape: load limits authorize postponing and ordering only');
  requireMatch(agents, /不得把两条前线并成一条/, 'escape: two fronts cannot be merged into one');
  const postpone = lineContaining(delegation, /后续波次/, /保持独立/);
  requireMatch(postpone, /保持独立/, 'escape: the postponed front stays independent');
  requireMatch(postpone, /后续单派/, 'escape: the postponed front is dispatched alone later');
  requireMatch(postpone, /并入另一条无效/, 'escape: merging the postponed front is invalid');
  requireMatch(postpone, /(记|记录).{0,4}sequenciada.{0,6}capacidade/, 'escape: the postponement is recorded with a closed-set motive');
});

test('escape 3: undeclared user budget does not authorize going solo', () => {
  requireMatch(agents, /未声明预算不授权单干/, 'escape: an undeclared budget is not permission to work alone');
  requireMatch(agents, /主代理按容量自定配额/, 'escape: the principal sets its own quota');
  requireMatch(delegation, /未声明预算.{0,12}不等于.{0,12}budget=0/, 'escape: no declared budget is not zero budget');
  requireMatch(delegation, /不得据此单干/, 'escape: solo work is forbidden on that basis');
  requireMatch(delegation, /主代理按自身预算与容量定可派上限/, 'escape: the principal defines the dispatch quota');
});

test('stage 1 reading: at most three product reads, excess goes to read-only readers in the receipt', () => {
  const capLine = lineContaining(agents, /派前产品读取最多 ?3 ?次/);
  const readLine = lineContaining(delegation, /阶段1读取/);
  requireMatch(capLine, /超出交只读读取子代理/, 'stage 1: excess reads go to read-only subagents');
  requireMatch(readLine, /超限的只读分派/, 'stage 1: the excess route stays explicitly read-only');
  requireMatch(readLine, /(?<!不)计入 `etapa=1` 的 `despachados`/, 'stage 1: dispatched readers are counted in the etapa=1 receipt');
  requireMatch(capLine, /超出/, 'stage 1: excess reads are redirected, not absorbed');
});

test('recursion to depth four is proven by child receipts and checked by the parent', () => {
  requireMatch(delegation, /depth=4.{0,6}不再创建子代理/, 'recursion: depth four is the stop boundary');
  const proof = lineContaining(delegation, /每层/, /回执/);
  requireMatch(proof, /每层为六个阶段各发一行/, 'recursion: every layer writes its own receipt');
  requireMatch(proof, /父代理收尾按子回执核对全树链/, 'recursion: the parent checks the whole tree chain from the child receipts');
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
  requireMatch(stage3, /阶段③独立审查核对 `etapa=1` 与 `etapa=2` 的回执/, 'review: stage three checks the stage one and two receipts');
  requireMatch(stage3, /etapa=1/, 'review: the stage one receipt is checked');
  requireMatch(stage3, /etapa=2/, 'review: the stage two receipt is checked');
  requireMatch(stage3, /读取上限.{0,16}AGENTS\.md/, 'review: the stage one read cap is checked at its owner');
  requireMatch(stage3, /只读子代理/, 'review: the stage one readers are checked');
  requireMatch(stage3, /despachados/, 'review: dispatch counts are checked');
  requireMatch(stage3, /阶段2[^。]{0,24}despachados[^。]{0,40}实现子代理[^。]{0,6}相符/, 'review: stage two dispatch counts are matched to observed subagents');
  requireMatch(stage3, /记为 `?sequenciada`? 的前线是否已在后续阶段派发或改记闭集原因/, 'review: postponed fronts are checked');
  const capLine = lineContaining(agents, /派前产品读取最多 ?3 ?次/);
  requireMatch(capLine, /只读读取子代理/, 'review: the three-read cap is owned by AGENTS.md and stays read-only for excess');
  const stage5 = lineContaining(review, /阶段⑤/);
  requireMatch(stage5, /复审核对/, 'review: stage five rechecks');
  requireMatch(stage5, /etapa=3/, 'review: the stage three receipt is rechecked');
  requireMatch(stage5, /etapa=4/, 'review: the stage four receipt is rechecked');
  requireMatch(stage5, /被修正波及的其他阶段/, 'review: every stage affected by the correction is rechecked');
  requireMatch(stage5, /须有重发的回执/, 'review: topology changes need a reissued receipt');
  requireMatch(stage5, /旧回执无效/, 'review: stale receipts do not survive a topology change');
  const gate = lineContaining(review, /review-gate/);
  requireMatch(gate, /review-gate/, 'review: the commit gate is named');
  requireMatch(gate, /复制了六个阶段的回执行/, 'review: the final report reproduces the six receipts');
  requireMatch(gate, /须是所核回执行之一/, 'review: the gate line comes from the checked receipts');
  requireMatch(gate, /且为其中最新签发的一行/, 'review: the gate line is the newest issued receipt');
  requireMatch(gate, /不得另编/, 'review: the gate line cannot be invented');
});

test('closing: six receipt lines reach the report and the gate registers a checked one', () => {
  requireMatch(delegation, /六行全部复制进最终报告/, 'closing: all six receipt lines are copied into the final report');
  requireMatch(delegation, /提交门登记行须取自已核对行/, 'closing: the gate line comes from a checked receipt');
  requireMatch(delegation, /且为其中最新签发的一行/, 'closing: the gate line is the newest issued receipt');
});

test('single-front work still emits a receipt with nao_divididas=<a>:unica and no children', () => {
  const single = lineContaining(delegation, /单线任务/);
  requireMatch(single, /单线任务\*\*同样发回执：/, 'single front: a receipt is still required');
  requireMatch(single, /paralelas=1/, 'single front: one parallel line');
  requireMatch(single, /despachados=0/, 'single front: no children');
  requireMatch(single, /frentes=<a>/, 'single front: the front name is filled in');
  requireMatch(single, /nao_divididas=<a>:unica/, 'single front: motivo unica is written in the gate-accepted form');
  requireMatch(single, /不加字段/, 'single front: no artificial ceremony');
  requireMatch(delegation, /不可分.{0,24}不制造.{0,12}(子任务|中间人)/, 'single front: no artificial children');
});

test('budget=0 means own quota exhausted and broad briefs cannot go to it', () => {
  requireMatch(delegation, /`budget=0` 本人额度已耗尽/, 'budget=0: it means the holder quota is exhausted');
  requireMatch(delegation, /不得用于父代理保留配额/, 'budget=0: it is not a parent reserve');
  requireMatch(delegation, /两条以上前线的简报不得发给 `?budget=0`? 子代理/, 'budget=0: a multi-front brief cannot be sent to it');
  requireMatch(delegation, /简报写明子代理的 `budget`、`extra_budget` 实际数/, 'budget=0: the briefing records the actual allocation');
  requireMatch(delegation, /资源上限与预算分配/, 'budget=0: the mission brief carries the allocation');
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

test('review package: stage five receives the six-line draft and every child first-report line', () => {
  const packageLine = lineContaining(delegation, /阶段⑤核对六行/);
  requireMatch(packageLine, /主代理交含六行的最终报告草稿/, 'package: the six-line draft is handed to the reviewer');
  requireMatch(packageLine, /`etapa=5`、`etapa=6` 标拟稿/, 'package: the stage five and six lines are marked as drafts');
  requireMatch(packageLine, /并附每个子代理的回报首行/, 'package: every child first-report line is attached');
  requireMatch(packageLine, /(?<!不)供审计 `despachados` 与 `profundidade`/, 'package: the attachment exists to audit dispatch counts and depth');
  requireMatch(packageLine, /按 transcript 与子回执核对这六行/, 'package: the reviewer checks the six lines against the transcript and child receipts');
  const reviewLine = lineContaining(review, /阶段⑤/);
  requireMatch(reviewLine, /最终报告草稿的六行/, 'package: review checks the six draft lines');
  requireMatch(reviewLine, /`etapa=5`、`etapa=6` 为拟稿/, 'package: review sees stage five and six as drafts');
  requireMatch(reviewLine, /对照 transcript、各子代理回报的首行与子回执/, 'package: review compares against transcript, child first lines and child receipts');
  requireMatch(reviewLine, /(?<!不)确认字段及 `despachados`、`profundidade`/, 'package: review confirms the fields including dispatch counts and depth');
});

test('closing: stage six topology is frozen and each commit registers an already-checked line', () => {
  const closing = lineContaining(delegation, /阶段⑤核对六行/);
  requireMatch(closing, /`etapa=6` 收尾不改拓扑/, 'closing: stage six does not change the topology');
  requireMatch(closing, /其行即阶段⑤已核对行/, 'closing: the stage six line is the one checked at stage five');
  requireMatch(closing, /收尾提交即该 `etapa=6` 行/, 'closing: the closing commit registers that stage six line');
  requireMatch(closing, /中间提交取最近已核对行/, 'closing: intermediate commits register the most recent checked line');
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

test('budget=0: both quotas zero or exhausted, and never a parent reserve', () => {
  const motiveLine = lineContaining(delegation, /原因闭集/);
  requireMatch(
    motiveLine,
    /`budget=0` 本人额度已耗尽，即 `budget` 与 `extra_budget` 均为 0 或已耗尽/,
    'budget=0: the precise condition is both quotas at zero or exhausted',
  );
  requireMatch(motiveLine, /不得用于父代理保留配额/, 'budget=0: it cannot stand for a quota the parent withheld');
});

test('quota ledger: the review and correction reserve is recorded in the quota ledger, not in a receipt', () => {
  requireMatch(
    agents,
    /主代理按容量自定配额、预留审查与修正余量并记入配额账单/,
    'quota: the reserved capacity is recorded in the quota ledger',
  );
  requireMatch(agents, /(?<!不)记入配额账单/, 'quota: the ledger entry is not negatable');
});

test('instrucao_usuario quote: stage three compares the quote with the current-turn sentence word by word', () => {
  const stage3 = lineContaining(review, /阶段③/);
  requireMatch(
    stage3,
    /`instrucao_usuario` 的引用须与本轮原句逐字核对，往轮原句不算/,
    'quote: the reviewer compares the quote word by word with the current turn and rejects earlier turns',
  );
});

test('responsibility split: DSH runtime vs Workflows strategic policy is explicit in AGENTS and RULES-delegate', () => {
  for (const [name, text] of [['AGENTS.md', agents], ['RULES-delegate.md', delegation]]) {
    requireMatch(text, /dsh-delegation-enforcement/, `${name}: names dsh-delegation-enforcement`);
    requireMatch(text, /maxDepth=4/, `${name}: runtime owns maxDepth=4 enforcement`);
    requireMatch(text, /ActivationPool/, `${name}: runtime owns ActivationPool concurrency`);
    requireMatch(text, /maxActiveSubagents=19/, `${name}: runtime owns maxActiveSubagents=19`);
    requireMatch(text, /subagent\/start/, `${name}: runtime owns subagent/start telemetry`);
    requireMatch(text, /subagent\/end/, `${name}: runtime owns subagent/end telemetry`);
    requireMatch(text, /listDescendants/, `${name}: runtime owns listDescendants telemetry`);
    requireMatch(text, /agent\.steer\(\)/, `${name}: runtime owns agent.steer() turn-stopping`);
    requireMatch(
      text,
      /depth=0`? 主代理、?`?depth=1`? 使命协调者、?`?depth=2`? 前线协调\/执行者、?`?depth=3`? 子协调\/执行者、?`?depth=4`? 终端执行者/,
      `${name}: workflows policy owns depth 0..4 coordinator/executor roles`,
    );
  }
});

test('mode delegation policy: PLANNING, RESEARCH, DELIVER, and DEBUG boundaries and non-escalation', () => {
  requireMatch(agents, /\|\s*PLANNING\s*\|[^|\n]*禁委派/, 'AGENTS.md: PLANNING forbids delegation');
  requireMatch(agents, /\|\s*RESEARCH\s*\|[^|\n]*可派只读研究子代理至 depth=4[^|\n]*不计划\/实现\/交付审/, 'AGENTS.md: RESEARCH delegates read-only up to depth=4 without delivery gates');
  requireMatch(agents, /\|\s*DELIVER\s*\|[^|\n]*可委派授权调查\/实现\/修复\/独审前线至 depth=4/, 'AGENTS.md: DELIVER delegates up to depth=4');
  requireMatch(agents, /\|\s*DEBUG\s*\|[^|\n]*可委派授权调查\/修复\/独审前线至 depth=4/, 'AGENTS.md: DEBUG delegates up to depth=4');
  requireMatch(agents, /委派不扩权/, 'AGENTS.md: delegation never widens permissions');

  requireMatch(delegation, /PLANNING.{0,12}不派工（禁委派）/, 'RULES-delegate.md: PLANNING forbids delegation');
  requireMatch(delegation, /RESEARCH 只读，可派只读研究子代理至 `depth=4`，不计划\/实现\/交付审/, 'RULES-delegate.md: RESEARCH allows read-only delegation to depth=4 without delivery review gates');
  requireMatch(delegation, /DELIVER 与 DEBUG 可委派授权调查、实现、修复与独立审查前线至 `depth=4`/, 'RULES-delegate.md: DELIVER and DEBUG delegate to depth=4');
  requireMatch(delegation, /委派不扩权/, 'RULES-delegate.md: delegation never widens permissions');

  requireMatch(research, /可按 `RULES-delegate\.md` 派只读研究子代理至 `depth=4`，委派不扩权/, 'RULES-research.md: RESEARCH read-only delegation to depth=4');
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
