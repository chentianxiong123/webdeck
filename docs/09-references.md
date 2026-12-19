# 09 · 参考资源与借鉴点

两个参考项目（只读参考，不复制代码）：

- agent SDK 控制本地 agent：`ref-project/agent/pi-agent`
- 浏览器/网页控制：`ref-project/webmcp-coder`

## 1. pi-agent（`@earendil-works/pi-coding-agent` SDK）

借鉴的机制：

- **完成信号要分权威边界**：SDK 文档明确 `message_end` 是"权威的已完成消息"，`agent_end` 只代表一次底层 run 结束（之后可能有自动恢复/排队任务），真正结束要等 `agent_settled`。
  → webdeck 扫描时只在回答**真正完成**后解析文本块，把流式中间态全部忽略。
- **会话有唯一所有者**：`SessionManager` 是持久化上下文的权威，不能把别人的会话文件当普通文件写；同时提供 `SessionManager.inMemory()` 给不想落盘的宿主。
  → webdeck 的网页会话由浏览器页面独占（单写者）；本地小模型子代理不共享上下文、不持久化记忆，单次调用即焚。
- **流式中不允许模糊操作**：`prompt()` 在生成中必须显式选 steer / follow-up，不猜。
  → webdeck 在生成中 / 人输入中绝不回灌；必须等就绪并拿会话锁。
- **显式配置，不静默换模型/cwd**：`cwd` 要显式传；默认 model/provider 不覆盖宿主配置（避免 PI_MODEL 泄漏类问题）。
  → webdeck 的 workspace、本地模型 base_url/model 全部显式配置；缺失就报错，不选默认模型。
- **事件先订阅后触发**：SDK 示例先 `subscribe()` 再 `prompt()`。
  → webdeck 先启动轮询/等待再提交回灌，避免漏掉状态变化。
- **SDK 的适用边界**：会话无主 / 一次性任务可用 SDK；正在被人用的会话不能接管（会并发写同一文件，历史倒流/丢消息）。
  → webdeck 不接管任何正在使用的 agent 会话；每个任务只做本地结构化调用。

## 2. webmcp-coder（`webmcp-subagent` 插件）

借鉴的机制：

- **单浏览器单写者**：同一 provider 任意时刻只持有一个浏览器进程（Chrome 会锁 userDataDir）；用页面池在浏览器内按 `sessionId` 隔离标签页，同 session 串行 FIFO、不同 session 可并行。
  → webdeck 只连用户已有浏览器页面，不复制 profile、不新开 tab；一个聊天页同时只有一个活跃循环。
- **干净登录**：人工登录用零自动化标记的原生浏览器子进程打开登录页，登录完关闭后再由受控连接复用 profile。
  → webdeck 登录态留真实浏览器 profile；不伪造自动化环境、不装 stealth 扩展。
- **只读新增回复**：提交前记录 `baselineCount / baselineText`，之后只读新增的回复，不拿旧消息当本轮。
  → webdeck 用"本轮新增 assistant 消息" + 内容哈希/turn key 做去重，刷新/重启不重放旧块。
- **提示词分层**：新会话注入完整约束（项目说明 + 权限档位 + 结果要求），续接只加轻量提醒，避免每轮重复塞指令。
  → webdeck 的 `agentjob` 协议说明只放一次（custom instructions / 项目提示 / Gem），回灌只回结果数据。
- **权限档位与路径沙箱**：读写/删除/执行分档；路径 `realpath` + 悬空软链接校验防穿越；写入用临时文件原子替换并产出 Unified Diff。
  → webdeck 验证层做 workspace 路径边界、引文逐字校验、diff `git apply --check`。
- **事件驱动的页面状态**：提交返回 baseline 句柄、进度更新带 `progressText / autoConfirmedCount`，按状态等待而不是固定 sleep。
  → webdeck 生成判定用发送键/loading/稳定轮数。

### 不借鉴的部分

- 不照搬 MCP 网关 / Cloudflare Tunnel / OAuth / Tauri 桌面 / 多平台适配器。
- 不做自动点击"允许运行"类确认（webdeck 的危险操作走确认闸或直接拒绝）。
- 不引入远程服务端口：M1 只走本机 CDP。

## 3. 模块对应

| webdeck 模块 | 借鉴来源 |
|---|---|
| `browser.py`（CDP 连接，不新开 tab） | webmcp-coder 的单浏览器/页面池约束 |
| `chatpage.py`（完成判定、只读新增、提交） | pi-agent 的权威完成事件 + webmcp-coder 的 baseline 读新增 |
| `protocol.py` / `state.py`（协议、去重） | 两者共同的"结构化契约 + 单写者"思路 |
| `scheduler.py`（分层/并发/超时/归位） | webmcp-coder 的 per-session 串行队列 |
| `verifier.py`（路径/引文/diff 校验） | webmcp-coder 的路径沙箱 + 原子写/diff 审阅 |
| `subagent.py`（单次结构化调用） | pi-agent 的"会话归属清晰、SDK 只做无主/一次性任务" |
