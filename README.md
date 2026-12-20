# webdeck

**真实网页聊天入口（Chrome/CDP + 插件控制台）+ web 大模型当大脑 + 本地多 agent 当手脚。**

## 定位

- **入口**：用户自己真实浏览器里打开的多个 web chat 页面/tab（真实登录态、真实指纹、不新开 tab）。
- **大脑**：网页版大模型。平时正常聊天；需要本地动手时附一个自研行式任务块 `agentjob`（`task` / `scope` / 可选 `agent`）。
- **手脚**：本地 agent（`[agent]` default + `[agents.<name>]` 命名多 agent；pi / claude / codex / opencode / dsh 官方 SDK 或 OpenAI 兼容端点），长命 worker 池，各自独立 session；只执行当前任务，返回原始文本。
- **程序**：无智力调度器 + 平台 FIFO 整轮锁 + 会话续接状态 + 控制台服务；不做反代、不对外服务、不批量注册、不绕付费。

## 核心流程

```
用户浏览器里多个 web chat tab（商汤 / 豆包 / ... 任意当前打开的）
  └─ 模型正常聊天；需要派任务时附 ```agentjob 围栏块（禁止 JSON）
       └─ 扫描所有代码块 → 候选校验 → 去重 → 格式错自动提醒
            └─ 同平台 FIFO 平台队列（整轮锁：执行 → 回灌 → waitIdle 等回复生成完）
                 └─ AgentPool 按 agent 路由到 default / 命名 agent 的长命 worker
                      └─ 原始结果回灌原页面 [webdeck-result] page=<id> agent=<name>
                           └─ 网页模型继续对话/下一轮
```

## 核心语义

1. **一切按当前打开的 tab 行事**：开了哪些平台就挂哪些；后来新开 tab 自动接管，关掉自动卸载；配置了但没开的平台只记录 `missing`，不报错。
2. **会话平等持久化**：每个 `(平台, cid/url)` 独立 `state/conversations/...`（claims/calls/audit）；切会话不覆盖旧会话，没有“当前活跃会话”特权。
3. **同平台串行、跨平台并行**：同平台所有 tab/会话平等进入同一 FIFO 平台队列，整轮锁覆盖执行+回灌+等待网页回复生成完成；跨平台并行。
4. **多下游 agent 共存**：任务块 `agent = 名字` 路由；不写用 `default`；同 agent 串行排队、不同 agent 并行；未知 agent 明确回灌失败。
5. **协议极简自研行式（WLP）**：`task` / `scope` / 可选 `agent`，禁止 JSON；扫描回复里所有代码块；格式错提醒有上限，不猜半截。
6. **失败显式**：会话丢失、登录失效、验证码、未知 agent、超限都明确报错/回灌失败，不静默兜底。
7. **节奏与安全**：轮次间随机冷却、平台错误冷却、每日轮次上限、格式提醒上限、面板 token + `chrome-extension://` Origin 白名单、真实 Chrome 不注入 stealth、子代理驱动沙箱隔离。
8. **合规**：仅自有账号、个人低频率研究自用；仓库不含站点适配绕过/非公开风控对抗实现。

## 运行

```bash
npm install --legacy-peer-deps --ignore-scripts   # Node >=22.6，原生跑 .ts
npm test                 # node --test tests/*.test.ts（166 个全 mock 测试）
npm run typecheck        # tsc --noEmit
node src/cli.ts doctor --config config.toml
node src/cli.ts parse <file>
node src/cli.ts run --config config.toml      # 一次性按当前打开的 tab 跑
node src/cli.ts serve --config config.toml    # 控制台服务（插件用；打印 token）
```

浏览器插件控制台在 `extension/`（Chrome 侧边栏：状态/启停/配置/扫描当前页块），使用见 [extension/README.md](extension/README.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/01-architecture.md](docs/01-architecture.md) | 总体架构、角色边界 |
| [docs/02-protocol.md](docs/02-protocol.md) | 最小任务块/回灌协议、多 tab/多会话/多 agent 目标指向 |
| [docs/03-scheduler.md](docs/03-scheduler.md) | 单任务调度、平台串行、冷却/每日上限/提醒上限 |
| [docs/04-verification.md](docs/04-verification.md) | 早期验证层设计（已收敛为原始文本回灌） |
| [docs/05-entry.md](docs/05-entry.md) | CDP 真浏览器入口、拟人输入、DOM 扫描 |
| [docs/06-local-subagents.md](docs/06-local-subagents.md) | 本地多 agent 共存与路由 |
| [docs/07-security.md](docs/07-security.md) | 安全、隔离、合规边界 |
| [docs/08-roadmap.md](docs/08-roadmap.md) | 路线与未决问题 |
| [docs/09-references.md](docs/09-references.md) | AIweb2mcp / agentlink 借鉴点 |
| [docs/10-subagent-prompting.md](docs/10-subagent-prompting.md) | 最终 web 模型提示词与本地子代理提示词 |

## 状态

TypeScript 全量重写完成：多 web chat 页面共存（`[[targets]]` 按站点覆盖 browser 选择器 + `TabSupervisor` 自动挂载/卸载）、多下游 agent（`[agents.<name>]`）、会话级状态独立持久化、同平台 FIFO 整轮平台锁、多 agent 并发路由、CDP 真浏览器 + 插件控制台 + 本地 `serve` 服务均已实现；166 个全 mock 测试（含真实 Chrome headless 对 mock 站的端到端）全绿，typecheck 0 错。真机链路验证过商汤 + pi SDK（`agnes/agnes-3.0-flash`）。Python 旧版封存在 tag `v0.1.0-python`；旧 `mybilibili-java` 主线保留在分支 `legacy/mybilibili-java`。
