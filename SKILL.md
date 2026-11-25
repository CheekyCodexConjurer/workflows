---
name: workflows
description: Use for repository work and when the user invokes /workflows or $workflows to select PLANNING, DELIVER, BUG.INV, RESEARCH, or OPTIMIZE.
---

# Workflows

仅读取本目录的 [AGENTS.md](AGENTS.md)，它是全部工作流模式与审查规则的唯一来源；不要在当前业务或产品仓库里搜索工作流规则。

仅用户可切换模式；新会话默认 PLANNING，接续沿用当前模式。无效模式只列五种有效模式；未选 DELIVER 或 OPTIMIZE 时不执行有副作用的操作（BUG.INV 的单复现测试例外按规则处理）。
