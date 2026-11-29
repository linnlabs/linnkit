import type {
  AgentSpecToolImageRetentionPolicy,
  AiMessage,
  ResolvedToolImageRetention,
  RuntimeResourceRef,
  ToolMessage,
} from '../../../../contracts';
import {
  countOmittedToolImages,
  resolveToolImageRetention,
} from '../../../features/tool-image-retention';
import { PREPROCESSOR_PRIORITY } from '../../../shared/preprocessors/priority';
import {
  BasePreprocessor,
  type PreprocessorContext,
  type PreprocessorResult,
} from './base';

type ToolImageMessage = ToolMessage & { readonly attachments: readonly RuntimeResourceRef[] };

function isToolImageMessage(message: AiMessage): message is ToolImageMessage {
  return message.role === 'tool'
    && message.type === 'tool_output'
    && (message.attachments?.length ?? 0) > 0;
}

function countToolImages(messages: readonly AiMessage[]): number {
  return messages.reduce(
    (total, message) => total + (isToolImageMessage(message) ? message.attachments.length : 0),
    0,
  );
}

/** 最后一条 assistant 之后的工具结果是模型还没看过的新结果，不能移出。 */
function findProtectedStartIndex(messages: readonly AiMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'assistant') return index + 1;
  }
  return 0;
}

function describeOmittedImages(omitted: readonly RuntimeResourceRef[]): string {
  const names = omitted
    .map(ref => ref.fileName ?? ref.label)
    .filter((name): name is string => name !== undefined);
  const subject = omitted.length === 1
    ? 'An earlier image from this tool result is'
    : `${omitted.length} earlier images from this tool result are`;
  const listed = names.length > 0 ? `: ${names.join(', ')}` : '';
  return `[${subject} no longer attached, to keep the request within model limits${listed}. `
    + 'Request it again if you need to look at it.]';
}

function withOmittedImages(message: ToolImageMessage, omitCount: number): ToolMessage {
  const omitted = message.attachments.slice(0, omitCount);
  const kept = message.attachments.slice(omitCount);
  const next: ToolMessage = {
    ...message,
    content: `${message.content}\n\n${describeOmittedImages(omitted)}`,
    attachments: [...kept],
  };
  // attachments 合同要求非空；全部移出时去掉字段，消息变回纯文字工具结果。
  if (kept.length === 0) delete next.attachments;
  return next;
}

/**
 * 工具图片保留窗口预处理器。
 *
 * 只改发给模型的这份消息副本：从最早的工具结果开始移出图片，换成一句说明和文件名；
 * user_input 图片与最后一条 assistant 之后的新工具结果不动，持久化历史不受影响。
 * 移出张数由 `countOmittedToolImages` 决定，Host 的读图去重用同一组函数判断哪些图一定还在请求里。
 */
export class ToolImageRetentionPreprocessor extends BasePreprocessor {
  readonly name = 'ToolImageRetentionPreprocessor';
  readonly description = '工具图片保留窗口 - 请求里只附带最近的工具结果图片，更早的换成文字说明';
  readonly priority = PREPROCESSOR_PRIORITY.toolImageRetention;

  private readonly retention: ResolvedToolImageRetention;

  constructor(policy?: AgentSpecToolImageRetentionPolicy) {
    super();
    this.retention = resolveToolImageRetention(policy);
  }

  shouldSkip(messages: AiMessage[]): boolean {
    return countToolImages(messages) <= this.retention.keepLatest;
  }

  async process(messages: AiMessage[], context: PreprocessorContext): Promise<PreprocessorResult> {
    const total = countToolImages(messages);
    let remaining = countOmittedToolImages(total, this.retention);
    if (remaining === 0) return this.createResult(messages, messages, [], 0);

    const protectedStart = findProtectedStartIndex(messages);
    let modifiedCount = 0;
    const processed = messages.map((message, index) => {
      if (remaining === 0 || index >= protectedStart || !isToolImageMessage(message)) return message;
      const omitCount = Math.min(remaining, message.attachments.length);
      remaining -= omitCount;
      modifiedCount += 1;
      return withOmittedImages(message, omitCount);
    });

    this.debug('移出较早的工具结果图片', {
      total,
      keepLatest: this.retention.keepLatest,
      removalStep: this.retention.removalStep,
      modifiedMessages: modifiedCount,
      // 剩余未移出的配额只会出现在新结果本身就超过窗口时；新结果整批保留，交给 route preflight 判断。
      unmetOmissions: remaining,
    }, context);

    return this.createResult(messages, processed, ['tool_image_retention'], modifiedCount);
  }
}
