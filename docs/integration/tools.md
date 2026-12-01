# Tools · 注册工具集

> **What** · 把工具注册进 linnkit —— `ToolRuntimePort` 接入面 + `ObservationPreviewPort` 治理超长 observation。
> **When to read** · 要给 agent 加工具；要治理超长 observation；接 MCP / 远程工具；review 既有工具实现。
> **Prerequisites** · [`02-quickstart.md`](./02-quickstart.md)；写自定义工具前推荐先读 [`tool-development-guide.md`](./tool-development-guide.md) ⭐。
> **Key exports** · `BaseTool` / `ToolRuntimePort` / `ObservationPreviewPort` / `ToolExecutionContext` / `ToolCallStreamingPolicy` / `computeToolIdempotencyKey` from `@linnlabs/linnkit/runtime-kernel`。
> **Related** · [`tool-development-guide.md`](./tool-development-guide.md) ⭐ · [`tool-history.md`](./tool-history.md) · [`context-engineering.md` §6](./context-engineering.md)

## 1. linnkit 给你的合同

- `BaseTool` + `CommonParameterTypes`（来自 `@linnlabs/linnkit/runtime-kernel`）：抽象类，要求实现 `name` / `description` / `parameters` / `run(args, context)`。`run` 必须返回 `Promise<string>`，且成功结果必须是 `JSON.stringify({ data, observation })` 格式。
- `ToolExecutionContext`（同上）：工具执行时收到的 runtime 最小上下文。
- `ToolSchemaBuildRequest` / `ToolRuntimePort` / `ToolCatalogPort` / `ToolExecutionPort`（同上）：把工具集合装成“runtime 可调用”的合同。Linnkit 在每次调用前把通用 `AgentInvocationRequest` 原样交给 Host 构建 Schema，但不解释 Host 的扩展字段。Linnkit 不接收前端展示配置；组件、标题、图标和布局属于具体产品的 Renderer registry。
- `ObservationPreviewPort`（同上）：工具产出 observation 在 UI 展示前的预览决策点。
- `TokenizerPort`（来自 `@linnlabs/linnkit/ports`，0.8.0+）：host 可选注入的上下文预算 token 估算合同；它不属于工具执行，但会影响工具 observation / tool_calls 在上下文窗口里能保留多少。
- `ensureToolContextRuntimeCapability`（同上）：把 runtime 必需的保留字段补进 host 的 patch，避免手抖漏字段。
- `ToolIdempotencyPolicy` / `computeToolIdempotencyKey`（同上）：声明 `conversation | turn` scope，并按正式 32-hex 合同生成稳定 key。详细语义见 [`tool-development-guide.md §3.2`](./tool-development-guide.md#32-幂等执行合同)。
- `ToolCallStreamingPolicy`（同上）：工具按需声明早期占位或参数快照；未声明时不发布未接纳的流式生命周期事件。该 policy 只进入 Linnkit invocation context，不进入 provider options。
- `ToolRuntimeDefinition.parallel` / `BaseTool.parallel`（0.48.0+，同上）：声明该工具可与同一次回复里相邻的可并行调用同时执行；未声明即串行，行为与以前相同。规则见 [§5.1](#51-并行执行)。

## 2. linnkit 自带的 mock primitive

- `createToolContextFixture`（来自 `@linnlabs/linnkit/testkit`）：最小 `ToolExecutionContext`，已自动通过 `ensureToolContextRuntimeCapability` 补全 runtime 字段。

## 3. 你必须做的

1. 把每个工具定义为 `BaseTool` 的子类（或满足 `AgentTool` 接口的对象）；详细规范见 [`tool-development-guide.md`](./tool-development-guide.md)。
2. 决定哪些字段走通用 `ToolExecutionContext`，哪些走 host patch；patch 必须经 `ensureToolContextRuntimeCapability` 补齐保留字段。
3. 把工具集合装进 host 的 `ToolManager` / `ToolRuntimePort` 实现，让 runtime 在 LLM 决策返回 tool calls 时能 dispatch。
4. 实现 `ObservationPreviewPort`，决定超长 observation 的完整副本写到哪里；再在 runtime assembly 里传给 `createDefaultGraphExecutor({ observationPreview })` 或你的自定义 `ToolNode` 装配。
5. 把 AgentSpec 与工具集合装配在一起；详细规范见 [`agent-registration-guide.md`](./agent-registration-guide.md)。
6. 只有真正有副作用且同参重试必须复用成功结果的工具才声明 `idempotency`；确认 scope 身份注入、成功缓存复用和跨进程边界，见 [`tool-development-guide.md §3.2`](./tool-development-guide.md#32-幂等执行合同)。
7. 只给互不依赖、耗时长、不改同一份数据的工具声明 `parallel: true`，并在 `getToolDefinition` 里原样返回该字段；需要时在 ToolNode 装配处设置 `maxParallelToolCalls`。见 [§5.1](#51-并行执行)。

如果工具 Schema 依赖本次产品配置，Host 应在 `getToolSchemas(ToolSchemaBuildRequest)` 边界校验自己的扩展请求字段，再派生窄小的 Host 上下文交给具体工具。完整 query/history 不应暴露给所有 concrete/plugin tools。不要把用途模型 ID、产品模式或开放 metadata Map 加回 Linnkit；框架只拥有调用时机和通用 invocation。

工具需要把图片交给下一轮模型时，工具只返回 `StructuredToolResult.modelInput.attachments` selection；host 实现并注入 `ToolModelInputResolverPort`，负责 scope 与完整性。linnkit 只拥有 selection 解析时机、工具配对和失败生命周期，不认识 asset 表、文件路径、具体 provider 或产品工具名。

调用方能否看图由 Host 判断，linnkit 不在工具定义上声明图片要求，也不在执行前查模型；没有模型的 Host 主动调用照常执行。完整规则见 [`tool-development-guide.md §7.4`](./tool-development-guide.md)。

## 4. 你不要做的

- 不要让工具直接吃 host 的全局单例（数据库、配置中心等都按 patch / context 注入）。
- 不要把 runtime 保留字段（`__runtime` / `__capabilities`）手工拼进 patch；统一过 `ensureToolContextRuntimeCapability`。
- 不要从 deep path 抓 helper（凡是没出现在 `@linnlabs/linnkit/runtime-kernel` 公开符号里的，下个 minor 可能就消失）。
- 不要在 ToolNode 或通用工具协议里按工具名、插件名或 asset 表结构分支；产品 selection 和解析规则由 host 工具与窄 port 提供。
- 不要把 Host 的动态 Schema 输入包装成 Linnkit 的通用扩展袋，也不要把完整 invocation 直接暴露给 concrete/plugin tools；Host 只派生真实消费者需要的窄上下文。
- 不要给工具 definition 或 RuntimeEvent metadata 增加 UI 展示字段；runtime 只传业务事实，Renderer 自己拥有完整卡片 `presentation` 与紧凑步骤 `compactStep` projector。两者共用产品 Renderer registry，但都不属于 Linnkit 执行合同。
- 不要把进程内 in-flight/history 复用当成跨进程强幂等；后者需要 host 持久化锁或唯一索引。

## 5. 最小验证

- 单测：用 `createToolContextFixture()` 直接测 `tool.run(args, fixtureContext)`。
- 集成测：在 host-bound `ToolRuntimeHarness` 上覆盖"失败恢复 / 并行调用 / observation 预览"路径。

### 协议错误与结果收口

工具协议熔断按轮次计数：一轮是模型一次回复（一个 assistant batch）里的全部工具调用。
连续四轮、每轮的调用全是协议错误，才触发 `tool.protocol_fuse`，阻止当前 execution 再调用 LLM。
同一轮里一起发出的多个坏调用只算一轮：模型还没看到任何报错，按调用计数会在它有机会改正之前
就停掉。一轮里只要有一个调用成功或以非协议错误结束，连续计数清零；工具执行错误或图片能力
不匹配不算协议错误。同一轮仍须先为每个调用生成结果，熔断在整轮结算后才判断；被取消的一轮
不计入。熔断不放宽参数合同，也不暗中重试。

启用原子 checkpoint 时，错误结果和下一执行位置必须在抛出熔断前完成同一提交。
Host 接入测试应通过真实 publisher 与 persistence consumer 验证：执行收口后所有
tool call 仍有且只有一个 durable output；提交失败不会假报收口完成；显式继续不重跑
已结算调用。仅断言 ToolNode 抛出错误或实时收到 output，不能证明持久化完整。
继续与未知副作用的边界见 [Persistence](./persistence.md#6-最小验证)。

### 5.1 并行执行

模型一次回复里有多个工具调用时，ToolNode 按顺序把**相邻的、都声明了 `parallel: true`** 的调用分成一组同时执行。没有声明的调用是屏障：前面那组全部结算后它才开始，它结束后才开始下一个调用。例如 `[A*, B*, C, D*]`（`*` 表示可并行）分三段执行：A 和 B 同时跑，C 等两者都结束后跑，D 等 C 结束后跑。

```ts
class ResearchTool extends BaseTool<ResearchArgs> {
  readonly name = 'research';
  readonly parallel = true;
  // ...
}

// Host 的工具目录必须把声明交给 ToolNode：
getToolDefinition(name) {
  const tool = this.tools.get(name);
  return tool && { parameters: tool.parameters, idempotency: tool.idempotency, parallel: tool.parallel };
}

// 组内同时在跑的上限，默认 3；由 Host 决定，模型无法通过参数改变。
new ToolNode({ toolRuntime, observationPreview, maxParallelToolCalls: 3 });
```

合同：

- **上限**：一组里同时在跑的调用不超过 `maxParallelToolCalls`（默认 3，必须是正整数），超出的按原顺序排队，一个结束补一个。`ChildRunInvoker` 内部装配的 ToolNode 使用默认值。
- **失败互不影响**：组内一个调用返回失败，同伴照常执行并各自返回结果，和串行时单个工具失败一样，模型在下一轮看到全部结果。工具端口抛出异常（不是返回失败）时，不再启动新调用，等已在跑的同伴结束并提交后再上报该异常。
- **每个调用有自己的 ToolContext**：ToolNode 为每个调用派生一份 `ToolExecutionContext`，`parentToolCallId` 只写在这份上；会话历史视图仍读同一份运行历史。工具对 context 的写入不会被同批其他调用看到。Host 不能假设 `executeTool` 收到的对象就是装配时传入的 `toolContext`，也不能在调用之间通过它传值。
- **结果顺序**：每个结果在各自完成时发布、写入历史并提交，所以历史里的结果按完成先后排列；发给模型前 Linnkit 会把同一次回复的结果按调用顺序排回去。实时事件里多个 `tool_process(start)` 同时出现，协议不变。
- **控制字段**：可并行工具不能返回 `control.requireUser`、`control.terminateRun` 或 `control.finalAnswer`；返回时按 `TOOL_RESULT_CONTRACT_VIOLATION` 结算为错误（副作用已经发生，Host 要据此决定是否声明并行）。
- **取消与暂停**：组内调用共用同一个停止信号（`state.local.signal` 与 `toolContext.abortSignal`），取消时每个在跑的调用都会收到；在跑的结算为“执行中被取消”，未启动的和后面的调用结算为“执行前被取消”。暂停时已完成的结果照常提交，在跑的调用保留为在途意图，继续前逐个对账，见 [Persistence](./persistence.md#并行组的断点)。
- **协议熔断**：组内的协议错误在整组结束后按调用原顺序计数，不随完成先后变化。
- **只开给合适的工具**：并行适合互相独立、读多写少、耗时长（如子运行、深度搜索）的调用。会改同一份数据、需要审批、或依赖前一个调用结果的工具不要声明；Linnkit 不加锁，也不检测写冲突。

## 6. ObservationPreviewPort：配置超长 observation 存储路径

`contextPolicy.toolOutput.observationGovernance` 只控制**什么时候治理**：

```ts
contextPolicy: {
  profileId: 'agent',
  toolOutput: {
    observationGovernance: {
      enabled: true,
      maxChars: 20_000,
      maxLines: 1_200,
    },
  },
}
```

完整内容**存到哪里**由 host 的 `ObservationPreviewPort` 决定。最小形态：

```ts
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { createHash } from 'node:crypto';
import type { ObservationPreviewPort } from '@linnlabs/linnkit/runtime-kernel';

export function createFsObservationPreviewPort(params: {
  rootDir: string;
}): ObservationPreviewPort {
  return {
    async truncateObservation({ context, toolName, text, maxChars, maxLines }) {
      const raw = String(text ?? '');
      const lines = raw.split('\n');
      if (raw.length <= maxChars && lines.length <= maxLines) {
        return { truncated: false, preview: raw };
      }

      const blobId = createHash('sha256')
        .update(JSON.stringify({
          conversationId: context.conversationId,
          turnId: context.turnId,
          toolName,
          textHash: createHash('sha256').update(raw).digest('hex'),
        }))
        .digest('hex')
        .slice(0, 16);

      const filePath = path.join(params.rootDir, 'tool_output', 'blobs', `${blobId}.json`);
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      await fsp.writeFile(
        filePath,
        JSON.stringify({
          version: 1,
          kind: 'tool_output_text',
          conversation_id: context.conversationId,
          turn_id: context.turnId,
          tool_name: toolName,
          text: raw,
        }, null, 2),
        'utf-8',
      );

      return {
        truncated: true,
        blob_id: blobId,
        preview: [
          raw.slice(0, Math.floor(maxChars * 0.7)),
          '',
          `...（内容已截断，完整内容已写入 blob_id=${blobId}）...`,
        ].join('\n'),
      };
    },
  };
}
```

然后在 executor 装配处传入：

```ts
import { createDefaultGraphExecutor } from '@linnlabs/linnkit/runtime-kernel';

const observationPreview = createFsObservationPreviewPort({
  rootDir: process.env.MY_AGENT_TOOL_OUTPUT_DIR ?? '/var/lib/my-agent',
});

const executor = createDefaultGraphExecutor({
  llmNode,
  toolRuntime,
  observationPreview,
});
```

**重要边界**：

- `blob_id` 只是指针。host 如果提供续读工具，该工具必须和 `ObservationPreviewPort` 使用同一个 store / rootDir。linnkit 不规定工具名、URI 或产品领域协议。
- live 截断成功后，Linnkit 把这个引用发布为 `tool_output.metadata.observationTruncation.blobId`；它属于通用运行时元数据，不能注入具体工具 owner 的 `data`。
- AgentSpec 不应该包含本地路径、S3 bucket、数据库 DSN 这类基础设施字段；这些属于 host 部署配置。
- 示例 host 可以使用 workspace root 下的 conversation artifact 路径：
  `<workspaceRoot>/Artifacts/v1/conversations/<conversationId>/instances/<instanceId>/tool_output/blobs/<blobId>.json`。
  其中 `workspaceRoot` 应来自 host 自己的部署配置、环境变量或工作区配置。host 的续读工具也必须使用同一个 store，否则模型拿到 `blob_id` 后无法续读。

## 7. 工具最小示例

> 完整规范见 [`tool-development-guide.md`](./tool-development-guide.md)。本节只给最小可运行示例。

```ts
import {
  BaseTool,
  type ToolArgs,
  type ToolExecutionContext,
  type ToolParameterSchema,
} from '@linnlabs/linnkit/runtime-kernel';

interface EchoArgs extends ToolArgs {
  text: string;
}

export class EchoTool extends BaseTool<EchoArgs> {
  readonly name = 'echo';
  readonly description = '回声测试，用于验证工具调用链路';

  readonly parameters: ToolParameterSchema = {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要回声的文本' },
    },
    required: ['text'],
  };

  async run(args: EchoArgs, _context: ToolExecutionContext): Promise<string> {
    const result = {
      data: { echoed: args.text },
      observation: `Echoed: ${args.text}`,
    };
    return JSON.stringify(result);
  }
}
```

**协议层强制约束**（违反会被运行时拒绝或导致下游解析失败）：

| 约束 | 协议层守门 |
|------|-----------|
| `name` / `description` / `parameters` 必填 | `BaseTool` 抽象类强制 |
| `run` 返回 `Promise<string>`（不是对象，是字符串）| `BaseTool.run` 签名 |
| 成功 `run` 返回 `JSON.stringify({ data, observation })` 格式 | ToolNode 运行时合同与上下游消费者依赖 |
| 顶层必填参数走 `parameters.required[]`，**不要**在 `run` 里手写 if-check | `BaseTool.validateArguments` 默认浅校验 |
| 类型、格式、判别联合与跨字段规则在 start 前拒绝 | concrete tool 的 `validateArguments` + ToolNode admission |
| 失败必须 `throw`，**不能**返回伪装成功的 JSON | tool 配对不变量 C10 + AuditEnvelope |

详细的设计思想、错误处理规范、超长 observation 治理、交互工具协议等见 [`tool-development-guide.md`](./tool-development-guide.md)。

### SDK 边界

Linnkit 负责 `parameters` / `validateArguments` 的通用接口和“owner admission 先于 start”的执行顺序，
不负责具体产品的字段身份、互斥分支、parser 或错误码。只有在多个独立 host 已形成稳定、parser-neutral
合同后，参数 admission 适配器才适合成为公开 SDK；不要把单一产品的 schema builder 下沉到 framework。

默认 `BaseTool` 浅校验拒绝未知顶层字段时，会列出 schema 的合法字段，并仅对很小且唯一的拼写偏差
提示候选名；不会重命名、删除参数或执行工具，也不回显参数值。工具若覆盖 `validateArguments`，
其深层/业务报错仍由 owner parser 负责；通用拼写提示不能推断不同业务字段之间的替代关系。

最小测试分三层：直接调用 `run()` 验证工具业务；真实 `ToolNode + ToolRuntimeDefinition.validateArguments`
验证错误参数不会产生 start 或进入 execute；host runtime harness 验证能力注入与产品装配。三者不能互相替代。
