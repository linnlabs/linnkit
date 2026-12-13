import { runtimeKernel } from '@linnlabs/linnkit';
import { graph, childRuns, type telemetry, type tools } from '@linnlabs/linnkit/runtime-kernel';
import type { RuntimeEvent } from '@linnlabs/linnkit/contracts';
import type { CanonicalInferencePort } from '@linnlabs/linnkit/ports';
import type {} from '@linnlabs/linnkit/runtime-kernel/events';
import type { FenceInjection, FenceRegistry } from '@linnlabs/linnkit/context-manager';
import { createPendingNotificationQueue } from '@linnlabs/linnkit/testkit';
import type {} from '@linnlabs/linnkit/quickstart';

// 模拟装包后的 Host：namespace 内的 class 必须同时保留值与实例类型。
const eventStore: graph.MemoryEventStore = new graph.MemoryEventStore();
const rootEventStore: runtimeKernel.graph.MemoryEventStore = eventStore;
const events: graph.PersistedEvent[] = await rootEventStore.range('conversation-1');
const replay: RuntimeEvent[] = events.map(entry => entry.event);
void replay;
const storedCheckpoint: graph.EngineState = graph.parseEngineCheckpoint({
  nodeId: 'llm', schemaVersion: 1, revision: 3, executionStatus: 'ready',
  local: { executorLocal: { stepCount: 2, maxSteps: 20 } },
});
void storedCheckpoint;

// 同一个注册表能跨入口交给 Graph，队列重投沿用起点的事实身份。
declare const registry: FenceRegistry;
const queue = createPendingNotificationQueue();
const notice = { kind: 'availability', content: 'offline' };
const fence: FenceInjection = { ...notice, notificationId: queue.submit(notice) };
const capabilities: graph.GraphContinuationInput['capabilities'] = {
  notificationFenceRegistry: registry, pendingNotificationPort: queue.port,
};
void fence;
void capabilities;
// @ts-expect-error 通知种类由 Host 提供，不能只传用户原文。
queue.submit({ content: 'missing kind' });

// 泛型 parent context 必须贯穿 child-run 调用，不能退化为未检查的值。
interface ParentContext extends tools.ToolExecutionContext {
  workspaceId: string;
}
type Request = childRuns.ChildRunRequest<ParentContext>;
declare const invoker: childRuns.ChildRunInvokerPort<Request>;
declare const request: Request;
const result: childRuns.ChildRunResult = await invoker.invoke(request);
const workspaceId: string = request.parentToolContext.workspaceId;
void result;
void workspaceId;

// 负向合同证明声明没有静默丢失类型约束。
// @ts-expect-error child 请求正文必须是字符串。
request.userMessage = 42;
// @ts-expect-error EventStore 接收正式事实，不接收裸字符串。
await eventStore.append('not-an-event');

export interface HostPorts {
  inference: CanonicalInferencePort;
  tools: tools.ToolRuntimePort;
  telemetry: telemetry.TelemetryPort;
  events: graph.RuntimeEventSink;
}
