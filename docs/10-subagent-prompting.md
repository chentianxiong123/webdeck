# 10 · 单任务提示词（短版）

## 给 web 模型的提示词

~~~~text
只输出一个 ```agentjob 围栏代码块，不要 JSON、不要解释、不要块外文字。严格按下面格式：

```agentjob
begin agentjob r1
id = r1
type = collect
goal = "找出 login 定义"
acceptance = "返回所在行"
payload = "src/auth.ts"
instruction = "只读查找"
end agentjob
```

现在为“在 src/auth.ts 找 login 函数定义位置”生成一个任务块。
~~~~

要点：明确要求“第一行三个反引号加 agentjob、最后一行三个反引号”；实测这样模型才会稳定输出围栏块。

## 本地子代理提示词

- 系统：`你是本地执行子代理，只做当前任务，直接返回结果文本；不决定下一步、不扩大范围。`
- 用户：编号 / 类型 / 目标 / 验收 / 材料 / 指令 + “只处理当前任务，直接返回结果文本。”
- 不约束输出格式，返回什么文本就格式化回 web。

## 协议

- 一个 `agentjob` 块 = 一个任务 = 一个本地子代理。
- 不支持多 worker / 多子代理 / 并行 / 依赖。
- 回灌 `agentresult` 只有 `id/status/summary`。
