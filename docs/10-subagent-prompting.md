# 10 · 子代理提示词与多子代理契约

> 重点是 **web 文本块格式扫描** + **明确、可收敛的子代理任务**；允许多个子代理并行（扇出），
> 每个子代理独立、无记忆、只做一件事，结果按 `task_id` 归位。

## 1. 什么叫「可收敛的任务」

一个能下放给子代理的任务必须同时满足：

1. **单一明确目标**：`goal` 一句话说清做什么（不是"看看有没有问题"，而是"在 X 文件里找出 Y 的调用点"）。
2. **可判定的完成条件**：`acceptance` 必须是能检查的事（找到 1 条逐字引文 / 返回 `not_found` / diff 能 apply / 测试通过）。
3. **自包含输入**：`payload` 带上完成任务所需材料（或说明由调度器确定性检索）；不依赖 web 对话上下文。
4. **有界范围**：`tools_needed` 白名单 + `budget`（timeout/tokens）+ 不递归扇出。
5. **失败也有出口**：不确定 / 材料不足 / 无法精确执行 → 明确返回 `uncertain`/`not_found`/`error`，禁止猜。

**不明确的活不下放**（`delegate=false` / `difficulty=hard`）：需要判断、权衡、跨多个结论综合、决定下一步的，由 web 大脑自己做。

## 2. web 文本块格式（`agentjob`，自研行式 WLP，禁止 JSON）

```agentjob
begin agentjob r1
id = r1
goal = "本轮总目标"
acceptance = "整体验收标准"
begin task t1
type = collect
goal = "在 auth.ts 里找出 login 的定义位置"
acceptance = "返回 1 条逐字引文或 not_found"
payload = "文件：src/auth.ts；检索目标：function login"
instruction = "只读检索，不修改文件"
tools = [grep, read]
depends_on = []
budget.timeout_s = 30
end task
end agentjob
```

- 每个 `begin task <id>` … `end task` = 一个任务，分给空闲长命 worker。
- 只有 `id` 用作请求/回执对应；不再有任何 tool / call 字段。
- 子代理返回任意文本，调度器格式化进 `agentresult` 回灌。

## 3. 子代理提示词

`src/subagent.ts` 的 `WORKER_SYSTEM` 只保留最小约束：
- 只完成当前任务，直接返回结果文本
- 不决定下一步、不扩大范围

`SubagentRunner.buildUserPrompt` 携带：任务编号、类型、目标、验收、材料、指令、可用工具、预算、上游结果（普通文本）。

## 4. 长命 worker 池

- `agent.workers`（默认 3）：SDK 会话常驻，每个 worker 一次一个任务，跨任务保留项目理解。
- worker 出错自动销毁重建；上下文满了可 reset；任务结果按 `task_id` 归位。
- 不做子代理间通信；不递归扇出；最终一次性回灌 `agentresult` 块。
