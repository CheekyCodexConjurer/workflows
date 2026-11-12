---
name: workflows
description: Use when the user invokes $workflows to select PLANNING, DELIVER, BUG.INV, or RESEARCH for repository work in Codex.
---

# Workflows

先读本目录的 [AGENTS.md](AGENTS.md)，再按任务读取对应细则；这些文件属于本 skill，不从当前产品仓库猜路径。

- PLANNING：[RULES-plan.md](RULES-plan.md)。
- DELIVER：[RULES-code.md](RULES-code.md)；分派时兼读 [RULES-delegate.md](RULES-delegate.md)，独审时兼读 [RULES-review.md](RULES-review.md)。
- BUG.INV / RESEARCH：[RULES-research.md](RULES-research.md)；分派时兼读 [RULES-delegate.md](RULES-delegate.md)。

仅用户可切模式；新会话默认 PLANNING，接续沿用当前模式。无效模式只列四种有效模式；未选 DELIVER 时不执行有副作用的操作，BUG.INV 的单复现测试例外按规则处理。
