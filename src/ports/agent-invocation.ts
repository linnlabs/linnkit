import type { AiMessage, ReasoningEffort, RuntimeResourceRef } from '../contracts';

/**
 * Host 注入的一段结构化 Agent 上下文。
 *
 * 中文备注：
 * - runtime 将有通知身份的条目写成事实，其余透传给 context pipeline，不解释 kind 的产品语义；
 * - formatter、placement 与 lifetime 仍由 Host 注册的 FenceDescriptor 决定。
 */
export interface AgentContextInjection {
  kind: string;
  content: string;
  /** 显式指定时由 Graph 在运行起点写为持久通知，普通围栏仍只在构建上下文时展开。 */
  notificationId?: string;
  attrs?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/**
 * Agent runtime 最小调用协议。
 *
 * 中文备注：
 * - 这里只声明 runtime-kernel / context-core 真正读取的字段；
 * - 产品层的 AgentInvokeRequest 可以通过结构类型自然满足该接口；
 * - agent package 不再从 app core 反向导入调用协议；
 * - 公共合同面不依赖产品 enum：promptKey 在 ports 层是 opaque string。
 */
export interface AgentInvocationRequest {
  query: string;
  currentUserEventId?: string;
  currentUserAttachments?: RuntimeResourceRef[];
  promptKey: string;
  model_id?: string;
  maxSteps?: number;
  enableTools?: boolean;
  availableTools?: string[];
  conversationHistory?: AiMessage[];
  fences?: AgentContextInjection[];
  /** 用户选择的思考努力程度（统一语义）；null/undefined 表示走模型默认 */
  reasoning_effort?: ReasoningEffort | null;
}
