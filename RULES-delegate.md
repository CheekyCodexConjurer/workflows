# workflows：使命委派与并行

本文件细化派工；与 `AGENTS.md` 冲突时以 AGENTS 为准。

## 委派方式与拓扑

- **使命委派**：将有界宽任务连同发现、分解、派工、跟进、依赖、复用、集成、审查组织、修正与综合交给协调者；可只给功能范围和验收，不预列终端任务。
- **执行委派**：将明确交付物与功能范围交执行者；多条独立可并行线按递归规则拆分，单线直接执行，不插入使命协调者。
- 集成和依赖重大时可把整个使命交给总协调者，即使子任务未发现；不可分工作不制造子任务或中间人，禁纯转发提示。
- 简单或不可分直接执行；少量独立线平面委派；多条宽广前线设协调者。数量与层级按收益和容量定，禁绕过强制分派。
- **运行时与策略边界**：DSH Runtime（`dsh-delegation-enforcement` 与原生 `subagents`）负责生命周期、`maxDepth=4`、准入并发（`ActivationPool`、`maxActiveSubagents=19`、单池≤10）、实际执行、遥测（`subagent/start`、`subagent/end`、`listDescendants`）、权限强制、`agent.steer()` 停轮、`depth=0..3` 递归规则注入、Worker 提供方轮换及完成/取消；Workflows 策略负责使命/执行委派、层级协调职责（`depth=0` 主代理、`depth=1` 使命协调者、`depth=2` 前线协调/执行者、`depth=3` 子协调/执行者、`depth=4` 终端执行者）、战略决策边界、独立性判定、并行优先级、独审与 P0–P2 闭环及 `topologia` 回执。任何层级均可递归委派，`depth=4` 是上限而非目标；依赖按序。
- **Brain/Worker 路由**：`depth=0` 与 `depth=1` 一律为 Brain；`depth=1` 继承 `depth=0` 模型（含审查协调/审查者），故 Brain 不参与轮换。`depth=2..4` 一律为 Worker（含 `depth=2` 前线协调者、`depth=3` 子协调者、`depth=4` 终端执行者），统一 `DeepSeek V4.1 Flash`、`reasoning_effort="max"`。Worker 提供方按 `opencode-go`（`deepseek-v4.1-flash`）→ `command-code`（`deepseek/deepseek-v4.1-flash-fast`）→ `open-design`（`deepseek-v4.1-flash`）→ `openai-codex`（`gpt-6-luna`）顺序轮换；配额耗尽、并发上限或任何请求错误时，`dsh-delegation-enforcement` 立即切到下一可用提供方，并给故障方临时冷却，窗口恢复后可重新入选。四方同时耗尽或不可用时，运行时停止全部 Worker，把控制权交回 `depth=0`，由其报告全部 Worker 配额耗尽；不得据此单干、手工计费或改写提供方。委派首行只写 `mode=<MODE> depth=<1..4>`，不附带额度字段。

## 递归分派与拓扑回执

- **重评与强制分派**：深入前及发现新线、依赖解除、范围变化、进入新阶段时重评。`depth<4`、至少两条真实独立且无未解依赖的可并行线且权限容量够时，必须分派给直接子代理并负责集成；容量仅够分批则按批派发，不排队。子代理接任务后重复此评估至 `depth=4`。
- **递归注入（depth=2 -> 3 -> 4）**：`dsh-delegation-enforcement` 在 `depth=0..3` 的 `agent/pre-step` 自动注入递归分派规则。`depth=2` 与 `depth=3` Worker 在本地执行前，必须把≥2条真实独立、无未解依赖、写区可隔离的子前线分派到 `depth=3`、`depth=4`；本层仍负责集成与验收。仅当独立子线<2、依赖未解、写区/检查不可隔离、只能顺序、容量不足或已达 `depth=4` 时本地执行，并按闭集记 `nao_divididas`；禁止先做本地实现再补派。
- **前线判定**：文件、测试或症状只是候选，能独立推进与验收才算前线。未证实的共同原因不单独作不拆理由。仅当独立线<2、依赖未解、写区/检查不可隔离、只能顺序或权限/容量不足时可不拆；有两条以上候选线却单干须在 `nao_divididas` 写出被评估线与闭集原因。不得为保留容量绕过应分派，须留审查与修正余量。
- **`depth=4`**：不再创建子代理；应并行线记 `limite_profundidade`，授权内完成或报遗留。
- **格式（唯一来源）**：`topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-4> nao_divididas=<frente:motivo,...|nenhuma>`。单行 ASCII 小写，键序固定，填实际值。阶段关闭前发出，缺行即该阶段未完成；下一阶段先核对上一行回执存在且自洽，缺行不得推进。
- **字段**：`etapa` 1–6 为摸底/规划、实现、独立审查、修复、独立复审、收尾；`frentes` 实际推进前线；`paralelas` 真正同时推进的线数，顺序执行为 1；`despachados` 实际启动成功数，续接不新增；`profundidade` 子树实际最深，全局根为 0；`nao_divididas` 为 `frente:motivo` 或 `nenhuma`。
- **原因闭集（仅此七个，闭集外一律无效）**：`unica` 单线；`dependente` 依赖未解；`escrita_compartilhada` 写区/检查不可隔离；`sequenciada` 本阶段按序分批；`capacidade` 槽位不足；`limite_profundidade` 已达 `depth=4`；`instrucao_usuario` 用户本轮明确指示不派子代理，须在回报中引用原句，往轮指示无效；现成计划、顺序要求或负载限制不算。
- **`sequenciada` 时限**：只覆盖一个阶段，下一阶段必须重评并派发或改记原因；`etapa=6` 时任何阶段记过 `sequenciada` 的前线必须在更晚阶段已派发，否则记 P2。限制只能推迟到后续波次并记 `sequenciada`/`capacidade`，该线保持独立、后续单派，并入另一条无效。
- **谁发谁核**：每层为六个阶段各发一行并复制进最终报告；阶段③核对 `etapa=1`、`etapa=2`，阶段⑤核对六行。运行时以 `subagent/start` 记录实际启动数与最深深度并在内存校验 `despachados`、`profundidade`，不再要求抄录子代理回报首行或另建六行草稿。`etapa=6` 不改拓扑，其行即阶段⑤已核对行；提交门登记行须取自已核对行且为最新签发行。父代理收尾按子回执核对全树链。
- **阶段1读取**：超限只读分派见 `AGENTS.md`，计入 `etapa=1` 的 `despachados`。
- **单线任务**同样发回执：`frentes=<a> paralelas=1 despachados=0 nao_divididas=<a>:unica`，其余照填，不加字段。
- **后果**：回执缺失、`frentes` 为空却有工作、原因越界、`nao_divididas` 用裸原因或缺 `frente:motivo`、`sequenciada` 未落实或 `despachados` 不符，记 P2，阻断批准与提交；责任层级重发复核。

## 责任、权限与交接

- 协调者自主负责范围内分解、派工、依赖、复用、集成、审查、修正及结论汇总；重大范围、验收或冲突上报主代理。委派不扩权。
- 使命简报含目标、边界、验收、依赖、资源与自主边界；执行简报含交付物、功能范围、验收、依赖、权限与写区。多线协调维护任务表；不向主代理复制运营表。
- 派工/续接首行写 `mode=<MODE> depth=<1..4>`，并传目标、边界、权限、验收与证据；规则由宿主自动加载，下级无需手工读取，不假设继承。
- 向父代理回报结论、需决策项、可核验证据引用（路径、测试或可核位置）、风险与遗留，不转发日志或全文；无有效任务报 `running=0`。

## 容量、提供方与复用

- 提供方轮换、冷却与四方全停由运行时负责，策略层不手工分配额度或记账。全树活动≤19、单池≤10（主占 1 槽，子代理≤9），容量不足不排队，依赖按序；不得因配额耗尽改走单干。
- **前缀缓存复用**：Brain 到 `depth=2` Worker 跨模型/提供方，用干净 `subagent` 与封闭简报（前缀缓存不共享）；同提供方 Worker 间（`depth=2 -> 3`、`depth=3 -> 4`）需父已读上下文时，用 `subagent_fork` 或复用 `inactive` 代理 `send_message` 以复用前缀缓存；运行时注入只进回合上下文，不改固定系统提示。
- 新波/阶段、依赖解除、容量或提供方错误、中断后，只调一次 `list_agents({ scope: "descendants" })` 核全树；有效 `running` 占槽，无效先结束，`inactive=0` 可在相符权限与范围下复用。等待期遵 `AGENTS.md` 禁轮询与探委派区。

## 模式委派与独立审查

- **模式委派**：PLANNING 个人只读，PLANNING 不派工（禁委派）；RESEARCH 只读，可派只读研究子代理至 `depth=4`，不计划/实现/交付审；DELIVER 与 DEBUG 可委派授权调查、实现、修复与独立审查前线至 `depth=4`；任何模式委派不扩权。
- 回执与最终集成交非作者独立审查核对（细则见 `RULES-review.md`），审查者禁审自己或下级作品。
