---
name: workflows
description: Use for repository work and when the user invokes /workflows or $workflows to select PLANNING, DELIVER, BUG.INV, RESEARCH, or OPTIMIZE.
---

# Workflows

若当前工具的全局指令已包含 `<!-- WORKFLOWS_START -->` 区块，直接使用，不要重复读取外部文件。否则读取 `e:\Repositories\workflows\AGENTS.md`（它是最新的唯一规则源）；不要在当前业务或产品仓库里搜索工作流规则。

仅当用户在 `DELIVER` 中明确启动 AERA `Strategy Researcher Mode` 时，再按需读取 `e:\Repositories\workflows\AERA.md`。
