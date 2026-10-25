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

function requireMatch(text, pattern, scenario) {
  assert.ok(pattern.test(text), `${scenario}: expected ${pattern}`);
}

test('scenario 1: simple work stays flat', () => {
  requireMatch(delegation, /简单(?:任务|工作).{0,20}直接执行/, 'simple work stays direct');
  requireMatch(delegation, /不插入(?:使命)?协调者/, 'simple work has no empty coordinator');
});

test('scenario 2: three broad independent fronts are delegated in parallel', () => {
  requireMatch(delegation, /多个宽广独立前线.{0,40}协调者/, 'broad independent fronts may coordinate');
  requireMatch(delegation, /三条当前可并行的前线应.{0,24}分别分派/, 'three broad fronts are assigned to parallel coordinators');
  requireMatch(delegation, /数量.{0,16}不固定/, 'coordinator count is adaptive');
});

test('scenario 3: integrated missions can start with a general coordinator', () => {
  requireMatch(delegation, /集成.{0,30}依赖.{0,40}使命委派/, 'integrated missions may use mission delegation');
  requireMatch(delegation, /子任务.{0,24}尚未.{0,12}发现/, 'unknown subwork need not block the brief');
});

test('scenario 4: discovery requires recursive delegation of eligible fronts', () => {
  requireMatch(delegation, /发现.{0,24}子任务.{0,24}重新评估/, 'discovery triggers reassessment');
  requireMatch(delegation, /至少两条真实独立.{0,120}必须把合格前线分派/, 'eligible fronts must be delegated');
  requireMatch(delegation, /每个子代理.{0,24}必须重复此评估/, 'delegation recurses at every level');
  requireMatch(delegation, /尚未证实的共同原因.{0,24}不能单独作为不拆理由/, 'an unproven shared cause does not block parallel diagnosis');
  requireMatch(delegation, /多个文件、测试或症状.{0,24}候选线索/, 'file and test counts alone do not trigger artificial splits');
  requireMatch(delegation, /不得仅为保留预算.{0,12}绕过/, 'available budget is not hoarded to avoid delegation');
  requireMatch(delegation, /发现两条以上候选线.{0,50}不拆原因/, 'skipping a multi-front split requires a reason');
});

test('scenario 5: indivisible work does not create artificial children', () => {
  requireMatch(delegation, /不可分.{0,24}不制造.{0,20}中间人/, 'indivisible work stays direct');
});

test('scenario 6: depth four is a ceiling, not a target', () => {
  requireMatch(delegation, /depth.{0,24}上限.{0,24}不是目标/, 'depth is a ceiling');
  requireMatch(delegation, /任何层级.{0,24}可.{0,12}继续委派/, 'lower levels retain delegation authority');
  requireMatch(delegation, /depth=4.{0,30}(停止|亲自执行|报告)/, 'depth four does not dispatch children');
});

test('scenario 7: independent review and global resource limits remain', () => {
  requireMatch(review, /审查者不能审自己/, 'author cannot review own work');
  requireMatch(review, /最终集成.{0,24}独立审查/, 'final integration receives independent review');
  requireMatch(review, /至少两条真实独立.{0,60}须按.{0,30}分派/, 'independent review fronts are split when eligible');
  requireMatch(review, /协调审查者仍须覆盖.{0,24}完整集成结果/, 'split reviews retain integrated coverage');
  requireMatch(delegation, /DeepSeek\s*子代理最多\s*9/, 'DeepSeek global cap remains');
  requireMatch(delegation, /Gemini\s*子代理最多\s*10/, 'Gemini global cap remains');
  requireMatch(delegation, /预留.{0,24}(审查|修正)/, 'review and correction capacity is reserved');
});

test('scenario 8: the principal receives evidence summaries, not operation logs', () => {
  requireMatch(delegation, /父代理.{0,32}(结论|摘要).{0,32}(证据|风险)/, 'parent receives a decision summary');
  requireMatch(delegation, /不转发.{0,16}(全文|历史|日志)/, 'operational logs are not copied upward');
});

test('zero budget, sequential dependencies, and insufficient capacity stay bounded', () => {
  requireMatch(delegation, /budget.{0,32}0.{0,32}不派/, 'zero budget is honored');
  requireMatch(delegation, /依赖.{0,12}按序/, 'sequential dependencies remain ordered');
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
  requireMatch(delegation, /使命委派（mission delegation）/, 'mission delegation is explicit');
  requireMatch(delegation, /执行委派（execution delegation）/, 'execution delegation is explicit');
  requireMatch(delegation, /使命简报包含.{0,80}(边界|验收)/, 'mission brief carries an acceptance boundary');
  requireMatch(delegation, /执行简报包含.{0,80}(交付物|功能范围)/, 'execution brief carries a concrete task');
});

test('PLANNING and RESEARCH permissions remain unchanged', () => {
  requireMatch(delegation, /RESEARCH 仍只读/, 'RESEARCH stays read-only');
  requireMatch(delegation, /PLANNING 不派工/, 'PLANNING does not delegate');
  requireMatch(agents, /\| DELIVER \|/, 'DELIVER mode remains available');
});
