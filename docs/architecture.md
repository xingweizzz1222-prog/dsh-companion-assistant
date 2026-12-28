# 一条偏好如何生效

```mermaid
flowchart TD
  A[DSH 本人输入] --> B{输入与授权核验}
  B -->|明确手动保存| E[本地证据和范围核对]
  B -->|已开启自动记忆| C[记忆模型提出候选]
  C --> E
  E -->|证据不足或冲突| F[待观察或待确认]
  E -->|证据充分| G[当前 Profile 的 SQLite]
  F -->|确认或证据补足| G
  G --> H[有效画像]
  I[新问题和会话规则] --> J[本地检索或智能选取]
  H --> J
  J -->|授权使用且相关| K[聊天模型的参考上下文]
```

## 为什么分成两次判断

“讲解方程先举例”只在一次任务中出现时，可能只是本次需求。在独立场景里反复出现的做法才有机会成为习惯。用户明确表示“以后”的偏好可以直接带作用范围。模型建议需要原话支持，不能用模型生成的推断替代证据。用户明确纠正可让冲突的旧推断暂停。

回答阶段重新判断当前任务。比如普通代码排错时可以先指出可疑行，但做编程练习时只给提示。如果本轮明确要求直接给结果，本轮指令优先。情境选择只影响提供的参考，不授予执行命令或读写其他数据的权限。

## 代码入口

| 职责 | 实现 |
| --- | --- |
| 插件注册、本地管理接口 | [index.ts](../packages/plugin/src/index.ts) |
| 宿主事件、会话和请求生命周期 | [runtime](../packages/plugin/src/runtime/runtime.ts) |
| 模型选择及调用授权 | [model-settings](../packages/plugin/src/runtime/model-settings.ts) |
| 消息来源、证据引用与核查 | [trusted-input](../packages/plugin/src/runtime/trusted-input.ts)、[semantic](../packages/plugin/src/semantic/) |
| 候选、冲突与状态变更 | [memory-service](../packages/plugin/src/memory/memory-service.ts) |
| 本地持久化 | [sqlite-repository](../packages/plugin/src/memory/sqlite-repository.mjs) |
| 会话规则、当前场景和表达习惯 | [session-rules](../packages/plugin/src/runtime/session-rules.ts)、[scene-selection](../packages/plugin/src/runtime/scene-selection.ts)、[interaction](../packages/plugin/src/runtime/interaction.ts) |
| DSH 设置页 | [client.ts](../packages/plugin/client.ts)、[management.ts](../packages/plugin/ui/management.ts) |

持久层从宿主解析 Profile，使用独占连接和独立校验文件。无法确定配置、库被占用或校验失败时，停止记忆读写并在设置页提示。旧会话中已经发送过的内容不受新写入影响。
