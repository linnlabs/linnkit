# 持久系统通知

Host 需要把权限变化、资源状态变化等事实交给 Agent 时，可以在运行起点和一批工具结算后送达通知。
两处共用同一个围栏种类、一条 `context_injection` 事件和同一套历史回放规则。
通知不增加用户发言数，也不改变当前轮的起点。

| 需要交给模型的内容 | 使用的入口 | 何时可见 |
|---|---|---|
| Host 已经发生的事实 | 持久系统通知 | 从送达后的第一次模型调用起，本次运行持续保留，后续可重载 |
| 用户的补充要求 | [PendingUserInputPort](./mid-run-user-input.md) | 整批工具结算后，按用户原话进入上下文 |
| 每次调用按规则产生的提示 | [System Reminder](./context-engineering.md#system-reminder) | 仅本次调用 |
| 构建请求时提供的上下文 | [普通围栏](./context-fences.md) | 按注册策略组装和清理 |

## 1. 注册与装配

Host 用 `@linnlabs/linnkit/context-manager` 的 `createFenceRegistry` 注册自己的 `FenceDescriptor`。
例如可以注册 `access-change`，用 formatter 展示权限变化。框架不解释种类和正文。

| 字段 | 通知围栏的约定 |
|---|---|
| `kind` | Host 分配的 kebab-case 名称，历史回放继续使用同一个名称 |
| `lifetime` | `persisted` |
| `llmRole` | `user`，兼容只接受顶层 system 指令的模型协议 |
| `placement` | `after-current-user` 指定起点位置。中途送达由实际事件顺序决定，之后不会移到更新的工具批次后面 |
| `formatter` | 根据原文和 `attrs` 确定性生成标签内部的正文。不可信的动态字段由 Host 按自己的格式转义 |

把**同一个 registry** 交给 Graph local 的 `notificationFenceRegistry`、`BaseAgentTask`、
`AgentMessageOrchestrator` 和 `formatAgentLlmMessages` 的 `fenceRegistry`。Graph 只查询注册策略，
Context Manager 在发给模型时调用 formatter。缺少注册或策略不符会报错，重载时也要保留历史用到的注册。

需要中途送达时，另在 Graph local 装配 `pendingNotificationPort`，类型 `PendingNotificationPort`
从 `@linnlabs/linnkit/runtime-kernel` 导入。使用 [ExecutionCheckpointPort 和 checkpointWriter](./persistence.md#可恢复执行的显式接入)
把事实与断点放在同一短事务内。单独使用普通 Checkpointer 无法在工具节点内确认提交，装配该端口的
ToolNode 会在执行工具前拒绝这种配置。

两项运行能力都不写入 checkpoint。新运行由 `startSession` 的 local 传入，暂停后由 `continueSession`
的 `capabilities` 重新传入，等待交互后由 `resumeSession` 的 `localPatch` 重新传入。
不要把父运行的队列传给子运行。普通围栏、原有插话端口和未启用通知的 Host 可以沿用原装配。

## 2. 两个送达点

### 运行起点

Host 先把本轮 `user_input` 放进 `history`，并将 `request.currentUserEventId` 绑定到这条输入。
在 `request.fences` 里传入带 **`notificationId`** 的 `FenceInjection`，同时给出 `kind`、非空
`content` 和可选的 JSON 对象 `attrs`。`notificationId` 使用 Host 为该事实分配的全局唯一 ID。
需要保存或展示的附加字段放在 `attrs`，普通围栏的开放 `metadata` 不作为通知载荷。

`GraphExecutor.startSession` 将这些条目按请求顺序发布为 `delivery: 'run_start'`，放在起点输入之后，
随初始断点提交。图内请求只留下普通围栏。后续调用和恢复直接消费历史，不再重新注入。
Host 应按初始事务实际提交的 ID 结清自己的待送达项，首个模型调用之后发生的失败不会撤销这笔提交。
起点不自动从中途队列取条目。只在构建 Prompt 时调用 `BaseAgentTask` 不会写入 EventStore。

### 工具批次之间

`PendingNotification` 提供 `id`、`kind`、非空 `content`、可选 `attrs` 和可选毫秒 `timestamp`。
同一事实重试时保留 ID。`PendingNotificationPort` 和插话端口有各自的队列。

1. 只有整批工具已结算、下一步回到 `llm` 且还有步数时，Graph 才调用 `claim()`。
   等待交互、`yield_after_batch`、`terminateRun`、协议熔断、暂停、取消或步数耗尽时，条目留给 Host。
   最后一轮模型直接作答时也没有新的取用点。恢复调用本身不额外取用，若恢复后有同批剩余工具，等整批完成。
2. 取用期间 Host 锁定条目，避免撤回后仍被送达。已取用但在发布前收到暂停或取消时归还。
   顺序固定为本批全部 `tool_output`、`delivery: 'mid_run'` 的通知、用户插话。各队列内部保留取用顺序。
3. 通知和插话随同一个回到 `llm` 的工具边界提交。并行工具仍逐个提交结果。
   发布或提交失败时调用 `release(ids)`，提交成功才调用 `confirm(ids)`。确认失败时已提交的事实仍有效。
4. Host 可以把未送达的条目留到新运行，把 `id` 作为起点围栏的 `notificationId`。
   同一批及 Graph 已加载历史中已存在的通知按 ID 去重，重投只确认，不重发、不改首次送达时点。
   正文相同而 ID 不同的通知各自保留。历史只加载一部分时，Host 还要用持久 ID 核对队列。

## 3. 事件、模型与回放

`@linnlabs/linnkit/contracts` 提供 `ContextInjectionEvent`、`createContextInjectionEvent`、
`SSEContextInjectionEvent`。两个送达点都由 Graph 创建事实，通过 execution 的 `RuntimeEventSink`
进入同一 publisher。Host 不要再从返回结果发布一次。已有独立入站事务的 Host 可用 creator 构造草稿，
遵循[入站事实的单一发布链](./persistence.md)，把已接纳事实按顺序放入历史。

- 事件和 SSE 都有 `type: 'context_injection'`、`source: 'host'`、`delivery`、`fence_kind`、`content`
  和可选 `attrs`。`runtimeEventToSSEEvent` 保留原 ID，客户端经 `validateSSEEvent` 校验并核对归属后，
  按 ID 确认实时送达和合并历史。实时发布早于断点事务完成，重连后以已提交的事实为准。
- `AiMessage` 的类型仍是 `context_injection`。`metadata.hostNotification` 保留 `source` 和 `delivery`，
  `fenceKind`、`fenceAttrs`、`fencePlacement` 记录围栏信息。普通当前轮围栏照常组装，通知单独保留。
- 发给模型时每条通知独占一条 `user` 消息，框架在 formatter 的输出外加上
  `<system-notification source="host">` 和 `</system-notification>`。适配器需要合并相邻 user 轮次时，
  把通知放在所有 `tool_result` 块之后的独立文本块，禁止拼入工具结果。
- 身份来自 Host 的事件入口和结构化消息边界。工具能返回一样的标签，但其内容始终属于关联调用的
  `tool_output`。不要扫描文本生成通知或据此授予权限。标签本身无法保证模型永远不被误导。
- 本轮从运行起点的 `user_input` 开始。两类通知都进入本轮核心上下文，不进入自动压缩替换区间。
  下一轮按既有历史预算和压缩策略处理。若另有跨轮必保留需求，使用 `alwaysKeepFenceKinds`。

## 4. 接入验证

`@linnlabs/linnkit/testkit` 的 `createPendingNotificationQueue()` 提供内存队列，`port` 交给 Graph。
`createGraphScenario` 传入 `fenceRegistry` 后，可用 `start` 的 `request.fences` 模拟起点通知，
在模型或工具脚本中用 `scenario.notify()` 提交通知。检查 `scenario.notifications.delivered()`、
`undeliveredNotifications`、`history()` 和 `modelCalls()`，并核对工具返回同样标签时仍保持 tool 身份。
完整场景见 [Graph 通知测试](https://github.com/linnlabs/linnkit/blob/main/src/testkit/scenario/__tests__/notifications.test.ts)。
