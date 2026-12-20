import type { AiMessage } from '../../../contracts';
import type { FenceDescriptor, FenceRegistry } from '../fences';
import { isHostNotification } from '../fences/hostNotification';
import { BasePreprocessor, type PreprocessorContext, type PreprocessorResult } from './base';
import { PREPROCESSOR_PRIORITY } from './priority';

export interface CurrentTurnMessageAssemblerOptions {
  fenceRegistry: FenceRegistry;
}

type UserFencePlacement = 'before-current-user' | 'after-current-user';

interface CollectedFence {
  message: AiMessage;
  descriptor: FenceDescriptor;
}

/**
 * 组装当前轮 prompt block。
 *
 * 中文说明：
 * - formatter 只负责把单条消息转成 wire 形态，不负责猜测相邻消息是否应该合并；
 * - 当前轮 system-side fence 在这里合入 system_prompt；
 * - 当前轮 user-side fence 在这里合入同一条 user_input，未注入的 fence 不产生空标签。
 */
export class CurrentTurnMessageAssembler extends BasePreprocessor {
  readonly name = 'CurrentTurnMessageAssembler';
  readonly description = 'Assembles current-turn fences into system_prompt and user_input messages';
  readonly priority = PREPROCESSOR_PRIORITY.currentTurnAssembly;

  private readonly fenceRegistry: FenceRegistry;

  constructor(options: CurrentTurnMessageAssemblerOptions) {
    super();
    this.fenceRegistry = options.fenceRegistry;
  }

  async process(messages: AiMessage[], _context: PreprocessorContext): Promise<PreprocessorResult> {
    // 两类围栏只会折叠相邻的连续区间。共用一次浅拷贝，避免每次组装都映射、过滤整段历史。
    const assembled = messages.slice();
    const systemCount = assembleSystemPrompt(assembled, this.fenceRegistry);
    const modifiedCount = systemCount + assembleCurrentUserInput(assembled, this.fenceRegistry);

    return this.createResult(
      messages,
      assembled,
      modifiedCount > 0 ? ['current_turn_message_assembly'] : [],
      modifiedCount,
    );
  }
}

function assembleSystemPrompt(messages: AiMessage[], fenceRegistry: FenceRegistry): number {
  const systemIndex = messages.findIndex(message =>
    message.role === 'system' && message.type === 'system_prompt'
  );
  if (systemIndex === -1) {
    return 0;
  }

  const fences = collectAdjacentFences({
    messages,
    startIndex: systemIndex + 1,
    direction: 1,
    fenceRegistry,
    matches: descriptor => descriptor.llmRole === 'system' && descriptor.placement === 'after-system',
  });
  if (fences.length === 0) {
    return 0;
  }

  const systemPrompt = messages[systemIndex];
  const assembledSystemPrompt: AiMessage = {
    ...systemPrompt,
    content: [
      systemPrompt.content,
      ...fences.map(formatFence),
    ].join('\n\n'),
    metadata: {
      ...systemPrompt.metadata,
      assembledFenceKinds: fences
        .map(fence => fence.message.metadata?.fenceKind)
        .filter((kind): kind is string => typeof kind === 'string'),
    },
  };

  messages.splice(systemIndex, fences.length + 1, assembledSystemPrompt);
  return fences.length + 1;
}

function assembleCurrentUserInput(messages: AiMessage[], fenceRegistry: FenceRegistry): number {
  const currentUserIndex = findLastUserInputIndex(messages);
  if (currentUserIndex === -1) {
    return 0;
  }

  const beforeFences = collectAdjacentFences({
    messages,
    startIndex: currentUserIndex - 1,
    direction: -1,
    fenceRegistry,
    matches: descriptor => isUserCurrentTurnPlacement(descriptor, 'before-current-user'),
  }).reverse();
  const afterFences = collectAdjacentFences({
    messages,
    startIndex: currentUserIndex + 1,
    direction: 1,
    fenceRegistry,
    matches: descriptor => isUserCurrentTurnPlacement(descriptor, 'after-current-user'),
  });

  if (beforeFences.length === 0 && afterFences.length === 0) {
    return 0;
  }

  const currentUser = messages[currentUserIndex];
  const assembledUser: AiMessage = {
    ...currentUser,
    content: [
      ...beforeFences.map(formatFence),
      wrapUserRequest(currentUser.content),
      ...afterFences.map(formatFence),
    ].join('\n\n'),
    metadata: {
      ...currentUser.metadata,
      assembledFenceKinds: [
        ...beforeFences.map(fence => fence.message.metadata?.fenceKind),
        ...afterFences.map(fence => fence.message.metadata?.fenceKind),
      ].filter((kind): kind is string => typeof kind === 'string'),
    },
  };

  const count = beforeFences.length + 1 + afterFences.length;
  messages.splice(currentUserIndex - beforeFences.length, count, assembledUser);
  return count;
}

function findLastUserInputIndex(messages: readonly AiMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && message.type === 'user_input') {
      return index;
    }
  }
  return -1;
}

function collectAdjacentFences(params: {
  messages: readonly AiMessage[];
  startIndex: number;
  direction: -1 | 1;
  fenceRegistry: FenceRegistry;
  matches: (descriptor: FenceDescriptor) => boolean;
}): CollectedFence[] {
  const result: CollectedFence[] = [];

  for (
    let index = params.startIndex;
    index >= 0 && index < params.messages.length;
    index += params.direction
  ) {
    const message = params.messages[index];
    // 起点通知即使紧邻用户请求也有独立的持久身份，不能拼进用户原文。
    if (message.type !== 'context_injection' || isHostNotification(message)) {
      break;
    }

    const fenceKind = message.metadata?.fenceKind;
    if (!fenceKind) {
      break;
    }

    const descriptor = params.fenceRegistry.get(fenceKind);
    if (!descriptor || !params.matches(descriptor)) {
      break;
    }

    result.push({ message, descriptor });
  }

  return result;
}

function isUserCurrentTurnPlacement(
  descriptor: FenceDescriptor,
  placement: UserFencePlacement,
): boolean {
  return descriptor.llmRole === 'user' && descriptor.placement === placement;
}

function formatFence(fence: CollectedFence): string {
  return fence.descriptor.formatter(fence.message.content, fence.message.metadata?.fenceAttrs ?? {});
}

function wrapUserRequest(content: string): string {
  const trimmed = content.trim();
  if (/<user_request(?:\s[^>]*)?>[\s\S]*<\/user_request>/.test(trimmed)) {
    return trimmed;
  }
  return `<user_request>\n${trimmed}\n</user_request>`;
}
