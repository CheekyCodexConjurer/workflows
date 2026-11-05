# Delegation enforcement probe protocol

本文件定义一个可复现的进程内 enforcement 探针。默认 `maxDepth=2`，depth=2 为终端；探针不是 DSH 任务基准，也不比较模型表现。

## 证据边界

运行器加载仓库中的真实 enforcement 插件，通过 Cordis-compatible harness 触发事件。它不启动 DSH、模型或 Worker；任务、拓扑和 workfront ID 由 fixture 提供。

因此：

- successfulStarts、实际观察到的并发峰值、最大深度、工具拒绝码和 runtime workfront 路径，只描述本次 harness 执行。
- harnessElapsedMs 只计探针自身开销，不能解释为任务耗时，也不能用来宣称提速。
- 任务挂钟时间、主代理与全树 token、provider spend、工作质量、P0–P2 数量和独立审查结论均为 N/A。
- `--compare-ref=HEAD` 可将 Git revision 中的 enforcement 插件与工作树插件分别装入同一探针流程，比较 hook 行为；这不是 live DSH 任务比较。
- fixture 声明的 workfront 路径互不重叠，只证明 enforcement 处理了这些声明。它不能证明模型会选出同样的分解或产出正确结果。

禁止从 prompt 长度估算 token 或费用，从定时等待推算任务耗时，或从 fixture 的预设结果推断质量。N/A 必须保留为 N/A。

## 探针场景

| 场景 | Fixture 行为 | 可观察的通过条件 |
| --- | --- | --- |
| atomic_single_line | 为单一、原子、单行 workfront 注入规则并提交该阶段回执，不申请子代理。 | 没有成功的 subagent/start，也没有要求无谓拆分的 steer。 |
| principal_assessment_without_lexical_cues | 使用未包含“独立前线”提示词的宽任务 brief，不提供计划或回执后结束主代理回合。 | 候选版本把缺计划的评估记为 `WORKFRONT_PLAN_REQUIRED` advisory；不因缺计划 steer，也不强制启动子代理。基线可显示旧词面检测的漏判。 |
| three_independent_fronts | 用三个不同的 front ID 声明并启动三个独立兄弟前线，在结束前保持所有 session 运行。 | 三个启动均由插件 hook 放行；运行时路径不同且互不为祖先；测得并发峰值至少为两个；结束事件与启动事件可分别统计。Fixture 自己声明这些范围独立。 |
| mission_wide_wave_dispatch | 六个顺序阶段每阶段派出三个 coordinator；第一波的三个 coordinator 各再派一个 depth=2 子前线。每波结束前关闭已启动的 session 和阶段回执，累计成功 dispatch 为 21。 | 累计 dispatch 大于 20 且没有 `ACTIVATION_LIMIT_REACHED`；六个主阶段和三个递归阶段均有有效关闭回执，所有 start 均对应 end；每个 orchestrator 的每阶段不超过三条前线。探针只验证跨阶段累计 dispatch，不测试大规模同时并发。 |
| hybrid_role_enforcement | 根代理派执行者和协调者到 depth=1，协调者、执行者及独立 reviewer 在各自 scope 内派 depth=2 子前线；depth=2 为终端。审查者还尝试写入、扩树与非 reviewer 委派。 | 运行时持久化 principal/coordinator/executor/reviewer，层级为 0→1→2；`depth<2` 执行者下拆放行，仅记 `ROLE_DELEGATION_DENIED` advisory 而不阻断；审查者在 `next()` 前被拒绝写入与非 reviewer 委派，只读且与作者分支独立。Fixture 不产生模型质量结论。 |
| duplicate_workfront_advisory | 启动并结束一个 workfront，再以相同 brief 和路径申请一次。 | 第二次调用被放行并产生第二个 start，同时记录一条 `DUPLICATE_WORKFRONT_ASSIGNMENT` advisory；不拒绝、不 steer。 |
| hierarchy_depth_two | 根代理在 depth=0 派出 depth=1 coordinator 和 executor；coordinator 再派三个 depth=2 terminal executor，并尝试由 depth=2 派生 depth=3。 | 0→1→2 均有实际 start；depth=2→3 在插件 `next()` 前以 `DEPTH_LIMIT_REACHED` 拒绝且无 start；两个已声明阶段都正确收尾。Fixture 树只验证边界，不是策略要求的固定树形。 |
| independent_review_path | 先启动并结束实现者，再启动一个单独、只读、同级的集成审查 session。 | reviewer 与 author 是不同 session，reviewer 不在 author 的子树中，且具有只读标记。审查 verdict 和结果质量仍为 N/A。 |

场景只能在对应断言从实际事件、session 或插件拒绝中观察到时标 PASS。行为相反为 FAIL；hook 或遥测无法提供证据为 UNVERIFIED；插件未加载时为 NOT_RUN。一个场景通过不代表模型自主选择了正确决策。

## 记录字段

| 字段 | 来源 | 解释 |
| --- | --- | --- |
| successfulStarts / successfulEnds | harness 收到的 subagent/start 与 subagent/end | harness 中实际创建并结束的子代理数，不是 DSH live telemetry。 |
| peakConcurrency | start/end 之间仍运行的 harness session 数 | 进程内 fixture 的并发峰值，不是生产 ActivationPool 用量。 |
| maxObservedDepth | 成功启动 session 的 depth | 此 harness 运行中实际创建的最深子代理。 |
| denialCodes | 插件拒绝或模拟 native 限制的结果 | 需连同 source 字段辨别插件决定和 harness fallback。 |
| frontPaths | 插件 enforcement state 中的路径 | 只核对 ID 路径去重，不对语义独立性作判断。 |
| harnessElapsedMs | performance.now() 包围探针执行 | 探针本身的时间，仅用于排查运行异常，不用于任务性能比较。 |
| taskWallClockMs、tokens、providerSpend、quality、p0p2Defects | 未启动 DSH 或模型 | N/A。不得替换为估算值或 fixture 常数。 |

active concurrency 是同时运行数；successfulStarts 是全生命周期启动总数，两者不可互相替代。策略没有最低启动数，也没有累计 dispatch 的 20 次总量上限；每个 orchestrator 每阶段最多并行三条前线，阶段收尾后可继续新波。Runner 的 harness admission ceiling 与插件的 `ABSOLUTE_MAX_ACTIVE_SUBAGENTS` 均为 999。当前波次场景累计 dispatch 21 次、峰值并发四，只验证跨阶段累计和波次收尾，不测试大规模同时并发；probe 计数也不是吞吐或质量目标。

## 固定版本的 fixture 对照

仓库内可运行 `node tools/delegation-benchmark-runner.mjs --compare-ref=HEAD`，对同一组确定性 fixture 分别执行 baseline 与 candidate 插件，记录启动数、并发峰值、深度、拒绝码及 hook 断言。报告固定 baseline commit，并保存 baseline 插件、candidate 插件和 runner 的 SHA-256，便于确认比较对应的具体内容。结果写入 `.local/benchmarks/delegation-benchmark-comparison.*`。这只是插件在 fixture 上的行为对照，不是实际 DSH 任务比较，也不证明模型分解、产出质量或真实速度。

要比较任务时间、token、费用与质量，仍须在真实 DSH 中分别运行冻结的 baseline 与 candidate，保持任务 brief、接受标准、模型、提供方、工具权限、仓库起始状态与运行时配置相同。报告必须标明两版的 revision 和运行证据。

从 DSH telemetry 采集成功启动/结束、最大深度、并发峰值和拒绝码；只在 provider 或 runtime 实际提供时报告 token 与费用。端到端时间取任务真实开始到验收完成。让实现者以外的审查者用同一标准评估两版输出及 P0–P2 缺陷。运行数、排除项和不可观测指标都要明示；没有匹配的 live evidence 时，性能和质量结论均为 N/A。

## 运行结果文件

命令行运行器把 JSON 与 Markdown 探针结果写入 .local/benchmarks。输出包含执行边界、每场景 PASS/FAIL/UNVERIFIED/NOT_RUN 和实际观察值；它不会读取 DSH session store 或声称产生 live telemetry。
