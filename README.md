# webdeck

真网页入口（真实浏览器 / CDP）+ web 大模型当**唯一大脑** + 本地小模型当**手脚**。

## 定位

- **入口**：用户平时使用的真实浏览器聊天页（真实登录态、真实指纹）。
- **大脑**：网页版大模型，唯一拥有判断 / 规划 / 验收权的角色。
- **手脚**：本地小模型子代理，短命、无记忆、无判断权，只做取证与精确改写。
- **程序**：纯粹的调度器 + 验证层，不理解语义。

不做反代、不开对外 API 网关、不对外提供服务、不批量注册、不绕付费。

## 核心流程

```
用户真实网页对话
  └─ 大模型输出 `agentjob` 自研行式块（WLP，禁止 JSON）
       └─ 页面扫描器（完成判定 + 幂等去重）
            └─ 调度器（校验 → 拓扑分层 → 扇出 → 超时/失败隔离 → 归位）
                 └─ 本地小模型子代理（取证 / 精确改写）
                      └─ 验证层（引文逐字校验 / diff apply / 测试 / 覆盖率）
                           └─ 唯一通道回灌页面
                                └─ 大模型综合复核 → 下一轮或结束
```

## 核心不变量

1. **判断权归大脑**；小模型零权限（schema + 工具白名单 + 沙箱）。
2. **小模型输出是不可信候选证据**，必须经验证层核对，不能假设它"零判断"。
3. **单通道**：只有调度器能回灌页面；小模型不能发消息、不能递归扇出。
4. **单会话单活跃循环**；同资源写串行；同平台严禁并发。
5. **事件驱动判定**：一切等待用信号（停止键 / 发送键 / loading / 稳定轮数），不猜固定毫秒。
6. **失败显式**：不静默兜底；不确定就返回 `uncertain`，交回大脑。
7. **合规**：仅自有账号、个人研究、合规自用；仓库不含站点适配与非公开风控对抗实现。

## 运行

```bash
npm install --legacy-peer-deps --ignore-scripts   # Node >=22.18，原生跑 .ts
npm test                 # node --test tests/*.test.ts
npm run typecheck        # tsc --noEmit
node src/cli.ts doctor --config config.toml
node src/cli.ts parse <file>
node src/cli.ts run --config config.toml
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/01-architecture.md](docs/01-architecture.md) | 总体架构、角色边界、完整回合、已知风险 |
| [docs/02-protocol.md](docs/02-protocol.md) | `agentjob` / `agentresult` 文本协议、完成判定、幂等、回灌 |
| [docs/03-scheduler.md](docs/03-scheduler.md) | 下放判据、DAG 分层、并发/超时、归位、补查闭环 |
| [docs/04-verification.md](docs/04-verification.md) | 三层锁、静默失败、验证层、改写档位 |
| [docs/05-entry.md](docs/05-entry.md) | CDP 真网页入口、浏览器约束、输入/DOM 扫描、回环状态 |
| [docs/06-local-subagents.md](docs/06-local-subagents.md) | 本地小模型子代理契约、提示词铁律、扇出粒度 |
| [docs/07-security.md](docs/07-security.md) | 威胁模型、注入、隔离、白名单、审计 |
| [docs/08-roadmap.md](docs/08-roadmap.md) | MVP 里程碑、验收判据、未决问题 |
| [docs/09-references.md](docs/09-references.md) | 两个参考项目的借鉴点与模块对应 |
| [docs/10-subagent-prompting.md](docs/10-subagent-prompting.md) | 子代理可收敛提示词、多子代理契约与扫描格式 |

## 状态

TypeScript 版已全部重写（`src/` + 141 个 node:test 测试；模型/协议通信全部使用自研行式块 WLP，禁止 JSON）；五家本地 agent 官方 SDK 驱动（pi/claude/codex/opencode/dsh）全部对接（复用 agentlink 旧线驱动方法）；已移植 AIweb2mcp 已验证的 observer/拟人输入/错误契约/平台选择器，以及 webmcp-coder 提交确认策略。已移植 agentlink 沙箱测试框架（TestSandbox/withSandbox + 假多协议 provider + 临时目录退出清理）；web 层已收口为「扫任务块 + 回灌结果」两件事；本地子代理为 1 web + N 个长命 SDK worker（默认 3，短命兜底），子代理返回原始文本由调度器格式化回灌，支持多子代理并行扇出，并借用 AIweb2mcp `mock_llm_site` 做了 TS mock 网页框架 + 真实 Chrome 端到端/多轮压力测试（`tests/e2e_mock_web.test.ts`）。Python 旧版封存在 tag `v0.1.0-python`。旧 `mybilibili-java` 主线完整保留在分支 `legacy/mybilibili-java`。
