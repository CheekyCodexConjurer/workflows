# workflows：使命委派与并行

本文件细化派工；与 `AGENTS.md` 冲突时以 AGENTS 为准。

## 委派方式与拓扑

- **使命委派**：有界宽任务交协调者发现、分解、派工与集成；可仅给范围与验收。
- **执行委派**：明确交付物交`executor`执行；不自动造子树，新前线报父级重评，不插入使命协调者。
- 集成和依赖重大时整个使命交给总协调者，即使子任务未发现；仅限宽任务。不可分工作不制造子任务/中间人，禁纯转发。
- 宽使命交 `coordinator`。交付物/独占写区已映射且仅原子/小型单模块、少于5个文件、无多个交付物时，直派`depth=1` `executor`，不设协调中间层、写区无冲突；仅仍需发现并拆多个独立子域的宽子系统派`depth=1` `coordinator`。独审跨不同子域时派`depth=1` `role=reviewer`，审计`depth=2`隔离且无写冲突。
- **根代理门槛**：多交付物、多模块或≥5个文件的摸底映射/实现/修正必须派`depth=1` `coordinator`；误标`executor`运行时以`COORDINATOR_ROLE_REQUIRED`拒绝。
- `depth=0` DELIVER/DEBUG/RESEARCH主代理每阶段评估`workfronts`/`topologia`；单线记`unica`，无多线cue仍评估。
- **运行时与策略边界**：DSH Runtime（`dsh-delegation-enforcement`/原生`subagents`）管生命周期、`maxDepth=3`、`coordinator/executor/reviewer`持久角色、`ActivationPool`全树原子准入、执行/遥测/权限、`agent.steer()`、完成/取消；Workflows定角色、拓扑、独审、回执。`depth=0`主代理，`depth=3` 终端。
- **模型/提供方**：`depth=0` 保留用户模型；`depth=1..3` 子代理均不继承主模型，走 `openai-codex` / `gpt-6-luna`、`reasoning_effort="max"`，不选模。角色不改既有模型、提供方、模式或权限。Worker 路线无备用：非瞬态错误冷却；不可用时运行时停该树 Worker 并交 `depth=0` 报告，策略不得手工计费或改派提供方。

## 递归分派与拓扑回执

- **先计划后创建**：`depth=0`计划与创建调用必须分属回复；`depth>=1`有效计划须先于调用，可同回复授权。计划可提前发，也可与初始读取/检查分开。

- **重评与强制分派**：`coordinator` 在新线、依赖解除、范围/阶段变化及深入前重评。前线须可独立验收、无未解依赖、可隔离且并行收益高于协调成本；文件、测试、症状不算。授权、容量足且 `depth<3` 时，≥2条须一线一子代理并行。`depth=1..2` 的 `coordinator`/`reviewer` 向`depth=2..3`拆分时，每阶段限2–4条真实独立子域；不得按文件、函数、测试或症状拆，守`maxActiveSubagents=20`。`executor` 不自动造子树，新线报父级复评。不得固定分叉、重叠派工或拆分清晰交付。
- **简报约束**：简报不预设`despachados`/`profundidade`/子数，不禁必要委派；回执据实。给`depth<3` `coordinator`/`reviewer` brief禁写“不要创建子代理”或预填`despachados=0`/`nao_divididas=unica`（运行时以`BRIEF_FORBIDS_DELEGATION`拒绝）。`instrucao_usuario`仅限根`depth=0`用户直接指示，父代理给子代理的指示不适用。
- **运行时递归强制**：`agent/pre-step` 按持久角色注入规则并在启动前执行准入：coordinator递归派线，executor不派生；reviewer只读，仅派只读`role=reviewer`子代理并集成。工具默认拒绝，只准运行时证实只读；禁`shell`/`editor`/写改。`depth=3` 不生子代理；容量分批不并线，须留独审/修正余量。
- **初始递归指令**：`depth=1..2` `coordinator`/`reviewer`读盘前决定计划；运行时/brief注入：先发2–4条真实子前线，再同回复或后续回复并行派`depth=2..3`（计划先于调用且可同回复授权），综合并发`topologia`。
- **禁止懒惰唯一回执**：`depth=1..2`的`coordinator`/`reviewer`收到可分的多文件/多项范围，必须开2–4条真实独立子前线并派`depth=2..3`；禁以`despachados=0`/`unica`关闭（运行时以`MULTI_FRONT_DELEGATION_REQUIRED`阻断）；reviewer仅派只读`role=reviewer`。
- **工作前线与简报**：派工前发`workfronts etapa=<1-6> ids=<a,b>`。子简报前三行依次为 `mode=<MODE> depth=<1..3>`、`front=<slug>`、`role=coordinator|executor|reviewer`。只用父级未用ID，全树每路径仅启一次，禁重复/重叠。计划ID须启动或按闭集原因关闭；续作复用角色/权限/范围兼容代理，新ID仅新工作。starts不限，峰值另计。
- **`depth=3`**：不再创建子代理；应并行线记 `limite_profundidade`，授权内完成或报遗留。
- **格式**：`topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-3> nao_divididas=<frente:motivo,...|nenhuma>`。每个阶段关闭前发出回执，缺行即该阶段未完成，缺行不得推进；下一阶段先核对上一行回执存在且自洽。`depth=0`按使命`etapa=1..6`顺序推进；`depth=1..2`的`coordinator`/`reviewer`首次计划/回执可用本地`etapa=1`或当前使命活动`etapa`（如审查`etapa=3`），不补未参与的前置本地阶段。
- **字段**：`etapa` 1–6 为摸底/规划、实现、独立审查、修复、独立复审、收尾；`frentes`推进线；`paralelas` 真正同时推进的线数，顺序执行为 1；`despachados` 实际启动成功数，续接不新增；`profundidade` 子树实际最深，全局根为 0；`nao_divididas`=`frente:motivo`/`nenhuma`。
- **原因闭集（仅此七个，闭集外一律无效）**：`unica` 单线；`dependente` 依赖未解；`escrita_compartilhada` 写区/检查不可隔离；`sequenciada` 本阶段按序分批；`capacidade` 槽位不足；`limite_profundidade` 已达 `depth=3`；`instrucao_usuario` 用户本轮明确指示不派子代理，须在回报中引用原句，往轮指示无效；现成计划、顺序要求或负载限制不算。
- **`sequenciada` 时限**：只覆盖一个阶段，下一阶段必须重评并派发或改记原因；`etapa=6` 时任何阶段记过 `sequenciada` 的前线必须在更晚阶段已派发，否则记 P2。限制只能推迟到后续波次并记 `sequenciada`/`capacidade`，该线保持独立、后续单派，并入另一条无效。
- **谁发谁核**：每层六阶段各发一行拓扑回执并复制进最终报告；阶段③核1、2，阶段⑤核六行。DELIVER/DEBUG/RESEARCH 的主代理即使单线也须评估计划并以 `unica` 关闭。运行时以 `workfronts` 计划与 `subagent/start` 核验授权 ID、唯一启动数、最深深度，并校验收尾回执 `frentes/despachados`；无需抄录子代理首行或另建草稿。阶段6不改拓扑；提交门登记最新已核对行，父代理核全树回执链。
- **读取**：按收益直读/派只读线，不因读取次数自动委派；派工先有`workfronts`计划，按实际starts回执。
- **单线任务**同样发回执：`frentes=<a> paralelas=1 despachados=<实际> nao_divididas=<a>:unica`，不加字段。
- **后果**：回执缺失、`frentes` 为空却有工作、原因越界、`nao_divididas` 用裸原因或缺 `frente:motivo`、`sequenciada` 未落实或 `despachados` 不符，记 P2，阻断批准与提交；责任层级重发复核。

## 责任、权限与交接

- 协调者分解/派工/集成/独审/修正/总结；重大范围/验收/冲突上报主代理，委派不扩权。
- 使命简报含目标/边界/验收/依赖/资源/自主边界；执行简报含交付物/功能范围/验收/依赖/权限/写区。
- 宿主自动加载 AGENTS 而非 RULES 正文；细则按 `rulesRoot` 读，子代理不假设继承。
- 向父代理报结论、决策、可核验证据引用（路径、测试或可核位置）、风险/遗留；不转发日志/全文，无任务报`running=0`。

## 容量、提供方与复用

- 全树池原子准入、启动前预留；活动代理与预留合计硬限20（`maxActiveSubagents`）。满额不排队（`ACTIVATION_LIMIT_REACHED`），依赖按序。
- **前缀缓存复用**：Brain 跨路由派给 `depth=1` 子代理用干净 `subagent`；同路线代理需上下文时可 `subagent_fork` 或 `send_message` 复用 `inactive` 代理。
- 新波/阶段/中断后只调一次`list_agents`；`running`占槽，无效先结束。`inactive=0`仅角色、权限与范围兼容时复用；禁轮询/探委派区。

## 模式委派与独立审查

- **模式委派**：PLANNING 不派工（禁委派）；RESEARCH 只读，可派只读研究子代理至 `depth=3`，不计划/实现/交付审；DELIVER 与 DEBUG 可委派授权调查、实现、修复与独立审查前线至 `depth=3`；委派不扩权。
- 回执/集成由非作者独立审查；审查者禁审自己或下级作品（见`RULES-review.md`）。
