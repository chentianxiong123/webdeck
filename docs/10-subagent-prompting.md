# 10 · 最小提示词

## 给 web 模型

~~~~text
只输出一个 Markdown 围栏代码块：第一行是三个反引号加 agentjob，最后一行是三个反引号。不要 JSON、不要解释、不要块外文字。

```agentjob
task = 找出 login 函数定义位置
scope = src/auth.ts
```
~~~~

只有两行：`task` + `scope`。没有 id/type/goal/acceptance。

## 给本地子代理

不设系统提示词、不设格式约束；只发：

```
任务: <task>
范围: <scope>
```

子代理返回什么文本，就直接作为 `agentresult` 回灌。
