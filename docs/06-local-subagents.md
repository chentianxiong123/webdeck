# 06 · 本地小模型子代理

## 定位

- **短命**：用完即焚，不常驻。
- **无记忆**：不写长期共享记忆/计划文件；工作产物不是指令。
- **零权限**：只做 collect 或 rewrite；不能发消息、不能递归扇出、不能修改目标/范围/验收。
- **单次结构化调用**：不是带 tool loop 的 ReAct agent；用本地推理（vLLM / llama.cpp / Ollama 的 OpenAI 兼容端点），输出自研行式块（WLP，禁止 JSON），由解析器/schema 严格校验。

## 允许的两类任务

1. **collect（取证）**：在声明范围内枚举/抽取，只回原文引用 + 位置。
2. **rewrite（精确改写）**：只执行大脑给定的精确操作（把 A 替换成 B / 在第 N 行插入 X），回传 diff；不优化、不顺手改、不延伸语义。

## 禁止

- 结论、建议、评价、"我认为/可能/应该/bug/问题"等定性表述。
- 猜测补全；找不到/有歧义 → `uncertain`。
- 跨任务上下文、访问其它子任务结果、持久化"笔记"。
- 调用未在 `tools_needed` 白名单里的工具。

## 提示词铁律

- 你是**执行器**，不是决策者/规划者；只完成当前 `goal` 这一件事。
- 不扩大范围、不追加目标、不决定下一步、不看无关内容。
- 满足 `acceptance` 或确认无法完成 → 立即结束，**最多输出一次结果**。
- 不确定即 `uncertain`，禁止补全式猜测；不输出建议/评价/"下一步"。
- 上下文隔离：看不到其它子任务结果（只能看到 `depends_on` 的上游事实）。
- 只输出自研行式结果块（begin subagent output ... end subagent output），禁止 JSON / `{ }` 对象 / markdown 代码块。
- 任务必须带 `goal` + `acceptance`；缺失会被 `SubagentRunner` 直接拒绝。
- 多子代理：`agentjob.jobs[]` 多个任务可并行；独立任务互不依赖，依赖用 `depends_on` 分层。

## schema

见 [02-protocol.md](02-protocol.md)：
- collect：`task_id / status / found / quotes[{loc,text}] / uncertain`
- rewrite：`task_id / status / applied / diff / unchanged_reason`

校验规则：
- 行式块严格解析（禁止 JSON）；未知字段/重复字段拒绝；状态枚举；缺必填字段判失败。
- 引文必须逐字可核对（调度器验证，不信自报）。

## 工具与执行

- 检索/枚举动作优先由调度器确定性执行（grep/文件列表），小模型只抽取。
- 若必须由小模型调工具：只读白名单（grep/read_doc…），记录调用，路径限制在 workspace。
- 写操作只在 rewrite 任务内、按指令、单文件/小范围、可回滚。

## 扇出

- 并发有上限（受本地推理资源限制）；批量短上下文优先。
- 不在子代理内部再扇出（深度固定 1）。
- 子代理之间不通信、不共享状态。
- 结果按 `task_id` 归位，到达顺序无关。
