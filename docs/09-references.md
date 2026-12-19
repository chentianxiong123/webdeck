# 09 · 参考资源与复用模块

原则：**能搬旧项目验证过的模块就不重写**。参考项目只读，不复制站点适配代码。

## 1. 旧项目 AIweb2mcp（直接移植）

| webdeck 模块 | 来源 | 搬过来的东西 |
|---|---|---|
| `src/waiting.ts` | `core/waiting.py` | `wait_until` 事件驱动等待、`settle` UI 过渡、唯一 `POLL_DELAY` |
| `src/errors.ts` | `core/errors.py` + `core/driver.py` | 异常类（Selector/Login/SessionLost/Captcha/Upload）+ 稳定错误码 `ERROR_CODE_MAP` + `error_json` |
| `src/input.ts` | `core/async_driver.py` | `_ReentrantLock`/`input_guard`（CDP 输入全局串行）、`_human_click`（缓动+微抖+同坐标兜底）、`_human_type`（非匀速/停顿/标点）、`_drop_files`（DataTransfer 拖拽） |
| `src/observer.ts` | `core/async_driver.py` + `core/driver.py` | 浏览器内 MutationObserver+Promise 状态机、anchor + `compareDocumentPosition` 圈定本轮回答、生成信号/稳定轮数、验证码检测、`_messages_text`/`_answer_text`/`extract_answer` |
| `src/browser.ts` | `core/browser.py` | `STEALTH` 反自动化指纹脚本；CDP 只断开连接不关用户浏览器 |
| `src/config.ts`（loadPlatformBrowserFields） | `core/config.py` Provider / `platforms_data.json` | 旧平台选择器字段映射进 `BrowserConfig`（`platform_key` 一键复用已实测选择器） |
| `BrowserConfig` 字段 | `core/config.py` Provider | 字段名对齐 `message_list_selector` / `answer_selector→assistant_selector` / `user_message_selector` / `exclude_selectors` / `generating_selector` / `done_text` / `answer_max_len` / `fallback_stable_rounds` / 拟人打字参数 |

## 2. 用户自己的项目：agentlink（SDK 控制本地 agent 的方法）

位置：`/home/a1/agentlink`（现行主线已改为插件模式；旧线 SDK 直驱整套代码/文档归档在
`archive/old/`，必须去那里看 SDK 控制方法）。

关键文档与代码：
- `archive/old/docs/EXPERIENCE-sdk-drive.md`：Pi SDK 四步驱动（建 session → prompt → 拿回复 →
  dispose，上下文连续）；`SessionManager.open()` 复用已有会话；`continueSession` 新版 SDK 不读。
- `archive/old/docs/DECISION-official-sdk-integration.md`：五家官方 SDK 横评（Pi/OpenCode 进程内；
  Claude/Codex/DSH 是 spawn+stdio 监督层）；官方 SDK 是唯一稳定集成路径。
- `archive/old/docs/DECISION-model-signal.md`：模型来源归一化 `pin > inherited > default`，
  `describeModel()` 报实际模型，禁止宿主 `PI_MODEL` 泄漏覆盖用户模型。
- `archive/old/docs/DECISION-runtime-isolation.md`：配置完全隔离（不读用户真配置；只复制凭据/软链会话），
  工具/权限/模型由我们显式配置。
- `archive/old/src/drivers/{pi,claude,codex,dsh,opencode}.js` + `drivers/index.js`：统一 `Driver`
  接口 `{name, create, drive, history?, describeModel?, dispose}`。
- `archive/old/src/driver-contracts.js`：SDK 导出的契约探针（升级改导出名时"装好就报警"）。
- 实战坑（五家打假供应商 test）：Pi `auth.json` 形状/`models.json` schema/`PI_CODING_AGENT_DIR`/
  SSE；Claude `~/.claude/settings.json` env 优先级高→`settingSources: []`；OpenCode 自定义 provider
  写 `opencode.json`、`Model.Ref`、`prompt` 异步入队要 wait+message.list；Codex `CODEX_HOME/config.toml`；
  DSH `DEEPSEEK_BASE_URL`/`DSH_HOME` + 流式 SSE 完整序列。

已落到 webdeck：
- `src/drivers/index.ts`：统一 `AgentDriver` 协议 + `ModelRef`（`normalize_model`/`same_model`）+
  `extract_last_assistant_text` + SDK/句柄契约探针 `probeDriverSdk`/`probeDriverHandle`。
- **五家驱动全部对接（TS 重写）**：`src/drivers/{pi,claude,codex,opencode,dsh}.ts` 直接移植/适配
  agentlink `archive/old/src/drivers/*.js` 的官方 SDK 驱动方法（保留原文件顶部注释里的各家坑），
  加上 `isolation.ts`/`atomic.ts`（运行时外围隔离 + 原子写 0600）。
  - `src/agents.ts` 的 `DriverClient`：`agent.mode=pi|claude|codex|opencode|dsh` → lazy import 驱动 →
    `create` → `drive` → `dispose`（每个子任务独立会话/无记忆）。
  - `pi`：默认 `SessionManager.inMemory()`（不落盘、不抢会话文件）；显式 `session_file` 才复用并校验漂移。
  - `claude`：常驻 `query()` 流 + FIFO result 结算；`settingSources` 默认 `[]` 隔离用户 settings。
  - `codex`：官方 app-server JSON-RPC（`turn/start` / `turn/steer`），不使用脆弱的 `Thread.run()` 薄壳。
  - `opencode`：`OpenCode.create()` 进程内 SDK；`prompt` 异步入队后 `session.wait` + `message.list` 取回复。
  - `dsh`：`@deepseek-ai/dsh-sdk-client` `DeepSeekHarness`；`profile`/`dsh_home` 显式配置；`close()` 回收子进程。
  - SDK 缺包/缺导出/句柄缺方法都明确报错（契约探针）。

## 3. 参考项目：webmcp-coder `webmcp-subagent`（控制 web）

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
- `src/chatpage.ts` 的 `submit()` 用它的 baseline + 发送确认 + 重试 + 发送按钮就绪策略；`wait_for_turn()` 用它的「新增回复 + generating + stablePolls」快照等待（无 pending prompt 时）。
- 有 pending prompt 时改走 AIweb2mcp 的浏览器内 observer（anchor 更准、浏览器内零轮询）。
- `src/verifier.ts` 的 workspace 路径边界 + `git apply --check` 对应它的路径沙箱/diff 审阅。
- `src/input.ts` 的拟人点击/打字/拖拽来自 AIweb2mcp，不改用 webmcp-coder 的普通 click/fill（那是更快但更机械的路径）。
- 不搬：MCP 网关/Tunnel/OAuth/Tauri 桌面/平台适配器/自动点击「允许运行」确认框（webdeck 不做自动确认危险操作）。

## 4. 还没接的旧模块（后续里程碑接）

- AIweb2mcp `core/upload_policy.py` / 附件完成态契约（`_wait_upload_ready` / 上传卡组件）→ 等落地文件上传时接。
- 平台模型/开关切换（`set_model` / `set_options` 两步法）→ 需要时接。
- 会话续接（`new_chat` / `resume` / `goto_session`）→ 需要接管已有会话时接。
- AIweb2mcp `core/archive.py` 归档适配器不相关，不接。

## 5. 沙箱测试框架（移植自 agentlink）

来源：`agentlink/archive/old/test/helpers/sandbox.js`、`fake-provider.mjs`、`agentlink/test/helpers/tmp.js`。

已落到 webdeck `tests/helpers/`：
- `sandbox.ts`：`TestSandbox` / `withSandbox` — 一次性 tmpdir 沙箱（`webdeck-sbx-*`）：
  - 把 `WEBDECK_PI_HOME` / `WEBDECK_CLAUDE_HOME` / `WEBDECK_CODEX_HOME` / `TEST_SANDBOX_ROOT` 指进沙箱，dispose 时恢复；
  - `preSeed` 预置工作区文件（拒绝绝对路径/`..` 逃逸）；`seedPi` / `seedClaude` / `seedCodex` 造假会话文件/transcript/rollout；
  - `exec` 在工作区跑子进程（捕获 stdout/stderr、超时 SIGKILL、记录子 PID，dispose 时尽力回收）；
  - `dispose` 幂等：回收子进程 → 恢复 env → 删目录 → 校验零残留。
  - 诚实边界：目录级隔离，不是内核级容器；子进程仍以当前 UID 跑。
- `tmp.ts`：`makeTempDir` 统一登记临时目录，进程退出统一递归清理（防 `/tmp` 残留）。
- `fake_provider_server.ts` + `fake_provider.ts`：假多协议 LLM 供应商（OpenAI `/v1/chat/completions`、Anthropic `/v1/messages`、Codex `/v1/responses`，都支持流式 SSE），记录命中到 hits JSON；测试零真 token、零真模型。
- 测试：`tests/sandbox.test.ts`（隔离/逃逸/超时强杀/dispose 幂等）、`tests/fake_provider.test.ts`（三协议可达+命中）、`tests/driver_sandbox.test.ts`（Pi/Claude/Codex 在沙箱里读种子会话的 describeModel/history）。

## 6. web 侧测试与模块（webmcp-coder，测试目录被裁剪后按文档+源码重建）

ref-project 的 webmcp-coder 测试目录在入库裁剪时被删，但 `docs/模块设计/网页子代理插件.md` 记录了
原测试清单；已按其文档+源码移植模块并重建测试：

| 模块（`src/web/`） | 来源 | 测试 |
|---|---|---|
| `session_pool.ts` | `sessions/session-pool.ts` | `tests/web_pool_prompt.test.ts`：同 sessionId 严格 FIFO 串行、跨 session 并行、抛错后队列恢复计数清零；IdleEvictionTracker active 期间不回收、嵌套计数、touch 重置、超时边界、onEvict 失败可重试、unregister/start/stop |
| `prompt_builder.ts` | `sessions/prompt-builder.ts` | 新会话完整约束/权限/项目/URL/task 模式、续接精简格式、无权限特例、buildSessionTitle 首行/空/截断 |
| `helpers.ts` | `sessions/helpers.ts` | 工具日志按时间正序、结果摘要 140 截断/空、自动确认计数、Zod issue 格式化、hasPersistedBrowserProfile |
| `windows_launch.ts` | `browser/windows-launch.ts` | Win32 参数转义（空/空格/引号/尾部反斜杠）、参数列表、WinSta0\Default 判定、非交互桌面提示、PowerShell 输出解析、启动脚本关键段 |
| `gemini_url.ts` | `providers/gemini-web/history-reader.ts` | 对话编号/多账号链接规范化与拒绝、ID 提取、页面标题清理、历史消息裁剪/索引/turnCount/latestReply |
| `session_import.ts` | `sessions/session-import.ts`（纯函数） | URL 规范化匹配、同项目匹配跳过 closed/null、接管标题回退、标题/状态/进度推导 |
| `src/browser.ts` | CDP 入口 + AIweb2mcp STEALTH | `tests/browser.test.ts`：按 URL 片段选页、不新开 tab、无匹配/无上下文/连接失败报错并断开、close 断开 |

**未移植**（AIweb2mcp 侧对应测试，等对应能力接进 webdeck 再加）：
- `set_model` / `set_options` 两步法模型档切换（原 `test_driver_logic.py`）
- 上传文件/图片拖拽与完成态契约（原 `test_upload_file.py` / `test_upload_policy.py`）
- 会话续接/new_chat/session_alive（原 `test_session_lifecycle.py`）
- 任务闸门/平台冷却锁（原 `test_task_gate.py` / `test_scheduler.py`）
