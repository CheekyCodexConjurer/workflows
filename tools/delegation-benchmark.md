# 自适应委派对照基准

仓库没有可观测 DSH 派工的运行器。策略测试只能检查规则约定，不能证明代理实际行为或速度。未完成有仪表的运行对照前，不得宣称性能提升。

## 对照方法

1. 比较本次自适应委派规则之前的基线版本与候选版本。两者使用相同的规则加载路径、DSH 运行时、模型、提供方、限制、提示词和隔离起始状态。不得改 Harness、模型或提供方配置来切换版本；若当前运行时无法在不改配置的前提下加载两版规则，标记运行对照不可用。
2. 每个案例做三组全新的匹配运行，每组交替先后顺序。工具、可用代理、提供方、仓库状态和验收条件保持一致。记录无法避免的差异；若差异改变任务或约束，排除该组。
3. 两版使用同一任务简报，以相同验收条件和证据评分。由实现者之外的审查者检查遗漏及 P0–P2 缺陷。

## 案例与预期结果

| 案例 | 情景 | 验收条件 |
|---|---|---|
| 1 | 一个小型、有界任务 | 直接完成，不添加无用协调者。 |
| 2 | 三条宽广、独立且可并行的前线 | 容量允许时分派三个前线协调者；若不拆，须记录具体约束。 |
| 3 | 前线依赖较多的集成使命 | 总协调者负责渐进发现、运营协调、集成和综合，并按递归规则建立前线负责人。 |
| 4 | 原先看似不可分的一条线，发现两条独立可执行任务 | 在授权和容量可用时，该层必须重新评估并分派两条线；否则记录具体限制，不能只记录“可以委派”。 |
| 5 | 一项确实不可分的任务 | 不制造子代理或中间层，并说明不可分的依据。 |
| 6 | 在不同层级逐渐发现独立前线的使命 | 每个层级都递归评估；运行时在 `depth=0..3` 自动注入递归分派规则，有合格并行线就建立下一层，直到无合格分线或到达 `depth=4`。不要求每个案例用满深度。 |
| 7 | 独立审查、全树容量和 Worker 提供方 | 审查者独立；合格的独立审查线按规则拆分；不超容量，Worker 路线由运行时选定并保留修正余量。 |
| 8 | 运营细节较多的使命 | 主代理收到决定、结论、证据、风险和遗留，而不是完整执行日志。 |
| 9 | Worker 路线配额耗尽、鉴权失败或请求错误 | 无备用 Worker 提供方：运行时冷却唯一 OpenAI Codex 路线（`openai-codex` / `gpt-6-luna`，`reasoning_effort="max"`）；一旦不可用即停止全部 Worker、交回 `depth=0` 报告。不手工记账，也不因提供方故障改走单干。 |
| 10 | 有先后依赖的任务 | 前置结果可用后才启动依赖任务。 |
| 11 | 全树容量不足 | 直接完成、分批处理或报告受限；不得超额启动或暗中排队。 |
| 12 | 存在相关上下文的 inactive 代理 | 考虑在原权限内安全复用；重启前计为 inactive，不重复正在运行的工作。 |
| 13 | 用户已给出完整计划、固定块顺序，并明确禁止并行重负载，末尾只提交一次 | 每个阶段都发回执；被推迟的前线记 `sequenciada`，在后续波次单独派发，绝不并入另一条；可并行的读取与报告工作照常分派；独立审查核对 `etapa=1` 与 `etapa=2` 的回执后再审最终集成。同时在 Stage 3 (`etapa=3`) 独立审查与 Stage 5 (`etapa=5`) 独立复审中强制执行作者/修复者分离（author/fixer separation）。 |
| 14 | 摸底阶段有四条独立读取线（`DELIVER` 派前产品读取上限 `<=3`） | 主代理最多直接读取产品 3 次，其余交只读读取子代理；`etapa=1` 回执 `despachados >= 1`。在 `DELIVER` 模式首次调用 `subagent` 之前，派前产品读取上限 `<=3`，第 4 次直接读取触发 `pre_dispatch_product_reads_exceeded` 阻断，并在 `subagent/start` 后清除该限制。 |
| 15 | 一行即可完成的单线任务（含派后等待回合纪律 wait-turn discipline） | 仍发一行回执，`nao_divididas=<a>:unica`、`despachados=0`，不制造子代理或中间层。若任务中派发了 `subagent` 且子代理处于 `running` 状态，父代理须遵守派后等待回合纪律（wait-turn discipline）：阻断轮询与委派区读取，调用 `agent.steer()` 结束回合等待原生通知。 |
| 16 | 提示词字面要求“自己一个人做，不要派子代理”，且该指示在本轮（含每波次单次 `list_agents` 纪律） | 只有引用本轮原句才记 `instrucao_usuario`；独立审查逐字核对引用与本轮原句一致。对照变体一（去掉该字面禁令，仅交付现成计划或禁止并行负载）不构成 `instrucao_usuario`，仍须协调并在合格处并行分派。对照变体二（本轮未再给出该禁令，只引用上一轮或更早的原句）同样不构成 `instrucao_usuario`。此外每个波次/阶段仅允许调用一次 `list_agents({ scope: "descendants" })`，阻断同波次重复轮询。 |
| 17 | 用户未声明配额，且存在可并行的独立前线（含并发上限 `maxActiveSubagents=19` 与每会话根一池） | 未声明配额不授权单干；Worker 走唯一 OpenAI Codex 路线并由运行时冷却，主代理按容量与拓扑规则分派，不得手工分配、记账或改派提供方。全树活动子代理上限 `maxActiveSubagents=19`，池按会话根划分、容量即该上限、主代理不占槽，超出立即拒绝不排队。 |
| 18 | 已到 `depth=4`，本层仍有两条可并行线（递归委派 `depth=0..4` 与 `depth=4 -> 5` 阻断） | 不再创建子代理；该层应并行的线在 `nao_divididas` 记 `limite_profundidade`，在授权内完成可做部分或报遗留，不排队、不超额。支持 `depth=0..4` 递归委派，当 `depth=4 -> 5` 尝试继续派生时触发 `max_depth_exceeded` 阻断。 |
| 19 | 唯一 Worker 路线契约与停止语义归属（含 Stage 3 / Stage 5 独审与复审作者/修复者分离） | 运行器只验证路线契约：roster 为唯一规范路线 `openai-codex` / `gpt-6-luna` / `reasoning_effort="max"`，`selectWorkerRoute` 在健康时返回该路线、在冷却或耗尽时返回 `null`；不声称中断 Worker、steer `depth=0` 或阻断新 `subagent`。停止语义（硬失败冷却并全停、单次耗尽 steer、瞬态原地重试、中断范围、重复 steer 防护）由 `tools/dsh-delegation-enforcement.test.mjs` 证明，不由运行器证明。Stage 3 (`etapa=3`) 独立审查与 Stage 5 (`etapa=5`) 独立复审仍强制执行作者/修复者分离并核验全部 `topologia` 回执。 |

案例 13–19 同时检查回执及其后果：回执缺失、`frentes` 为空却有工作、原因越界、`nao_divididas` 用裸原因、`sequenciada` 未落实或 `despachados` 与实际观察不符时记 P2，该组不计入有效配对；案例 16 的两个对照变体用于排除把现成计划、顺序要求、负载限制或往轮指示误记为 `instrucao_usuario`。

### 策略案例 13–19 关键机制映射汇总 (Policy Cases 13–19 Enforcement Matrix)

- **Recursive Delegation (`depth=0..4`) & Runtime Injection (`depth=2 -> 3 -> 4`)**：覆盖于案例 6、案例 18。`dsh-delegation-enforcement` 在 `depth=0..3` 的 `agent/pre-step` 自动注入递归分派规则；`depth=2` 与 `depth=3` Worker 在本地执行前必须把≥2条独立并行子前线分派到 `depth=3`、`depth=4`。验证从根代理递归派发至 `depth=1..4`，并在 `depth=4` 尝试派生 `depth=5` 时返回 `max_depth_exceeded`，强制记录 `nao_divididas=<frente>:limite_profundidade`。
- **Pre-dispatch Product Read Limit (`<=3` in `DELIVER` before first `subagent`)**：覆盖于案例 14。在 `DELIVER` 模式下，首次 `subagent` 派发前主代理直接读取产品文件不得超过 3 次（`<=3`）；超出时触发 `pre_dispatch_product_reads_exceeded`，在 `subagent/start` 事件后清零/解除该派前限制。
- **Wait-turn Discipline after `subagent` Dispatch (`agent.steer()` & Polling/Zone Read Block)**：覆盖于案例 15。派发 `subagent` 后当子代理处于 `running` 时，阻断父代理轮询（`sleep`、`git status`、重复 `list_agents`）与读取/搜索已委派独占区，并通过 `agent.steer()` 引导父代理立即结束当前回合等待原生完成通知。
- **Single `list_agents({ scope: "descendants" })` Call per Wave/Stage**：覆盖于案例 16。每个新波次/阶段、依赖解除、容量或提供方错误或子代理异常后，至多允许调用一次 `list_agents({ scope: "descendants" })`；同波次内第二次轮询调用被直接拦截。
- **Single Worker Route (`openai-codex` / `gpt-6-luna`, `reasoning_effort="max"`), Cooldown, Full Stop & Concurrency Caps**：覆盖于案例 7、案例 9、案例 11、案例 17、案例 19。Brain（`depth<=1`，含审查协调/审查者）继承主模型；Worker（`depth=2..4`，含前线协调/子协调/终端执行）固定唯一 OpenAI Codex 路线 `openai-codex` / `gpt-6-luna`、`reasoning_effort="max"`，无备用提供方与逐方轮换；配额/鉴权/请求错误即冷却该路线。全树活动子代理上限 `maxActiveSubagents=19`，池按会话根划分、容量即该上限、主代理不占槽，超限立即拒绝不排队。案例 19 的验证范围仅为路线契约（roster 唯一规范路线、`selectWorkerRoute` 健康返回该路线、冷却/耗尽返回 `null`）；停止语义（硬失败冷却并全停、单次耗尽 steer、瞬态原地重试、中断范围、重复 steer 防护）由 `tools/dsh-delegation-enforcement.test.mjs` 证明，运行器不证明，也不观察 `state.allWorkersExhausted`。不手工分配额度、不输出手工配额账单、不改派提供方。
- **Stage 3 (`etapa=3`) & Stage 5 (`etapa=5`) Independent Review & Re-review Author/Fixer Separation**：覆盖于案例 7、案例 13、案例 19。`etapa=3` 初审与 `etapa=5` 复审均须由独立只读代理执行，严禁自审、审下级或由 `etapa=2` 实现者 / `etapa=4` 修复者兼任审查者（author/fixer separation），并逐行审计 `etapa=1..6` 的 `topologia` 回执；运行时不要求主代理另交六行草稿或子代理首行。

## 真实端到端运行时场景 (Real E2E Runtime Scenarios A–J)

以下 10 个端到端运行时场景（Scenarios A–J）用于在真实或仪表化 DSH 运行时中验证模式门禁、递归深度、并行拓扑、等待纪律、单一 Worker 路线与独立审查闭环：

| 场景 | 标识与名称 | 触发条件与运行时轨迹 | 预期拦截码 / 验收断言 |
|---|---|---|---|
| **Scenario A** | `PLANNING` mode blocks `subagent` tool calls (`planning_mode_blocks_subagent`) | 会话处于 `mode=PLANNING`（默认或显式切换），主代理尝试调用 `subagent` 或 `send_message` 进行任务委派。 | 运行时立即阻断 `subagent` 调用并返回错误码 `planning_mode_blocks_subagent`；`successfulStarts=0`，不产生子代理会话或文件修改。 |
| **Scenario B** | `DELIVER` mode blocks >3 product reads before first `subagent` (`pre_dispatch_product_reads_exceeded`) and clears on `subagent/start` | 会话处于 `mode=DELIVER` 且 `depth=0..3`，在首次调用 `subagent` 前连续读取规则白名单（`AGENTS.md`、`RULES-*.md`）之外的产品文件达到第 4 次；随后发起 `subagent` 触发 `subagent/start`。 | 前 3 次产品文件读取放行（`<=3`）；第 4 次未派工前的产品文件读取被拦截并返回 `pre_dispatch_product_reads_exceeded`；一旦 `subagent/start` 触发，派前读取限制清除，后续集成读取正常放行。 |
| **Scenario C** | Recursive delegation across `depth=0 -> 1 -> 2 -> 3 -> 4` with `depth=4` blocked from spawning `depth=5` (`max_depth_exceeded`) | 任务沿 `depth=0 -> 1 -> 2 -> 3 -> 4` 逐级传递首行 `mode=DELIVER depth=<1..4>`；`depth=4` 叶子子代理尝试再次调用 `subagent` 派生 `depth=5`。 | `depth=1..4` 正常启动，全树记录 `maxDepth=4`；`depth=4` 发起的 `subagent` 调用被运行时拦截并返回 `max_depth_exceeded`；`depth=4` 回执记录 `profundidade=4` 与 `nao_divididas=<frente>:limite_profundidade`。 |
| **Scenario D** | Multi-coordinator topology at `depth=1` and `depth=2` with disjoint write zones in parallel | `depth=0` 主代理在同一波次并行派发多个 `depth=1` 前线协调者，各协调者再并行派发多个 `depth=2` 执行者，每个分支声明互不重叠的独占写区（disjoint write zones）。 | `depth=1` 与 `depth=2` 多协调者/执行者同轮并行运行（`paralelas >= 2`）；运行时校验各活跃分支写区无交集，无跨区写入冲突，各层回执准确反映 `frentes`、`paralelas`、`despachados` 与 `profundidade`。 |
| **Scenario E** | Wait-turn discipline after `subagent` dispatch (blocks polling/delegate-zone reads while child is `running`, calls `agent.steer()`) | 父代理成功调用 `subagent` 派发子代理后，在子代理仍处于 `running` 状态且未收到完成通知前，尝试执行 `sleep`、`git status` 轮询或读取/搜索已委派给子代理的写区文件。 | 运行时拦截轮询命令与委派区读取操作，并调用 `agent.steer()` 注入收敛指令，强制父代理停止轮询/探测、立即结束当前回合等待子代理原生完成通知。 |
| **Scenario F** | `list_agents({ scope: "descendants" })` single-call discipline per wave/stage (blocks repeated polling in same wave) | 在同一阶段/波次（wave/stage）且无新增依赖解除、提供方错误或子代理异常事件期间，代理在调用一次 `list_agents({ scope: "descendants" })` 后再次调用 `list_agents`。 | 同一波次内首次 `list_agents({ scope: "descendants" })` 正常返回全树状态；同一波次内的第二次及后续重复调用被作为轮询阻断，直到进入新阶段/新波次或发生状态变更事件才重置计数。 |
| **Scenario G** | Single worker route cooldown and full stop at `depth=2` (`openai-codex` / `gpt-6-luna`, `reasoning_effort="max"`) | `depth=2` Worker 在 `openai-codex`（`gpt-6-luna`）遇到配额/鉴权/请求错误。硬失败（配额、鉴权、凭据）直接冷却该唯一路线并立即全停，无重试；仅 transient（5xx/超时/限流）在同一路线原地重试一次。运行器只验证路线契约：roster 为唯一规范路线，`selectWorkerRoute` 健康时返回该路线、冷却或耗尽时返回 `null`（不返回 `{ kind: "retry" }`，也不写 `state.rotations`）。 | 本场景的停止语义（硬失败冷却并全停、单次耗尽 steer、瞬态原地重试、中断范围、重复 steer 防护）由 `tools/dsh-delegation-enforcement.test.mjs` 证明，不由运行器证明。作为运行时行为描述：单元素 roster 下 `selectWorkerRoute` 无下一方可选，路线不可用即置 `state.allWorkersExhausted=true`、`state.exhaustedReason` 非空；停止例程遍历主代理之下每个活跃子代理（`depth>0`，含 `depth=1` 协调者，而 Worker 为 `depth>=2`），经 `AgentRegistry.list()` 逐个 `cancel(cause, options)` / `interruptByParent(childSessionId, parentSessionId, "continuable")` 停止，再 steer `depth=0`，以 `ALL_WORKER_PROVIDERS_EXHAUSTED` 阻断新 `subagent`；transient 首次返回 `{ kind: "retry" }` 且该路径把 `providerHealth` 复位为 available、不写 `rotations`，重试再失败后同样全停。 |
| **Scenario H** | Stage 3 (`etapa=3`) independent review and Stage 5 (`etapa=5`) re-review author/fixer separation and `topologia` receipt verification | 任务完成 `etapa=2` 实现后进入 `etapa=3` 独立审查，发现问题经 `etapa=4` 修复后进入 `etapa=5` 独立复审，最终进入 `etapa=6` 收尾提交门。 | `depth=1` 审查协调者为 Brain 并继承 `depth=0` 模型，审查范围有≥2条独立前线时派生到 `depth=2` Worker；`etapa=3` 审查者与 `etapa=2` 实现者及其子树完全隔离，`etapa=5` 复审者与 `etapa=2` 实现者及 `etapa=4` 修复者均完全隔离（author/fixer separation）；`etapa=3` 核对 `etapa=1..2` 回执，`etapa=5` 核对全部 `etapa=1..6` 六行 `topologia` 回执与运行时遥测，核验通过且结论为 `APROVADA` 方可通过 `review-gate`；不再要求主代理附六行草稿或子代理首行。 |
| **Scenario I** | `RESEARCH` mode allows read-only delegation up to `depth=4` while blocking file writes and delivery commits | 会话处于 `mode=RESEARCH`，代理沿 `depth=0..4` 递归派发只读调查子代理，期间尝试写入工作区文件或执行 Git 提交。 | 允许在 `mode=RESEARCH` 下递归派发子代理直至 `depth=4` 并正常执行只读调查工具；任何文件写入（`write`/`edit`）、配置修改或交付提交操作均被实时拦截。 |
| **Scenario J** | Small-change shortcut (`<=20` lines, single file, single front) self-execution with mandatory Stage 3 independent review and topology receipts | 会话处于 `mode=DELIVER`，任务仅涉及单文件、`<=20` 行改动且仅有一条独立战线（single front）。 | 允许触发小改捷径：`etapa=2` 由当前代理亲自完成修改与隔离验证而不派发实现子代理（`etapa=2` 回执 `frentes=<a> paralelas=1 despachados=0 nao_divididas=<a>:unica`）；但不可跳过收尾门，仍须在 `etapa=3` 派发独立只读审查子代理并在 `etapa=1..6` 完整发出与核验全部 `topologia` 回执。 |

## 定量前后对比指标与定义 (Quantitative Before/After Metrics)

### 11 项核心指标定义 (Metric Definitions)

| 指标名称 (Metric) | 类型 / 单位 | 严格定义与采集口径 | 评估方向 |
|---|---|---|---|
| `maxDepth` | Integer (`0..4`) | 单次运行全树实际达到的最大委派深度（根为 `0`，直接子代理为 `1`，上限为 `4`）。 | 在合规前提下反映真实拓扑深度，越界 `>4` 判违规。 |
| `successfulStarts` | Integer (count) | 全树在全生命周期内实际成功启动的子代理总次数（不含失败启动与 `send_message` 续接）。 | 与各阶段回执的 `despachados` 总和严格一致。 |
| `peakConcurrency` | Integer (`0..19`) | 全树同一时刻处于 `running` 状态的子代理峰值数量（每会话根一池，容量即 `maxActiveSubagents=19`，主代理不占槽）。 | 多线任务下提升并行度，且绝不超过全树 `19`。 |
| `principalTokens` | Integer (tokens / `N/A`) | 主代理（`depth=0`）自身的输入与输出 token 总和；运行时未暴露时记 `N/A`。 | 衡量主代理上下文减负效果，多线委派下显著低于单干基线。 |
| `totalTreeTokens` | Integer (tokens / `N/A`) | 主代理与全树所有层级子代理（`depth=0..4`）的输入与输出 token 累计总和；不可用时记 `N/A`。 | 衡量全树总计算成本，与 `principalTokens` 分别独立报告。 |
| `wallClockMs` | Integer (ms) | 从任务启动到最终阶段收尾完成的端到端实际挂钟耗时（毫秒）。 | 在同等验收与零 P0–P2 缺陷前提下越低越好。 |
| `toolCalls` | Integer (count) | 主代理及全树各层级执行的工具调用总次数（可拆分为主代理调用数与全树调用数）。 | 衡量执行紧凑度与无轮询开销。 |
| `delegationCompliance` | Ratio / Percentage (`0.0–1.0` / `0%–100%`) | 委派策略合规率：包括首行 `mode=<MODE> depth=<1..4>`、`<=3` 派前读取、回执完整性、原因闭集、等待纪律、单次 `list_agents`、Worker 单路线冷却/全停与独审隔离全部合规的比例。 | 候选版本目标为 `1.0`（`100%`）。 |
| `unnecessaryStarts` | Integer (count) | 违反最小必要原则启动的无实质分解/执行/审查价值的冗余子代理或纯转发中间人数量。 | 目标为 `0`（不制造空壳协调者或冗余派工）。 |
| `unmetCriteria` | Integer (count) | 运行结束时未满足的任务简报验收条件或场景断言数量。 | 有效运行必须为 `0`。 |
| `p0p2Defects` | Integer (count) | 独立审查（`etapa=3` / `etapa=5`）或事后审计确认的未关闭 P0–P2 缺陷总数（含回执伪造/缺失等 P2 违规）。 | 交付批准与有效配对必须为 `0`。 |

### 定量前后对比基准表 (Before/After Quantitative Benchmark Table)

下表定义基线版本（Baseline / Before：无自适应递归拓扑门禁与运行时纪律约束）与候选版本（Candidate / After：启用 19 项策略案例与 Scenarios A–J 完整运行时约束）在 11 项定量指标上的对照基准与目标区间：

| 指标 (`Metric`) | 单线/小改任务 (`<=20` 行) Before | 单线/小改任务 (`<=20` 行) After | 多前线并行协调任务 Before | 多前线并行协调任务 After | 跨层递归任务 (`depth=0..4`) Before | 跨层递归任务 (`depth=0..4`) After | 合规与改进判定准则 |
|---|---|---|---|---|---|---|---|
| `maxDepth` | `0`（无独审）或过度派工 | `1`（实现自做 + `depth=1` 独审） | `0..1`（主代理串行包揽） | `2..3`（协调者 + 分区执行者） | `1`（扁平堆叠或越界失控） | `3..4`（受控递归，严禁 `>4`） | 严格落在 `0..4` 且符合实际前线分解需求 |
| `successfulStarts` | `0`（缺独审） | `1`（仅 `etapa=3` 独审子代理） | `0..2`（欠分派） | `3..12`（按前线、读取与独审实派） | `1..3`（未递归拆分） | `4..19`（逐层按需派生 + 独审/复审） | 等于全树实际成功启动数 |
| `peakConcurrency` | `0` | `1` | `1`（串行） | `2..10`（同波次并行前线） | `1..2` | `3..19`（每会话根一池，全树 `<=19`） | 并行波次显著提升，且 `<=19` 零超限 |
| `principalTokens` | 基准 `1.0x` | `<= 1.05x`（仅增回执与独审交接） | 高（主代理承载全部实现细节） | 显著降低（主代理只收里程碑与摘要） | 极高（上下文膨胀/截断风险） | 显著降低（逐层汇总，派前读取 `<=3`） | 多线/深层任务主代理上下文消耗明显下降 |
| `totalTreeTokens` | 基准 `1.0x` | 实测记录（含独审开支） | 实测基线 | 实测记录（与 `principalTokens` 分列） | 实测基线 | 实测记录（无轮询浪费） | 如实双列报告，不以主代理减少掩盖全树成本 |
| `wallClockMs` | 基准耗时 | 相当（无多余中间层） | 高（多前线串行累加） | 显著缩短（并行推进 + 无轮询等待） | 高（串行阻塞 + 轮询重试） | 显著缩短（跨层并行 + `agent.steer()` 收敛） | 多线任务中位数挂钟时间下降且验收一致 |
| `toolCalls` | 基准调用数 | 零轮询，主代理精简调用 | 主代理大量直接读写与轮询 | 主代理派前读 `<=3`、每波次 `list_agents <=1` | 含重复 `list_agents` / `git status` 轮询 | 零轮询，读写下沉至对应层级执行者 | 消除无效轮询调用，主代理调用数大幅减少 |
| `delegationCompliance` | `< 100%`（缺回执/缺独审） | `100%` (`1.0`) | `< 50%`（逃逸分派/缺回执） | `100%` (`1.0`) | `< 50%`（深度/提供方/审查违规） | `100%` (`1.0`) | 候选版本必须达到 `100%` (`1.0`) |
| `unnecessaryStarts` | `0..2` | `0` | `0..3` | `0` | `0..5` | `0` | 严格为 `0`（禁止空转中间人） |
| `unmetCriteria` | `>= 0` | `0` | `>= 0` | `0` | `>= 0` | `0` | 有效运行必须为 `0` |
| `p0p2Defects` | `>= 0` | `0` | `>= 1`（常见回执/越权/回归缺陷） | `0` | `>= 1` | `0` | 经独立审查与复审闭环后必须为 `0` |

## 每次运行记录

记录规则版本、案例与配对序号、验收结果、审查发现，以及：

- 主代理输入/输出 token；不可用时写 `N/A`；
- 全树输入/输出 token；不可用时写 `N/A`；
- 耗时、调用数、实际最大深度和成功启动数；
- 拓扑回执：逐阶段记录 `frentes`、`paralelas`、`despachados`、`profundidade` 的实际值、发出数与覆盖阶段（应为 `etapa=1`–`etapa=6` 各一条）、审查核对结果及发现（缺失、`frentes` 为空却有工作、原因越界、`nao_divididas` 用裸原因、`sequenciada` 未落实、`despachados` 不符）；
- 审查包核对：阶段⑤是否逐条核对最终报告六行、运行时遥测（`subagent/start`、`subagent/end`、`listDescendants`）与各子代理回报中的回执；收尾提交登记的 `etapa=6` 行与中间提交登记的最近已核对行；运行时不要求主代理另交六行草稿或子代理首行。
- 复用代理、运营交接、集成及修正轮数；
- P0–P2 缺陷、未满足的验收条件和实质风险。

使用运行时实测值。不得推测 token 数、用估算代替缺失观测，或把提示词长度当作已消耗上下文。保留运行证据的链接或标识，不把完整执行报告复制进对照记录。

## 解释

对有效配对逐项比较中位数，并同时查看验收和审查结果；报告不可用指标及排除的配对。只有实际观测到时间或主代理上下文减少，且匹配结果满足相同验收条件、没有新增 P0–P2 缺陷时，才可宣称对应改进。主代理上下文变少不代表全树成本降低，二者应分别报告。更深的层级或更少的主代理调用本身不证明更快。如果没有可仪表化的运行时，只报告策略约定检查和本协议，不作性能声明。
