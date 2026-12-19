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

## 6. web 层收口与 mock 网页框架

按「入口就是 web」的方向收口：**web 层只保留两件事——扫网页任务块、回灌结果**。
之前从 webmcp-coder 移植的 `session_pool / prompt_builder / helpers / windows_launch /
gemini_url / session_import`（旧 server/session/import/Windows 启动器形态）不属于这两件事，
已从 `src/` 与测试中移除；相关测试重点改为：

- `tests/chatpage.test.ts`：输入框/发送键就绪、提交确认（用户消息数/回答数/生成信号/输入清空）、
  登录失效、快照稳定等待、pendingPrompt observer 路径、长文 fill/短文 typing
- `tests/input_observer.test.ts`：CDP 拟人点击（轨迹/失败同坐标兜底）、逐字输入、拖拽、
  observer 完成判定/验证码/超时/文本提取
- `tests/browser.test.ts`：CDP 选页（不新开 tab）、无匹配/无上下文/连接失败报错并断开

**mock 网页框架（借用自 AIweb2mcp `tests/mock_llm_site.py`）**：
`tests/helpers/mock_chat_site.ts` — TS 版真后端 + 真 DOM mock 聊天站：
- 页面节点对齐 webdeck 选择器：`.user-msg` / `.ai-msg` / `#input` / `#send-btn` / `#loading.typing`
- `POST /ask` 记录每个请求 start/end、requests、inFlight、maxConcurrent、history（证明串行/并发）
- 支持初始消息、延迟回复、按轮次生成下一轮 `agentjob` 块（压力测多轮）
- `tests/mock_chat_site.test.ts`：**mock 专项测试**（并发统计 maxConcurrent、延迟、reply 抛错 500、
  `/messages`、初始消息渲染、`<\/script>` 转义、普通文本 vs `<pre><code class="language-agentjob">` DOM 两种模式）
- `tests/e2e_mock_web.test.ts`：真实 Chrome（Playwright）跑端到端：
  1. 单轮：扫初始任务块 → 子任务 → 回灌 `[webdeck-result]` → 网页回复
  2. 压力测：8 轮 × 2 子任务 + 40ms 慢回复 → 断言 8 轮、16 次执行、requests=8、**maxConcurrent=1**、无重复/乱序、零 protocol_error、最终 ALL_DONE
  3. 超长结果文本（~2700 字）回灌 → fill/粘贴 + 长 prompt 锚定成功、网页回复正常
  4. **代码块 DOM 模式**：`renderCodeBlocks: true` 把 fenced 块渲染成 `<pre><code class="language-agentjob">`（innerText 无 fence 标记），Webdeck 仍能扫块并跑完 2 轮回灌
- 修复：`answerText/messagesText` 不再把换行 normalize 掉（否则 Markdown 代码块/多轮解析会重复绕一圈）；新增 `code_block_selector`（默认 `pre code`）从 DOM 代码块重建 fenced 文本。

**未接的旧 web 能力**（不再作为 web 层重点）：模型/开关切换、上传文件图片、会话续接/new_chat/
session_alive、任务闸门/平台冷却锁。
