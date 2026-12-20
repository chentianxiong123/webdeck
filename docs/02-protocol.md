# 02 · 文本块协议（最小版）

- 禁止 JSON。
- 平时正常聊天，任务块可选；需要派发时在回复里附带一个 ` ```agentjob ` 围栏块，可与普通文字混排（一条消息最多一个块）。
- 扫描所有代码块：任务候选块格式正确就触发；格式错误不触发并回格式提醒；普通代码块忽略。
- 块内有 `task` + `scope` 两行，可选 `agent = 名字`（不写 = default）；

```agentjob
task = 找出 login 函数定义位置
scope = src/auth.ts
```

- 回灌也是原始文本，只包一层 ` ```agentresult ` 围栏：

```
[webdeck-result]

```agentresult
这里放子代理返回的原始文本
```
```

- 单 agent / 单子代理 / 单任务；无并行、无依赖、无类型、无编号协议。
- 会话续接：`state/conversation.json` 持久化 cid/url/calls；商汤 `conversation_mode = "title"` 按标题续接；已有提问但 cid/url 为空拒绝新开。

## 多 web chat / 多 agent

- 每个匹配的 web chat 页面有独立 target id，独立 `state/targets/<id>/`（续接/claims/daily 不串）。
- `[[targets]]` 是「可用平台」不是「必须全开」：当天只开某平台就只挂它；后来打开的 target tab 会自动挂载，关掉的 tab 自动卸载（面板常驻模式）。
- 回灌 header：`[webdeck-result] page=<targetId> agent=<agentName>`，只发回产生任务块的原页面。
- 同平台（同 host）多个 tab/会话全部平等进入同一 FIFO 平台队列；平台锁覆盖整轮（执行 + 回灌提交 + 等该网页回复生成完成 waitIdle），同平台下一轮才放行；跨平台并行。
- 会话状态按 `(平台, cid/url)` 独立持久化到 `state/conversations/...`；切到新会话不覆盖旧会话，所有会话平等保留各自 claims/calls/audit。
- target/tab 只记录当前视图指针用于恢复；不存在“只有当前活跃 tab/会话才可调度”的概念。
- 任务块可选 `agent = <name>` 选择下游 agent；不写用 `default`；未知 agent 明确回灌失败。
