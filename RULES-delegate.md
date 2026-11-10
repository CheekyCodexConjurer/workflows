# workflows：使命委派与并行

本文件细化派工；与 `AGENTS.md` 冲突时以 AGENTS 为准。只要任务可并行就必须并行委派（每协调者每阶段至多3条并行前线，仅2条时不强凑3条）；仅当任务完全不可分时才单线本地直做。

## 委派方式与角色

- **使命委派**：有界宽任务交协调者发现、分解、派工与集成；可仅给范围与验收。
- **执行委派**：明确不可分交付物交 `executor` 执行；`executor` 不自动造子树，默认直做不可分有界本线，若在 `depth<2` 深入后发现本线内确有 2–3 个真实独立子域则必须下拆至 `depth=2`（运行时仅记诊断 `ROLE_DELEGATION_DENIED` 不阻断），不插入使命协调者。
- 集成和依赖重大时整个使命可交给总协调者，即使子任务尚未发现；仅限宽任务。不可分工作不制造子任务或中间人，禁纯转发。
- **角色取舍（建议）**：交付物与独占写区已映射、仅原子或小型单模块、少于5个文件且无多个交付物时，`depth=0` 直派 `depth=1` `executor` 最省。宽使命，或多交付物、多模块、≥5个文件的摸底映射/实现/修正，交 `depth=1` `coordinator` 更稳。独审跨不同子域时可派 `depth=1` `role=reviewer`，审计线隔离于 `depth=2` 且无写冲突。标错角色只影响效率，运行时不拒绝、不阻断。
- **深度角色链（摸底/诊断、实现、审查、修复同规）**：主代理（`depth=0`）每阶段可开至多3条 `depth=1` 并行前线；`depth=1` `coordinator` 遇含2–3个真实独立部分的子前线（如存储与路由、状态与界面）必须拆派2–3个终端 `depth=2` `role=executor` 做原子任务（每阶段至多3条）；子前线完全不可分时才在 `depth=1` 本地直做收口。`depth=1` -> `depth=2` 简报里的 `role` 只能是终端 `role=executor|reviewer`（`depth=2` 禁 `coordinator`），不盲填。
- **运行时与策略边界**：DSH Runtime（`dsh-delegation-enforcement`/原生 `subagents`）管生命周期、`maxDepth=2`、`coordinator/executor/reviewer` 持久角色、执行/遥测/权限、`agent.steer()`、完成/取消。Workflows 定角色职责、强制并行拆分、每阶段至多3条前线、独审、P0–P2 闭环与可选记账。`depth=0` 主代理，`depth=2` 终端。
- **模型/提供方**：`depth=0` 保留用户模型；`depth=1..2` 子代理均不继承主模型，走 `openai-codex` / `gpt-6-luna`、`reasoning_effort="max"`，不选模。角色不改既有模型、提供方、模式或权限。默认 Worker roster 只有一条路线且不设备用：非瞬态错误冷却（含配额耗尽）；不可用时运行时停该树 Worker 并交 `depth=0` 报告，策略不得手工计费或改派提供方。显式配置的多条路线按配置生效，不受该默认限制。

## 分派节奏与并行义务

- 运行时 `agent/pre-step` 按持久角色注入规则并在启动前执行准入；角色与深度（`maxDepth=2`）由运行时强制，前线数量由代理按阶段自主管理（插件不设硬锁）。
- `coordinator` 在新线、依赖解除、范围/阶段变化及深入前重评。合格前线可独立验收、无未解依赖、可隔离且并行收益高于协调成本；文件数、测试或症状本身不算前线。
- **可并行必拆与每阶段3条上限**：授权且 `depth<2` 时，只要存在2–3条真实独立子域就必须一线一子代理并行派工（每协调者每阶段至多 3 条真实独立子域，如 `depth=0` 开至多3条 `depth=1`，每条 `depth=1` 再开至多3条 `depth=2`，单阶段最多3×3=9名终端子代理；仅2条时不强凑3条）。仅当任务在任何方式下都不可分时，才由当前代理（或 `depth=0` 单文件≤20行捷径）直接执行。
- **父子共同责任**：父代理委派时须在简报中先行列明应并行的部分，并明确要求子代理在执行途中若发现可继续拆分的新独立部分（且 `depth<2`），必须开启新并行前线（本阶段累计不超过3条）；子代理执行时须主动留意并拆派新出现的独立前线。
- 不固定分叉、不重叠派工、不拆清晰交付。容量不足只推迟排序，不并线；依赖按序。
- `executor` 不自动造子树，默认直做不可分本线；`depth<2` 发现本线内独立子域时必须下拆至 `depth=2`（运行时放行并记 `ROLE_DELEGATION_DENIED` 诊断）。角色硬边界保留：`reviewer` 只读，只派只读的审查子代理并综合证据；非法角色拒绝；`depth=2` 终止。
- 读取按收益直读或派只读线，不因读取次数自动委派。
- **记账（可选）**：`workfronts etapa=<1-6> ids=<a,b>` 计划行与 `topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-2> nao_divididas=<frente:motivo,...|nenhuma>` 行便于追溯与复盘。两者都是可选记录，不是阶段门：缺失不阻碍推进、审查、批准或提交，也不需要抄进最终报告。原因词（`unica`、`dependente`、`escrita_compartilhada`、`sequenciada`、`capacidade`、`limite_profundidade`、`instrucao_usuario`）可当自由备注；只有写成规范的 `topologia` 行时才要求 `<frente>:<motivo>` 形式，纯备注里的裸 `unica` 不会被当收据解析，也不影响任何门。`instrucao_usuario` 仅指 `depth=0` 用户本轮直接指示，父代理给子代理的指示不算。
- 计划与创建调用可同回复，也可先计划后派，两种都行，不强制分属回复。
- 运行时诊断与记账偏差只做记录与提示：不重试、不转向、不停止子代理，也不阻断提交。
- `depth=2` 是终端：不再创建子代理，授权内完成或报遗留。

## 简报与交接

- 使命简报含目标/边界/验收/依赖/资源/自主边界与应并行的子部分；执行简报含交付物/功能范围/验收/依赖/权限/写区。已知路径列出，未知不猜。
- 子简报前三行依次为 `mode=<MODE> depth=<1..2>`、`front=<slug>`、`role=coordinator|executor|reviewer`；缺省 `executor`，非法角色拒绝。简报保自主权，不预填 `despachados=0`。
- 委派/续接（`subagent`/`send_message`）传目标、边界、权限、验收、依赖与证据，不假设继承。共享读、写区独占，通报契约变更。
- 宿主只注入 AGENTS 而非 RULES 正文；细则按 `rulesRoot` 读，子代理不假设继承。
- 向父代理报结论、决定、可核验证据引用（路径、测试或可核位置）、风险/遗留；不转发日志或全文，无任务报 `running=0`。
- 协调者分解、派工、集成、组织独审与修正；重大范围/验收/冲突上报主代理，委派不扩权。

## 容量、提供方与复用

- 插件不设20子代理硬限（无 `ACTIVATION_LIMIT_REACHED` 阻断）且不对每阶段3条前线设硬锁；每协调者按阶段管理至多3条并行前线（如执行阶段开至多3个 `executor`，完成后审查阶段开至多3个 `reviewer`，后续修正再开至多3个或通过 `send_message` 复用旧子代理），无累计创建上限；依赖按序。
- **前缀缓存复用**：Brain 跨路由派给 `depth=1` 子代理用干净 `subagent`；同路线代理需上下文时可 `subagent_fork` 或 `send_message` 复用 `inactive` 代理。
- 新波/阶段/中断后只调一次 `list_agents`；`inactive` 仅角色、权限与范围兼容时复用。阶段安排须留独审与修正余量。
- 禁轮询子代理状态、禁 sleep、禁探委派区；派后只处理通知或独占准备，无事结束本轮等原生通知。

## 模式委派与独立审查

- **模式委派**：PLANNING 不派工（禁委派）；RESEARCH 与 BUG.INV 只读，可派只读子代理至 `depth=2`，不计划/实现/修复/交付审；DELIVER 可委派授权调查、实现、修复与独立审查前线至 `depth=2`；委派不扩权。
- 集成结果由非作者独立审查；审查者禁审自己或下级作品（见 `RULES-review.md`）。

## 故障排查：子代理打不开

症状：`subagent` 报 `unknown tool`，或子代理 0 次模型调用就结束、`workflow` 的 `agent()` 返回 `null`。先查版本错配：宿主升级后，profile 行级固定的插件若与运行时主版本不符，启动日志写 `disabling profile plugin row`，`tool-subagent` 等整行禁用，工具就不存在。把 profile 依赖升到运行时同版、重装并重启；`allow-version` 只是临时绕过。worker 路由指向已下线提供方时，插件记 `WORKER_PROVIDER_UNREGISTERED` 并保留 spawn 已固定的路由。
