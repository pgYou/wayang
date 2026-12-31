# Wayang 开发入口

| 工作内容 | 参考规范 |
| --- | --- |
| 理解工程、修改代码、检查包边界 | [工程结构与技术规范](docs/develop/references/project.md) |
| 编写任务方案、实施、测试与提交 PR | [单个任务的开发与交付](docs/develop/references/task.md) |
| 选择分支基线、并行开工、规划和发布版本 | [并行需求与版本统筹](docs/develop/references/parallel.md) |

每项需求独立选择工作流。已排期需求随对应 release 集成，待排期需求从 main 开独立 worktree 并向 main 提 PR。两条路径可以同时进行。桌面端工作同时遵循[桌面端开发规范](apps/desktop/AGENTS.md)。
