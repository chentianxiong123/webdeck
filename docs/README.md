# webdeck 文档

按阅读顺序：

1. [01-architecture.md](01-architecture.md) — 定位、结构、角色边界
2. [02-protocol.md](02-protocol.md) — 最小任务块/回灌协议、多 web chat/多会话/多 agent 指向
3. [03-scheduler.md](03-scheduler.md) — 单任务调度、平台 FIFO 串行锁、限速/上限
4. [04-verification.md](04-verification.md) — 早期验证层设计（已收敛为原始文本回灌）
5. [05-entry.md](05-entry.md) — 真浏览器 CDP 入口、拟人输入、DOM 扫描
6. [06-local-subagents.md](06-local-subagents.md) — 本地多 agent 共存与路由
7. [07-security.md](07-security.md) — 安全、隔离、合规边界
8. [08-roadmap.md](08-roadmap.md) — 里程碑与未决问题
9. [09-references.md](09-references.md) — AIweb2mcp / agentlink 借鉴点
10. [10-subagent-prompting.md](10-subagent-prompting.md) — 最终提示词与 WLP 格式

约定：文档只写机制与坑，不写个人机器路径与时间流水；不含站点适配与绕过风控的实现。
