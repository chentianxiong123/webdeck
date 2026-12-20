# 02 · 文本块协议（最小版）

- 禁止 JSON。
- 平时正常聊天，任务块可选；需要派发时在回复里附带一个 ` ```agentjob ` 围栏块，可与普通文字混排（一条消息最多一个块）。
- 扫描所有代码块：任务候选块格式正确就触发；格式错误不触发并回格式提醒；普通代码块忽略。
- 块内只有 `task` + `scope` 两行：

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
