# workflows：使命委派与并行

本文件细化派工；与 `AGENTS.md` 冲突时以 AGENTS 为准。派工是手段不是仪式：按收益并行，看不出收益就单线。

## 委派方式与角色

- **使命委派**：有界宽任务交协调者发现、分解、派工与集成；可仅给范围与验收。
- **执行委派**：明确交付物交 `executor` 执行；`executor` 不自动造子树，默认直做本线，若在 `depth<3` 深入后发现本线内确有 2–3 个真实独立子域也可按收益下拆（仅记诊断不阻断），不插入使命协调者。
- 集成和依赖重大时整个使命可交给总协调者，即使子任务尚未发现；仅限宽任务。不可分工作不制造子任务或中间人，禁纯转发。
- **角色取舍（建议）**：交付物与独占写区已映射、仅原子或小型单模块、少于5个文件且无多个交付物时，`depth=0` 直派 `depth=1` `executor` 最省。宽使命，或多交付物、多模块、≥5个文件的摸底映射/实现/修正，交 `depth=1` `coordinator` 更稳。独审跨不同子域时可派 `depth=1` `role=reviewer`，审计线隔离于 `depth=2` 且无写冲突。标错角色只影响效率，运行时不拒绝、不阻断。
- **深度角色链（建议，摸底/诊断、实现、修复同规）**：`depth=1` `coordinator` 遇仍含2–3个真实独立部分的子前线（如存储与路由、状态与界面）派 `depth=2` `role=coordinator`，由其再派2–3个终端 `depth=3` `executor` 做原子任务；子前线已是单一有界模块或文件则派 `depth=2` `role=executor` 并在 `depth=2` 收口。`depth=1` -> `depth=2` 简报里的 `role` 是显式选择 `role=coordinator|executor`，不盲填 `executor`。
- **运行时与策略边界**：DSH Runtime（`dsh-delegation-enforcement`/原生 `subagents`）管生命周期、`maxDepth=3`、`coordinator/executor/reviewer` 持久角色、`ActivationPool` 全树原子准入、执行/遥测/权限、`agent.steer()`、完成/取消。Workflows 定角色职责、独审、P0–P2 闭环与可选记账。`depth=0` 主代理，`depth=3` 终端。
- **模型/提供方**：`depth=0` 保留用户模型；`depth=1..3` 子代理均不继承主模型，走 `openai-codex` / `gpt-6-luna`、`reasoning_effort="max"`，不选模。角色不改既有模型、提供方、模式或权限。默认 Worker roster 只有一条路线且不设备用：非瞬态错误冷却（含配额耗尽）；不可用时运行时停该树 Worker 并交 `depth=0` 报告，策略不得手工计费或改派提供方。显式配置的多条路线按配置生效，不受该默认限制。

## 分派节奏（建议）

- 运行时 `agent/pre-step` 按持久角色注入规则并在启动前执行准入；角色与深度由运行时强制，策略只给取舍。
- `coordinator` 在新线、依赖解除、范围/阶段变化及深入前重评。合格前线可独立验收、无未解依赖、可隔离且并行收益高于协调成本；文件数、测试或症状本身不算前线。
- 授权、容量足且 `depth<3` 时，有收益就一线一子代理并行：通常一阶段 2–4 条真实独立子域够用，再多只在仍产生并行收益时加。可分的多文件/多项范围值得开多条前线，这是判断不是配额。
- 不固定分叉、不重叠派工、不拆清晰交付。容量不足只推迟排序，不并线；依赖按序。
- `executor` 不自动造子树，默认直做本线；`depth<3` 发现本线内独立子域时可下拆（运行时放行并记 `ROLE_DELEGATION_DENIED` 诊断）。角色硬边界保留：`reviewer` 只读，只派只读的审查子代理并综合证据；非法角色拒绝；`depth=3` 终止。
- 读取按收益直读或派只读线，不因读取次数自动委派。
- **记账（可选）**：`workfronts etapa=<1-6> ids=<a,b>` 计划行与 `topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-3> nao_divididas=<frente:motivo,...|nenhuma>` 行便于追溯与复盘。两者都是可选记录，不是阶段门：缺失不阻碍推进、审查、批准或提交，也不需要抄进最终报告。原因词（`unica`、`dependente`、`escrita_compartilhada`、`sequenciada`、`capacidade`、`limite_profundidade`、`instrucao_usuario`）可当自由备注；只有写成规范的 `topologia` 行时才要求 `<frente>:<motivo>` 形式，纯备注里的裸 `unica` 不会被当收据解析，也不影响任何门。`instrucao_usuario` 仅指 `depth=0` 用户本轮直接指示，父代理给子代理的指示不算。
- 计划与创建调用可同回复，也可先计划后派，两种都行，不强制分属回复。
- 运行时诊断与记账偏差只做记录与提示：不重试、不转向、不停止子代理，也不阻断提交。
- `depth=3` 是终端：不再创建子代理，授权内完成或报遗留。

## 简报与交接

- 使命简报含目标/边界/验收/依赖/资源/自主边界；执行简报含交付物/功能范围/验收/依赖/权限/写区。已知路径列出，未知不猜。
- 子简报前三行依次为 `mode=<MODE> depth=<1..3>`、`front=<slug>`、`role=coordinator|executor|reviewer`；缺省 `executor`，非法角色拒绝。简报保自主权，不预填 `despachados=0`。
- 委派/续接（`subagent`/`send_message`）传目标、边界、权限、验收、依赖与证据，不假设继承。共享读、写区独占，通报契约变更。
- 宿主只注入 AGENTS 而非 RULES 正文；细则按 `rulesRoot` 读，子代理不假设继承。
- 向父代理报结论、决定、可核验证据引用（路径、测试或可核位置）、风险/遗留；不转发日志或全文，无任务报 `running=0`。
- 协调者分解、派工、集成、组织独审与修正；重大范围/验收/冲突上报主代理，委派不扩权。

## 容量、提供方与复用

- 全树池原子准入、启动前预留；活动代理与预留合计硬限20（`maxActiveSubagents`）。满额拒绝不排队（`ACTIVATION_LIMIT_REACHED`），依赖按序。
- **前缀缓存复用**：Brain 跨路由派给 `depth=1` 子代理用干净 `subagent`；同路线代理需上下文时可 `subagent_fork` 或 `send_message` 复用 `inactive` 代理。
- 新波/阶段/中断后只调一次 `list_agents`；`running` 占槽，无效先结束。`inactive` 仅角色、权限与范围兼容时复用。容量安排须留独审与修正余量。
- 禁轮询子代理状态、禁 sleep、禁探委派区；派后只处理通知或独占准备，无事结束本轮等原生通知。

## 模式委派与独立审查

- **模式委派**：PLANNING 不派工（禁委派）；RESEARCH 只读，可派只读研究子代理至 `depth=3`，不计划/实现/交付审；DELIVER 与 DEBUG 可委派授权调查、实现、修复与独立审查前线至 `depth=3`；委派不扩权。
- 集成结果由非作者独立审查；审查者禁审自己或下级作品（见 `RULES-review.md`）。
