# workflows

用于在不同 harness（DeepSeek Harness、Codex App 和 Antigravity）中推进任务的轻量级
技能与指南包。它只是文本：技能、简短参考文档
以及 `AGENTS.md` 中的规则块。运行时不需要 Node、PowerShell、自有插件、
hooks、服务器、项目配置，也不需要 `wf-*` 命令。

## 里面有什么

```text
.
├── AGENTS.md                     可移植块（WORKFLOWS_START/END）+ 本地维护
├── README.md
├── LICENSE
├── ahk/                          个人快捷键（独立于包）
│   ├── workflows_prompt_pad.ahk  小键盘注入模式命令
│   ├── lib/prompt_attachment.ahk 本地 .md + 剪贴板中的绝对路径
│   └── reload-prompt-pad.ps1     重新加载本脚本的实例
└── .agents/skills/
    ├── workflows/
    │   ├── SKILL.md              入口：模式与契约规则
    │   ├── agents/openai.yaml    Codex App 的 UI 元数据（可选）
    │   └── references/           按需阅读
    │       ├── modes.md          各模式的权限与操作
    │       ├── delegation.md     工作线、角色与原生等待
    │       ├── verification.md   证据、审查、大小与提交
    │       ├── communication.md  沟通与文风、交付核对、
    │       │                     任务列表与恢复
    │       └── research.md       按需研究、来源边界与 RESEARCH
    ├── codegraph/SKILL.md        结构探索 CodeGraph-first
    └── evidence-first/SKILL.md   在断言或行动前验证事实
```

每条规则有一个主要来源：`SKILL.md` 提供模式表格和
基本规则；各参考文档各自详述一个主题。没有任何东西
要求你在开始前读完整个包。

`AGENTS.md` 有两部分。第一部分是可移植块，由
`<!-- WORKFLOWS_START -->` 和 `<!-- WORKFLOWS_END -->` 界定：它是分发的内容，
既可分发到其他仓库，也可分发到各 harness 的全局 `AGENTS.md`。第二部分是
维护章节，仅保留在本仓库，用于指导编辑自身
技能和指令的人；它不随分发。

## 如何使用

你通过模式选择意图；代理选择深度和策略。
命令之后的文本是任务的上下文。无显式模式时
`PLANNING` 生效，即咨询模式：对话、调查、核对已有内容，并且
只询问重要决策，不改变任何东西。实施需要
显式模式。

```text
$workflows mode=PLANNING     咨询：讨论、调查、澄清、分析缺陷、评估既有工作
$workflows mode=DELIVER      端到端交付：实现、修复、集成、维护，或仅整理 Git
$workflows mode=DEBUG        在声明的范围内审计并修复
$workflows mode=RESEARCH     只读调研（调研本身就是交付）
```

`PLANNING` 是默认的咨询模式，单独执行，显式选择其他模式即替代它，
无需单独取消。`DELIVER` 是唯一的通用执行模式：它在同一次任务中
吸收原先分散的缺陷修复、调试与仅 Git 的工作，并以本地提交结束，
绝不推送；仅 Git 的任务不会因此发明产品改动、重构或测试。
`DEBUG` 要求用户声明的范围，不假定整个仓库；明确要求时广泛审计仍然
可行。`RESEARCH` 只读。这四个名称是唯一的标识符，旧模式没有别名，
也没有兼容层：收到旧调用时应当列出可用模式并请你选择。完整矩阵
在 `SKILL.md` 中。

`PLANNING`、`DELIVER` 与 `DEBUG` 都可以在决策需要外部参考时调研，
不必切换到 `RESEARCH`；触发条件与来源边界在 `research.md` 中。

## 安装

安装就是复制文本；没有脚本。

1. **技能** — 将 `.agents/skills/` 中的三个文件夹复制到 harness 的
   技能根目录：`%USERPROFILE%\.agents\skills`（Codex App）和
   `%USERPROFILE%\.dsh\skills` 或 `$env:DSH_HOME\skills`（DeepSeek Harness）。
   不要在另一个根目录留下同名的旧副本：同名技能不会被合并，可能冲突。
2. **规则** — 只复制本仓库
   [`AGENTS.md`](AGENTS.md) 中位于
   `<!-- WORKFLOWS_START -->` 和 `<!-- WORKFLOWS_END -->` 之间的内容，
   放入 harness 全局 `AGENTS.md` 中由相同标记界定的块内
   （DSH 中为 `%USERPROFILE%\.dsh\AGENTS.md`，Codex 中为
   `%USERPROFILE%\.codex\AGENTS.md`），保留标记之外的个人文本。本仓库的
   维护章节不随该分发。
3. **新会话** — 文本只在打开对话时读取。更新之后，打开新会话；
   进行中的对话继续使用它们已读取的内容。

若只想在某个项目中使用规则，请把 `AGENTS.md` 的可移植块复制到该项目根目录，
而不是维护章节：分发的内容是
`<!-- WORKFLOWS_START -->` 和 `<!-- WORKFLOWS_END -->` 之间的部分。技能仍然
是可选的，位于 `.agents/skills/`。

## CodeGraph

本包安装之外的外部可选工具：`codegraph` 技能
指导结构探索（符号、调用路径、影响）以及
索引准备（`init`、`index`、`sync`），在所有模式中均获授权。
这里不重新实现 CodeGraph 的任何功能。若要将它作为 MCP 暴露，
请使用 harness 的官方机制；在 DSH 中服务器可能没有默认项目，
此时查询要显式传入工作区的 `projectPath`。

## Prompt Pad (AutoHotkey)

保留且独立于技能包。脚本：
`ahk/workflows_prompt_pad.ahk`（AutoHotkey v2）。pad 激活时（`ScrollLock`
开启），数字键盘向当前活动输入框注入模式命令；脚本
启动时处于关闭状态。

| 按键 | 命令 |
|---|---|
| `Numpad1` | `$workflows mode=PLANNING` |
| `Numpad2` | `$workflows mode=DELIVER` |
| `Numpad3` | `$workflows mode=DEBUG` |
| `Numpad4` | `$workflows mode=RESEARCH` |

`Numpad5` 到 `Numpad9` 不再绑定模式：这些按键恢复各自在目标应用中的
正常行为。

```powershell
powershell -NoProfile -File ahk\reload-prompt-pad.ps1
```

该例程核对 AHK 的模式是否与 `SKILL.md` 的表格一致（文件不存在时
会提示并继续），只选择脚本参数精确指向本仓库的实例，
重新指向已指向它的 Startup 快捷方式，并通过精确路径确认新
实例。`-ListOnly` 只显示选择结果，不结束任何进程。

### 提示词附件快捷键

`Ctrl + CapsLock + V` 将剪贴板当前文本保存到 `.local/prompts/<timestamp>.md`，
并只粘贴该文件的绝对路径，作为纯文本：没有 FileDrop，
没有附件，也不发送任何内容。解释该路径的是目标应用。提示词
只留在本地磁盘的 `.local/` 中，该目录不受版本控制。

## 限制

- 模式权限是行为契约，不是 sandbox：阻止写入或终端的是
  harness（sandbox、权限预设、按代理的工具过滤）。没有原生隔离时，
  缺失的能力会被声明。
- 只有四个模式，且没有兼容层：旧名称不会被转换成任何权限，
  旧调用只会得到当前可用模式的说明。
- 两层委派（一个子代理分发自身范围的各部分）是
  DeepSeek Harness 独有的策略：在 Codex App 和 Antigravity 中，
  分发仍由主代理负责，未知 harness 则遵循会话实际暴露的能力。
  在文本中写入权限，并不会启用会话中缺失的能力。
- 独立审查使用非作者的单独上下文，优先采用原生只读控制；
  缺少技术隔离时，允许明确的 `READ ONLY` 行为约束，不因此阻塞交付，
  也不声称存在技术阻断。具体边界见技能内的 `references/delegation.md`。
- 安装后的分发是手动副本：没有任何东西会自动同步，修改
  仓库也不会改变已安装的副本。
- CodeGraph 不索引 `.ps1`、`.ahk` 和 `.md`；在这些情况下，直接阅读
  仍是正确路径。

## 许可证

MIT — Copyright (c) 2026 Matheus. 内容改编自仓库
`codex-workflows-prompt-pad`（同一许可证）。
