import type {
  AiMessage,
  ContextTokenComponent,
  ContextTokenComponentKind,
  PersistentMetadata,
} from '../../contracts';
import type { MessageProcessingState } from './providers/base';
import { hasImageInputs, type MessageImageInputEstimate } from './image-input-estimation';

function isKept(action: MessageProcessingState['action']): boolean {
  return action.startsWith('keep_');
}

function classifyMessage(message: AiMessage): ContextTokenComponentKind {
  const metadata = message.metadata;
  if (metadata?.fenceKind) {
    return 'fence';
  }
  if (message.type === 'history_summary' || metadata?.messageType === 'summary') {
    return 'history-summary';
  }
  if (message.role === 'tool') {
    return 'tool';
  }
  if (message.role === 'assistant' && (message.type === 'tool_calls' || message.type === 'tool_code')) {
    return 'tool';
  }
  if (message.type === 'context_injection') {
    return 'context-injection';
  }
  if (message.role === 'system') {
    return 'system';
  }
  if (message.role === 'user') {
    return 'user';
  }
  if (message.role === 'assistant') {
    return 'assistant';
  }
  return 'other';
}

function buildLabel(message: AiMessage, metadata: PersistentMetadata | undefined): string {
  return metadata?.fenceKind
    ?? metadata?.tool_name
    ?? metadata?.messageType
    ?? message.type;
}

function buildTruncationFields(state: MessageProcessingState, messageTokens: number): Pick<
  ContextTokenComponent,
  'truncatedAtExecution' | 'originalTokensEstimate' | 'droppedTokensEstimate'
> {
  const truncation = state.message.metadata?.observationTruncation;
  if (!truncation || truncation.originalChars <= truncation.previewChars || truncation.previewChars === 0) {
    return {};
  }

  // 执行期只保存字符计量；这里用 build 期已校准的 preview token 按字符比例反推原始 token。
  const originalTokensEstimate = Math.max(
    messageTokens,
    Math.ceil((messageTokens * truncation.originalChars) / truncation.previewChars),
  );
  const droppedTokensEstimate = Math.max(0, originalTokensEstimate - messageTokens);

  return {
    truncatedAtExecution: true,
    originalTokensEstimate,
    droppedTokensEstimate,
  };
}

export function buildContextTokenComponents(
  states: ReadonlyArray<MessageProcessingState>,
  estimateImageInputs: (message: AiMessage) => readonly MessageImageInputEstimate[] = () => [],
): ContextTokenComponent[] {
  // 每条状态必有一个正文分项，只有带图消息会在此基础上追加分项。
  const components = new Array<ContextTokenComponent>(states.length);
  let next = 0;
  for (let i = 0; i < states.length; i++) {
    const state = states[i];
    const imageInputs = hasImageInputs(state.message) ? estimateImageInputs(state.message) : undefined;
    const imageTokens = imageInputs?.reduce(
      (total, attachment) => total + attachment.estimatedTokens,
      0,
    ) ?? 0;
    const messageTokens = Math.max(0, state.tokens - imageTokens);
    const componentId = `${state.originalIndex}:${state.message.id}`;
    const kept = isKept(state.action);
    const component: ContextTokenComponent = {
      componentId,
      kind: classifyMessage(state.message),
      tokens: messageTokens,
      source: 'local-estimate',
      confidence: 'estimate',
      label: buildLabel(state.message, state.message.metadata),
      messageId: state.message.id,
      role: state.message.role,
      action: state.action,
      kept,
    };
    if (state.message.metadata?.observationTruncation) {
      Object.assign(component, buildTruncationFields(state, messageTokens));
    }
    components[next++] = component;
    if (!imageInputs) continue;
    for (const attachment of imageInputs) {
      components[next++] = {
        componentId: `${componentId}:image:${attachment.attachmentIndex}`,
        kind: 'image-attachment',
        tokens: attachment.estimatedTokens,
        source: 'local-estimate',
        confidence: 'estimate',
        label: 'image-attachment',
        messageId: state.message.id,
        role: state.message.role,
        action: state.action,
        kept,
        attachmentId: attachment.attachmentId,
        resourceId: attachment.resourceId,
        placement: attachment.placement,
        attachmentIndex: attachment.attachmentIndex,
        width: attachment.width,
        height: attachment.height,
        profileId: attachment.profileId,
        estimatorVersion: attachment.estimatorVersion,
      };
    }
  }
  return components;
}
