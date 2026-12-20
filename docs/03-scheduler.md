# 03 · 调度器（单任务）

- 无智力状态机：解析 → 认领去重 → 超时/重试 → 回灌。
- 单 agent / 单子代理 / 单任务；无 DAG / 无并发 / 无依赖 / 无类型。
- 失败/超时明确返回文本（`失败: ...`），不静默兜底。
- 每日轮次上限 `scheduler.max_rounds_per_day`（默认 40）；超过抛 `RateLimitError` 停止。
- 轮次间随机冷却 `cooldown_min_s` ~ `cooldown_max_s`（默认 8–20s），避免机械节奏。
- 格式错误提醒最多 3 次/会话实例；超过抛错停止自动提醒，等人工检查。
- 平台错误冷却 `platform_cooldown_s`（默认 300s）：某平台任务失败后冷却期内拒绝该平台新任务，成功清冷却。
- 所有回灌按任务块内容去重（`state/claims.json`），审计写 `state/audit.jsonl`。
