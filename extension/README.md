# Webdeck 浏览器插件（控制面板）

## 启动本地服务
```bash
node src/cli.ts serve --config config.toml --port 8787
```
启动日志会打印 `token: ...`；在插件面板的“控制台 token”里填入同一个 token（header: `X-Webdeck-Token`）。API 只允许 `chrome-extension://` Origin，其他网页 Origin 返回 403。
（后台：`setsid nohup node src/cli.ts serve --config config.toml > state/panel.log 2>&1 < /dev/null & disown`）

## 加载插件
Chrome → `chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选择 `extension/` 目录。

点工具栏图标打开侧边栏控制台：
- 看状态：运行/停止、模式、agents、多个 web chat 目标（id/calls/是否续接）、CDP、最近轮次
- 启动/停止；每个 web chat target 可单独暂停/恢复
- 编辑核心配置（agent/mode/model/scheduler）与浏览器选择器，保存回写 config.toml
- 扫描当前标签页的 `agentjob` / `agentresult` 块（兼容 `<pre><code class="language-agentjob">` DOM 与围栏文本）
