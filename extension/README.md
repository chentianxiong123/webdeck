# Webdeck 浏览器插件（控制面板）

## 启动本地服务
```bash
node src/cli.ts serve --config config.toml --port 8787
```
（后台：`setsid nohup node src/cli.ts serve --config config.toml > state/panel.log 2>&1 < /dev/null & disown`）

## 加载插件
Chrome → `chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选择 `extension/` 目录。

点工具栏图标打开侧边栏控制台：
- 看状态：运行/停止、模式、worker 数、并发、CDP、最近轮次
- 控制 worker 数量（1–12，默认 3）与启动/停止
- 编辑核心配置（agent/mode/model/scheduler）与浏览器选择器，保存回写 config.toml
- 扫描当前标签页的 `agentjob` / `agentresult` 块（兼容 `<pre><code class="language-agentjob">` DOM 与围栏文本）
