# 06 · 本地子代理（多 agent 共存）

- `[agent]` = default；`[agents.<name>]` = 命名下游 agent；各自独立长命 worker/session。
- 任务块可选 `agent = <name>` 指定下游；不写路由到 default；未知名字明确回灌 `失败: 未知 agent: ...`。
- 同一 agent 的并发请求排队串行（不触发 worker busy）；不同 agent 并行执行。
- `[agent] session_mode = "persistent"`（默认）跨任务复用；`"ephemeral"` 每任务用完销毁。
- 失败销毁该 agent 的 session，下个任务重建；关闭时全部清理。
- 子代理不约束输出：只发 `任务/范围`，返回文本直接回灌。
