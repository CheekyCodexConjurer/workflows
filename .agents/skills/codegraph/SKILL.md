---
name: codegraph
description: 结构性工作优先使用 CodeGraph（架构、模块、符号、调用路径、依赖、文件发现、改动影响），通过 `codegraph_explore`（在 DeepSeek Harness 中为 `mcp__codegraph__codegraph_explore`）完成，并在工具或项目索引缺失时自动准备它（预先授权）。不可用时干净地回退到内置工具。
license: MIT
---

# CodeGraph

面向代码工作、以 CodeGraph 为先的结构图：本地的 `.codegraph/` SQLite 图，由外部 MCP 服务器提供（在 DeepSeek Harness 中通过官方 `@deepseek-ai/dsh-mcp-client` 并使用 `serverName: codegraph`，暴露 `mcp__codegraph__codegraph_explore`；在保留无前缀工具名的主机中则为 `codegraph_explore`）。把它作为获取结构上下文的首选，以节省 token、上下文、大范围读取以及 grep/读取循环。

准备和维护 CodeGraph 是预先授权的辅助基础设施，不是产品改动。它在 no-write 模式中允许进行，包括咨询式的 `PLANNING`，并且绝不扩大任何模式的权限。

## 优先使用

当 CodeGraph 健康且适用时，在大范围结构探索之前先查询它，优先把 `codegraph_explore` / `mcp__codegraph__codegraph_explore` 作为通用首选，并使用返回的上下文，而不是出于习惯立刻用 `rg`、glob 或手动读取重复同样的发现过程。

在 DSH（DeepSeek Harness）中，CodeGraph MCP 服务器可能没有默认项目，因此 `codegraph_explore` 需要显式的 `projectPath`。遇到结构性问题时，先确认当前工作区根目录（或其中的子项目）是否有 `.codegraph/`：有就把该路径作为 `projectPath` 传入并优先查询图。工作区没有索引、服务器不可用、结果明显过期，或者图本来就不覆盖所需内容（例如 `.md`、`.ps1`、`.ahk` 这类未被索引的文件）时，回退到内置搜索与阅读。不要因为服务器说明里缺少默认项目，就假定当前项目没有被索引。

用于：架构、模块、符号、调用方与被调用方、调用路径、组件流程、依赖、定位实现、改动影响、影响范围、发现相关文件、编辑前的上下文，以及为子代理提供上下文。

当图未返回足够细节、决策取决于确切实现、文件未被索引、索引可疑、存在矛盾、改动为高风险，或者测试、diff 与源码才是所需的权威依据时，直接读取仍然有效。CodeGraph 是结构图，在确实需要测试、diff 或源码时并不替代它们。

## 字面检索

```text
Structure, relations, flow, impact -> CodeGraph
Exact literal text and strings -> rg / textual search
```

错误消息、配置键、字面量、精确名称、JSON 键和文档文本使用文本检索。

## 准备（预先授权）

CodeGraph 的准备不需要额外确认。这在所有模式中都成立，包括咨询式的 `PLANNING`：准备是辅助基础设施，不是产品改动，因此它绝不把调查变成实施。`PLANNING` 仍然严格个人进行（不使用子代理），并且仍然不得更改产品代码、版本化配置或真实数据。

- 缺少工具或集成时：只通过官方机制安装和配置它。在 Windows 上使用官方 PowerShell 安装器（`irm https://raw.githubusercontent.com/colbymchenry/codegraph/main/install.ps1 | iex`）或 `npm i -g @colbymchenry/codegraph`；然后只用官方 `codegraph install --target <ids>` 接入预期的应用程序，目标必须显式指定，绝不用 `auto`/`all`，因为它们会修改每一个被检测到的应用程序。此授权仅覆盖 CodeGraph：不包括其他工具、依赖或包。不得自行发明安装器或路径。
- 项目没有索引时：当仓库包含相关代码时，用 `codegraph init` 自动初始化（一步完成：创建 `.codegraph/` 并构建完整的图）。在明显不合理时跳过：没有代码的目录、纯数据集、只有二进制文件、临时文件夹，或者不是真正项目根目录的目录。判断正确的根目录，并且绝不重复初始化同一个项目。由一个代理准备索引，其他代理复用该准备结果，`init`/`index` 绝不对同一个项目并发运行。
- `.codegraph/` 必须排除在工作树之外：确保它被忽略（见下文）。

如果准备失败，简短报告，并在可能时用常规工具继续任务。绝不因为 CodeGraph 失败而阻塞工作流。

## `.gitignore`

- 确保 `.codegraph/` 被忽略；如果已有等效规则，不要重复添加。
- 绝不添加 `*.sqlite` 或 `*.db` 这类宽泛模式；只针对 CodeGraph 的产物做忽略。
- 如果 `.codegraph/` 已被 Git 跟踪，在不删除本地文件的前提下停止对它的版本管理（`git rm -r --cached .codegraph`，仅限该路径）。该取消跟踪和 `.gitignore` 条目会改变版本化配置：它们需要显式授权或执行者模式，且本地文件保留在原处。
- `.gitignore` 的改动和取消跟踪可以正常进入下一次获得授权的提交。

## 初始化与索引

- 首次初始化一步构建完整的图（`codegraph init`）。
- 完整重建索引（`codegraph index`，必要时加 `--force`）不是常规操作。仅在首次初始化、索引的结构性配置变更、索引损坏、上游要求或真正的维护时使用。
- 索引存在后，优先使用常规的增量/自动同步机制。

## 维护

```text
Healthy index -> use it normally.
Suspected stale -> codegraph status.
Needed -> codegraph sync.
Structural problem -> reindex only when really necessary.
```

- 不要把 `status -> sync -> status` 当作每次操作前的例行仪式。
- 只在有证据或真实需求时做维护：结果明显过期、分支变更未被反映、重要文件缺失、监视器或同步出错、图与源码不一致，或者用户明确要求。
- 当前的 CodeGraph 会自动同步：原生文件监视器在每次改动后（防抖）更新索引，MCP 服务器在连接时进行调和。索引健康时信任该机制；不要在每次编辑后同步。
- 以上描述的是服务器在本地提供服务的项目。对于通过 `projectPath` 访问的另一个项目，不要假设监视器状态相同：检查 `codegraph status` 或响应横幅，并在新鲜度不确定时直接读取文件。
- 当响应带有过期横幅时，用 `Read` 读取它指出的文件；其余内容是新鲜的。指示自动同步已禁用的横幅意味着实时监视已停止：在问题解决前直接读取文件。

## 上下文经济

用 CodeGraph 获取最小且足够的结构上下文。保持查询聚焦；当任务只依赖一个模块时，不要请求整个项目的庞大图谱。使用 CodeGraph 不等于用图输出填满上下文窗口。绝不承诺节省百分比，也绝不把使用图当作正确性的证明。当消费方是全新的子代理或已压缩的上下文时，不要依赖需要共享记忆的跨调用去重：要显式共享经过整理的上下文。

## 配置

项目根目录的 `codegraph.json` 是可选的，默认零配置。尊重它；绝不因个人偏好更改它。只在任务需要时更改配置，并在上游说明该更改需要时重建索引。

## 升级

在缺失时安装属于准备；升级一个健康的安装不属于准备。绝不因为存在更新版本就做全局升级。相关时使用 `codegraph upgrade --check`，仅在任务属于维护/升级、存在具体不兼容、已安装版本缺少所需能力，或者用户要求时，才执行真正的升级。

## 进程

绝不因为一次查询失败就重启进程、MCP 服务器或服务。不得使用通用的 `taskkill`、通配符结束进程、全局重启，或者结束其他用户的进程。优先干净地失败并在没有 CodeGraph 的情况下继续。

## 模式

现有模式的辅助技能；不存在 CodeGraph 工作流模式。

- `PLANNING`：像其他模式一样准备、查询和维护索引（install、`init`、`index`、`sync`）；绝不使用子代理，也绝不做伪装成调查的产品、配置或数据改动。如果准备会更改 `.gitignore` 这类版本化配置，请求授权或交给执行者处理。相关时用于内部代码研究、跟踪调用路径、减少假设，以及在评估既有工作时核对影响范围与受影响的依赖。
- `DELIVER`：尽早使用，在准备方案之前以及实施期间，用于架构、依赖、边界和影响范围，随后用于定位正确的改动点、修复前理解原因与影响、拆分工作和协调子代理。仅 Git 的任务中，Git 和 diff 仍是权威依据，只用于关于改动之间关系的真实结构问题。
- `DEBUG`：在有助于梳理审计区域、理解修复影响和复查受影响依赖时使用。
- `RESEARCH`：相关时做内部代码研究。

## 子代理

在 `PLANNING` 内部完全没有子代理，这个严格个人进行的模式只通过主模型查询现有索引，下面的指引适用于其他模式。用 CodeGraph 直接回答结构性问题，而不是委派一次文件读取式的探索。把整理好的 CodeGraph 上下文（文件、符号、关系、模块、调用路径、影响范围）共享给子代理，而不是让每个子代理重新发现项目；当子代理必须探索时，要求它 CodeGraph 优先。当子代理调查不同的方向、深入自己的领域，或者共享上下文不完整时，它们仍可自由查询 CodeGraph。没有特殊协议。

## 原则

```text
Structure, relations, impact -> CodeGraph first.
Literal text -> rg / textual search.
Missing tool or index -> prepare automatically (pre-authorized).
Healthy index -> do not touch it.
Suspected stale -> status, sync if needed, recheck.
Unavailable -> fail cleanly and continue without CodeGraph.
Upgrade -> only when needed or requested.
```
