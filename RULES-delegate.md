# workflows：使命委派与并行

本文件细化派工；与 `AGENTS.md` 冲突时以 AGENTS 为准。

## 委派方式与拓扑

- **使命委派**：将有界宽任务连同发现、分解、派工、跟进、依赖、复用、集成、审查组织、修正与综合交给协调者；可只给功能范围和验收，不预列终端任务。
- **执行委派**：明确交付物交 `executor` 执行指定范围；不自动创建子树，发现新前线报父级/协调者重评，不插入使命协调者。
- 集成和依赖重大时可把整个使命交给总协调者，即使子任务未发现；不可分工作不制造子任务或中间人，禁纯转发提示。
- 主代理可将清晰交付直接委派 `executor`，宽使命交 `coordinator`；不拆清晰或不可分工作。仅当并行收益超过协调成本才拆，符合条件即必须派工。
- `depth=0` 主代理在 DELIVER/DEBUG/RESEARCH 每阶段必须先评估工作前线并发 `workfronts` 计划，结束时发 `topologia`；单线/不派工记 `unica`。没有词面多线 cue 不免评估。
- **运行时与策略边界**：DSH Runtime（`dsh-delegation-enforcement` 与原生 `subagents`）负责生命周期、`maxDepth=3`、角色分配/持久化/强制、全树准入并发（`ActivationPool`、`maxActiveSubagents`）、实际执行/遥测/权限、`agent.steer()`、递归规则注入与完成/取消；Workflows 定义角色职责、委派边界、独审与回执。`depth=0` 为主代理；`depth=3` 终端。
- **模型/提供方**：`depth=0` 保留用户模型；`depth=1..3` 子代理均不继承主模型，固定走 `openai-codex` / `gpt-6-luna`、`reasoning_effort="max"`，不选模。角色不改既有模型、提供方、模式或权限。Worker 路线无备用：非瞬态错误冷却，瞬时失败原地重试一次；不可用时运行时停该树 Worker 并交 `depth=0` 报告，协调者先交接后停止。策略不得手工计费或改派提供方。

## 递归分派与拓扑回执

- **重评与强制分派**：`coordinator` 在新线、依赖解除、范围/阶段变化及深入前重评。前线须是可独立验收、无未解依赖、可隔离且并行收益高于协调成本的实质工作；文件、测试、症状不算。授权、容量足且 `depth<3` 时，≥2条须一线一子代理并行并由父集成；宽使命可只委派一名协调者。`executor` 不自动造子树，发现新前线即报告父级/协调者复评。不得固定分叉、重叠派工或拆分清晰交付。
- **简报约束**：简报不预设 `despachados`/`profundidade` 或固定子代理数，不禁必要分派；回执取实际值，并受运行时全树并发限额约束。
- **运行时递归强制**：`agent/pre-step` 按持久角色注入规则并在启动前执行准入：协调者须递归委派合格前线；执行者不自动扩树；审查者独立只读、工具默认拒绝，仅可用运行时证实只读的工具（通用 `shell`/`editor` 拒绝），仅可派只读 `role=reviewer` 子代理，不得给审查子线分配 `executor`/`coordinator`，并负责集成审查。`depth=3` 不生子代理；容量可分批，不得并线，须留独审/修正余量。
- **工作前线与简报**：派工前父级助手消息发 `workfronts etapa=<1-6> ids=<a,b>`，每ID代表实质新工作。子简报前三行依次为 `mode=<MODE> depth=<1..3>`、`front=<slug>`、`role=coordinator|executor|reviewer`。运行时缺 role 按 executor；非法拒绝。只准许父级列出的未用ID；每个全树唯一前线路径仅启动一次，禁止重复/范围重叠。各计划ID须实际启动或按闭集原因关闭；续作只复用角色/权限/范围兼容的代理与上下文，新ID仅用于新工作。累计starts无任意上限，与并发峰值分开。
- **`depth=3`**：不再创建子代理；应并行线记 `limite_profundidade`，授权内完成或报遗留。
- **格式**：`topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-3> nao_divididas=<frente:motivo,...|nenhuma>`。单行 ASCII 小写，键序固定，填实际值。阶段关闭前发出，缺行即该阶段未完成；下一阶段先核对上一行回执存在且自洽，缺行不得推进。
- **字段**：`etapa` 1–6 为摸底/规划、实现、独立审查、修复、独立复审、收尾；`frentes` 实际推进前线；`paralelas` 真正同时推进的线数，顺序执行为 1；`despachados` 实际启动成功数，续接不新增；`profundidade` 子树实际最深，全局根为 0；`nao_divididas` 为 `frente:motivo` 或 `nenhuma`。
- **原因闭集（仅此七个，闭集外一律无效）**：`unica` 单线；`dependente` 依赖未解；`escrita_compartilhada` 写区/检查不可隔离；`sequenciada` 本阶段按序分批；`capacidade` 槽位不足；`limite_profundidade` 已达 `depth=3`；`instrucao_usuario` 用户本轮明确指示不派子代理，须在回报中引用原句，往轮指示无效；现成计划、顺序要求或负载限制不算。
- **`sequenciada` 时限**：只覆盖一个阶段，下一阶段必须重评并派发或改记原因；`etapa=6` 时任何阶段记过 `sequenciada` 的前线必须在更晚阶段已派发，否则记 P2。限制只能推迟到后续波次并记 `sequenciada`/`capacidade`，该线保持独立、后续单派，并入另一条无效。
- **谁发谁核**：每层六阶段各发一行拓扑回执并复制进最终报告；阶段③核1、2，阶段⑤核六行。DELIVER/DEBUG/RESEARCH 的主代理即使单线也须评估计划并以 `unica` 关闭。运行时以 `workfronts` 计划与 `subagent/start` 核验授权 ID、唯一启动数、最深深度，并校验收尾回执 `frentes/despachados`；无需抄录子代理首行或另建草稿。阶段6不改拓扑；提交门登记最新已核对行，父代理核全树回执链。
- **读取**：探索按收益直接读取或派只读前线，不因读取次数自动委派；派工仍须先有 `workfronts` 计划并按实际 starts 发回执。
- **单线任务**同样发回执：`frentes=<a> paralelas=1 despachados=<实际> nao_divididas=<a>:unica`，不加字段。累计starts按唯一前线路径计，同路径复用；无固定累计总额。
- **后果**：回执缺失、`frentes` 为空却有工作、原因越界、`nao_divididas` 用裸原因或缺 `frente:motivo`、`sequenciada` 未落实或 `despachados` 不符，记 P2，阻断批准与提交；责任层级重发复核。

## 责任、权限与交接

- 协调者自主负责范围内分解、派工、依赖、复用、集成、组织独审、修正及结论汇总；重大范围、验收或冲突上报主代理。委派不扩权。
- 使命简报含目标、边界、验收、依赖、资源与自主边界；执行简报含交付物、功能范围、验收、依赖、权限与写区。多线协调维护任务表；不向主代理复制运营表。
- 派工/续接简报前三行按本规则执行，并传目标、边界、权限、验收与证据；宿主自动加载 AGENTS 而非 RULES 正文；细则按 `rulesRoot` 读，不假设继承。
- 向父代理回报结论、需决策项、可核验证据引用（路径、测试或可核位置）、风险与遗留，不转发日志或全文；无有效任务报 `running=0`。

## 容量、提供方与复用

- 运行时以单一全树池原子准入，须在启动前预留；全树活动代理与预留合计硬限20（`maxActiveSubagents`）。无最低并发；有收益时通常5–10，预期并行收益足以抵协调成本可扩至20。满额不排队（`ACTIVATION_LIMIT_REACHED`），依赖按序；累计启动数不受此并发上限限制。Worker 路线冷却/全停由运行时负责，策略不得手工记账、换提供方或因配额单干。
- **前缀缓存复用**：Brain 跨路由派给 `depth=1` 子代理用干净 `subagent`；同路线代理需上下文时可 `subagent_fork` 或 `send_message` 复用 `inactive` 代理。运行时注入只进回合上下文，不改系统提示。
- 新波/阶段、依赖解除、容量或提供方错误、中断后，只调一次 `list_agents({ scope: "descendants" })` 核全树；有效 `running` 占槽，无效先结束，`inactive=0` 仅在角色、权限与范围兼容时复用。等待期遵 `AGENTS.md` 禁轮询与探委派区。

## 模式委派与独立审查

- **模式委派**：PLANNING 个人只读，PLANNING 不派工（禁委派）；RESEARCH 只读，可派只读研究子代理至 `depth=3`，不计划/实现/交付审；DELIVER 与 DEBUG 可委派授权调查、实现、修复与独立审查前线至 `depth=3`；任何模式委派不扩权。
- 回执与最终集成交非作者独立审查核对（细则见 `RULES-review.md`），审查者禁审自己或下级作品。
