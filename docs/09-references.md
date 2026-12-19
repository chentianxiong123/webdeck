# 09 · 参考资源与复用模块

原则：**能搬旧项目验证过的模块就不重写**。参考项目只读，不复制站点适配代码。

## 1. 旧项目 AIweb2mcp（直接移植）

| webdeck 模块 | 来源 | 搬过来的东西 |
|---|---|---|
| `webdeck/waiting.py` | `core/waiting.py` | `wait_until` 事件驱动等待、`settle` UI 过渡、唯一 `POLL_DELAY` |
| `webdeck/errors.py` | `core/errors.py` + `core/driver.py` | 异常类（Selector/Login/SessionLost/Captcha/Upload）+ 稳定错误码 `ERROR_CODE_MAP` + `error_json` |
| `webdeck/input.py` | `core/async_driver.py` | `_ReentrantLock`/`input_guard`（CDP 输入全局串行）、`_human_click`（缓动+微抖+同坐标兜底）、`_human_type`（非匀速/停顿/标点）、`_drop_files`（DataTransfer 拖拽） |
| `webdeck/observer.py` | `core/async_driver.py` + `core/driver.py` | 浏览器内 MutationObserver+Promise 状态机、anchor + `compareDocumentPosition` 圈定本轮回答、生成信号/稳定轮数、验证码检测、`_messages_text`/`_answer_text`/`extract_answer` |
| `webdeck/browser.py` | `core/browser.py` | `STEALTH` 反自动化指纹脚本；CDP 只断开连接不关用户浏览器 |
| `webdeck/profiles.py` | `core/config.py` Provider / `platforms_data.json` | 旧平台选择器字段映射进 `BrowserConfig`（`platform_key` 一键复用已实测选择器） |
| `BrowserConfig` 字段 | `core/config.py` Provider | 字段名对齐 `message_list_selector` / `answer_selector→assistant_selector` / `user_message_selector` / `exclude_selectors` / `generating_selector` / `done_text` / `answer_max_len` / `fallback_stable_rounds` / 拟人打字参数 |

## 2. 参考项目 A：DeepSeek Harness Python SDK（SDK 控制本地 agent）

位置：`ref-project/agent/deepseek-harness/python/sdk`

读到的关键机制：
- `DeepSeekHarness(dsh_home=..., cwd=..., profile=..., provider=..., model=...)` 懒启动子进程；必须显式 `dsh_home`（不发现 `~/.dsh`）。
- `harness.run(input, session_id=...)` 返回 `RunResult(session_id, final_response, finish_reason, events, notifications)`；`session_id` 复用才延续历史，新 id = 新会话。
- `profile="sdk-minimal"` 提供持久 shell/read_image/本地执行/JSONL 会话；权限预设通过 profile/`resume_session(options)` 配置。
- 协议/传输失败抛 `SdkProtocolError`；`finish_reason` 不是 `completed` 要当失败。
- 同步 SDK 调用会阻塞，需要放线程。

落到 webdeck（`webdeck/dsh_agent.py`）：
- 与 `LocalModelClient` 同一个 `chat_json()` 接口，`agent.mode="dsh"` 即可切换。
- **每个任务用新 `session_id`**（不 resume、无记忆），用完即弃。
- `dsh_home` / `cwd=workspace` / `profile` / `provider` / `model` 全部显式配置；缺依赖或缺 home 明确报错。
- `finish_reason` 非 completed 抛 `SubagentError`。
- 同步 `harness.run` 放 `asyncio.to_thread`，并用锁串行使用单个 harness 进程。
- 未接：持久恢复、权限审批回调、插件安装、Office（当前不需要）。

## 3. 参考项目 B：webmcp-coder `webmcp-subagent`（控制 web）

位置：`ref-project/webmcp-coder/plugins/webmcp-subagent/src`

读到的关键机制：
- **baseline 快照**：提交前记 `count + latestText`，之后只认新增/变化的回复，旧回复永不冒充本轮。
- **提交确认**：发送后确认「用户消息数 +1 / 生成元素可见 / 回答数 +1 / 输入框清空」任一成立才算提交成功；最多重试 3 次。
- **发送按钮就绪**：可见 + enabled + `aria-disabled != true` 才点击；没有按钮才回退 Enter。
- **稳定判定**：`!generating && latestText 非空`，文本不变连续 3 次才返回。
- **登录判定**：输入框就绪 vs 登录入口/登录跳转 URL。
- **单浏览器单写者**：同一 provider 只持有一个浏览器进程（Chrome 锁 userDataDir），session→page 映射，同 session 串行队列。
- **路径沙箱与 diff 审阅**：realpath/软链校验、原子写、Unified Diff。

落到 webdeck：
- `chatpage.py` 的 `submit()` 用它的 baseline + 发送确认 + 重试 + 发送按钮就绪策略；`wait_for_turn()` 用它的「新增回复 + generating + stablePolls」快照等待（无 pending prompt 时）。
- 有 pending prompt 时改走 AIweb2mcp 的浏览器内 observer（anchor 更准、Python 零轮询）。
- `verifier.py` 的 workspace 路径边界 + `git apply --check` 对应它的路径沙箱/diff 审阅。
- `input.py` 的拟人点击/打字/拖拽来自 AIweb2mcp，不改用 webmcp-coder 的普通 click/fill（那是更快但更机械的路径）。
- 不搬：MCP 网关/Tunnel/OAuth/Tauri 桌面/平台适配器/自动点击「允许运行」确认框（webdeck 不做自动确认危险操作）。

## 4. 还没接的旧模块（后续里程碑接）

- `upload_policy.py` / 附件完成态契约（`_wait_upload_ready` / 上传卡组件）→ 等落地文件上传时接。
- 平台模型/开关切换（`set_model` / `set_options` 两步法）→ 需要时接。
- 会话续接（`new_chat` / `resume` / `goto_session`）→ 需要接管已有会话时接。
- `archive.py` 归档适配器不相关，不接。
