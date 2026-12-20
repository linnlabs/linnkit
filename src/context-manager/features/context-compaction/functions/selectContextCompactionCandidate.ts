import type {
  AiMessage,
  ContextCompactionCandidate,
  ContextCompactionPlan,
} from '../../../../contracts';
import { buildToolInteractionGroupsFromMessages, type ToolInteractionGroup } from '../../../shared/toolInteractionGroup';
import { isCurrentRunSupplement } from '../../../shared/fences/hostNotification';
import type { SelectContextCompactionCandidateInput } from '../definitions/contextCompactionSelection';
import { CONTEXT_COMPACTION_REMINDER } from '../definitions/contextCheckpointFormat';

interface CandidateSegment {
  readonly indexes: number[];
  endIndex: number;
  tokenEstimate: number;
  toolGroupCount: number;
  exhausted: boolean;
}

/**
 * 选择最老的一段可替换上下文，并把工具调用保持为不可拆分的原子组。
 *
 * 中文备注：这里不判断是否达到触发阈值。最终 Prompt 的真实触发只归 Graph 的
 * measure_prompt_usage；Context Manager 只提前准备一个足以从 trigger 水位降到 target
 * 水位的纯候选，避免 Graph 读取 Provider action 或 AiMessage 内部状态。
 */
export function selectContextCompactionCandidate(
  input: SelectContextCompactionCandidateInput,
): ContextCompactionCandidate | undefined {
  if (!input.policy.enabled || input.messages.length === 0) return undefined;

  const messages = input.messages;
  const groups = buildToolInteractionGroupsFromMessages(messages);
  const completeGroups = groups.filter(group => group.isComplete);
  const retainedCompleteGroups = input.policy.keepLatestToolGroups === 0
    ? []
    : completeGroups.slice(-input.policy.keepLatestToolGroups);
  const retainedToolMessageIds = new Set(
    retainedCompleteGroups.flatMap(group => group.sourceMessageIds),
  );
  for (const group of groups) {
    if (!group.isComplete || group.messages.some(hasAttachments)) {
      for (const id of group.sourceMessageIds) retainedToolMessageIds.add(id);
    }
  }

  const earliestRetainedToolIndex = retainedCompleteGroups.length > 0
    ? Math.min(...retainedCompleteGroups.map(group => group.startIndex))
    : messages.length;
  const earliestIncompleteToolIndex = groups
    .filter(group => !group.isComplete)
    .reduce((earliest, group) => Math.min(earliest, group.startIndex), messages.length);
  const replaceableEndIndex = Math.min(earliestRetainedToolIndex, earliestIncompleteToolIndex);
  const latestUserIndex = findLatestUserInputIndex(messages);
  const summaryIndex = findLatestSummaryIndex(messages);
  const protectedMessageIds = collectProtectedMessageIds({
    messages,
    latestUserIndex,
    mustKeepPolicy: input.mustKeepPolicy,
    retainedToolMessageIds,
  });

  const toolMessageIds = new Set(groups.flatMap(group => group.sourceMessageIds));
  const eligibleGroups = new Map<number, ToolInteractionGroup<AiMessage>>();
  for (const group of completeGroups) {
    if (group.startIndex >= replaceableEndIndex) continue;
    if (group.sourceMessageIds.some(id => retainedToolMessageIds.has(id))) continue;
    // 审批、HITL 等 must-keep fence 可能位于 tool call 与迟到 output 之间。
    // 这类完整组仍跨越了不可替换边界，不能把两端拼成一个连续压缩区段。
    if (
      messages
        .slice(group.startIndex, group.endIndex + 1)
        .some(message => protectedMessageIds.has(message.id))
    ) {
      continue;
    }
    eligibleGroups.set(group.startIndex, group);
  }

  const currentTokenEstimate = messages.reduce(
    (total, message, index) => total + input.estimateTokens(message, index),
    0,
  );
  const fixedPromptTokenEstimate = Math.max(0, input.inputBudgetTokens - input.totalBudget);
  const currentPromptTokenEstimate = currentTokenEstimate + fixedPromptTokenEstimate;
  const summaryReserve = Math.min(
    input.policy.maxOutputTokens,
    input.inputBudgetTokens,
  );
  const requiredReleaseTokens = Math.max(
    1,
    Math.ceil(
      Math.max(
        input.inputBudgetTokens * (input.policy.triggerRatio - input.policy.targetRatio),
        currentPromptTokenEstimate - input.inputBudgetTokens * input.policy.targetRatio,
      ) + summaryReserve,
    ),
  );
  const selected = selectContinuousSegment({
    messages, eligibleGroups, replaceableEndIndex, toolMessageIds, protectedMessageIds,
    latestSummary: messages[summaryIndex], requiredReleaseTokens, estimateTokens: input.estimateTokens,
  });
  if (!selected) return undefined;

  // HistoryPurification 只认最新 summary。每一代新摘要都必须显式吞掉上一代及其来源，
  // 否则提交新摘要后，旧摘要覆盖的原始历史会重新出现。
  const replacementMessages: AiMessage[] = [];
  const seen = new Set<string>();
  let replacedTokenEstimate = 0;
  function include(index: number): void {
    const message = messages[index];
    if (seen.has(message.id)) return;
    seen.add(message.id);
    replacementMessages.push(message);
    replacedTokenEstimate += input.estimateTokens(message, index);
  }
  if (summaryIndex >= 0) include(summaryIndex);
  for (let i = 0; i < selected.indexes.length; i++) include(selected.indexes[i]);
  // 普通问答没有需要递归展开的来源，不必为所有保留消息建立第二份 ID 索引。
  const sources = indexReplacementSources(input.replacementSourceMessages ?? [], messages);
  const replacedMessageIds = sources
    ? collectReplacementClosure(sources, replacementMessages)
    : replacementMessages.map(message => message.id);
  // 压缩模型会看到本 tick 的完整最终 Prompt；plan 只负责 durable 替换范围，
  // 不再维护一份可能与真实模型输入漂移的“摘要锚点”消息子集。
  const sourceMessageIds = messages.map(message => message.id);
  const plan: ContextCompactionPlan = {
    fingerprint: fingerprintReplacementPlan(replacedMessageIds),
    sourceMessageIds,
    replacedMessageIds,
    originalMessageCount: replacementMessages.length,
    includedOldSummary: summaryIndex >= 0,
    nextSummarySeq: sources ? nextSummarySeq(sources.values()) : 1,
    sourceTokenEstimate: currentTokenEstimate,
    replacedTokenEstimate,
    replacedToolGroupCount: selected.toolGroupCount,
    keptToolGroupCount: retainedCompleteGroups.length,
    replaceableRangeExhausted: selected.exhausted,
  };
  return {
    plan,
    policy: input.policy,
    reminder: CONTEXT_COMPACTION_REMINDER,
  };
}

/**
 * 直接按最终序号扫描，工具组只在起点整体接纳。普通消息不再各自包装成单元素数组再排序。
 * 第一个达标段优先，否则选释放量最大的最老一段。达标后只需看下个可接纳单元是否仍连续。
 */
function selectContinuousSegment(input: {
  messages: readonly AiMessage[];
  eligibleGroups: ReadonlyMap<number, ToolInteractionGroup<AiMessage>>;
  replaceableEndIndex: number;
  toolMessageIds: ReadonlySet<string>;
  protectedMessageIds: ReadonlySet<string>;
  latestSummary?: AiMessage;
  requiredReleaseTokens: number;
  estimateTokens: SelectContextCompactionCandidateInput['estimateTokens'];
}): CandidateSegment | undefined {
  let largest: CandidateSegment | undefined;
  let current: CandidateSegment | undefined;
  for (let index = 0; index < input.replaceableEndIndex; index++) {
    const message = input.messages[index];
    const group = input.eligibleGroups.get(index);
    if (!group && (
      input.toolMessageIds.has(message.id) || input.protectedMessageIds.has(message.id)
      || (message.type === 'history_summary' && message.id !== input.latestSummary?.id)
    )) continue;

    if (current && current.tokenEstimate >= input.requiredReleaseTokens) {
      current.exhausted = index > current.endIndex + 1;
      return current;
    }
    if (!current || index > current.endIndex + 1) {
      if (current && (!largest || current.tokenEstimate > largest.tokenEstimate)) largest = current;
      current = { indexes: [], endIndex: index, tokenEstimate: 0, toolGroupCount: 0, exhausted: true };
    }
    // 迟到的工具输出与调用之间可能仍有普通消息。保留原有组内顺序，不跳过中间项。
    current.endIndex = Math.max(current.endIndex, group?.endIndex ?? index);
    if (group) {
      current.toolGroupCount++;
      for (const position of group.messageIndexes) {
        current.indexes.push(position);
        current.tokenEstimate += input.estimateTokens(input.messages[position], position);
      }
    } else {
      current.indexes.push(index);
      current.tokenEstimate += input.estimateTokens(message, index);
    }
  }
  return largest && current && largest.tokenEstimate >= current.tokenEstimate ? largest : current;
}

function collectProtectedMessageIds(input: {
  messages: readonly AiMessage[];
  latestUserIndex: number;
  mustKeepPolicy: SelectContextCompactionCandidateInput['mustKeepPolicy'];
  retainedToolMessageIds: ReadonlySet<string>;
}): Set<string> {
  const protectedIds = new Set(input.retainedToolMessageIds);
  input.messages.forEach((message, index) => {
    const alwaysKeepType = (input.mustKeepPolicy.alwaysKeepTypes.includes(message.type)
      && (message.type !== 'user_input' || index === input.latestUserIndex))
      || isCurrentRunSupplement(message, index, input.latestUserIndex);
    const alwaysKeepFence = typeof message.metadata?.fenceKind === 'string'
      && input.mustKeepPolicy.alwaysKeepFenceKinds.includes(message.metadata.fenceKind);
    if (alwaysKeepType || alwaysKeepFence || hasAttachments(message)) {
      protectedIds.add(message.id);
    }
  });
  return protectedIds;
}

function indexReplacementSources(
  originals: readonly AiMessage[],
  finalMessages: readonly AiMessage[],
): Map<string, AiMessage> | undefined {
  const hasSources = (message: AiMessage) => message.type === 'history_summary'
    || (message.metadata && 'replacementSourceIds' in message.metadata);
  if (!originals.some(hasSources) && !finalMessages.some(hasSources)) return undefined;

  // 同 ID 优先保留预处理视图中的来源关系，不能让最终视图覆盖它。
  const sources = new Map<string, AiMessage>();
  for (const list of [originals, finalMessages]) {
    for (const message of list) {
      if (!sources.has(message.id)) sources.set(message.id, message);
    }
  }
  return sources;
}

function collectReplacementClosure(
  messageById: ReadonlyMap<string, AiMessage>,
  selectedMessages: readonly AiMessage[],
): string[] {
  const ids = new Set<string>();
  const visit = (id: string): void => {
    if (ids.has(id)) return;
    ids.add(id);
    const message = messageById.get(id);
    if (!message) return;
    for (const sourceId of readStringArray(message.metadata, 'replacementSourceIds')) {
      visit(sourceId);
    }
    if (message.type === 'history_summary') {
      for (const sourceId of message.metadata?.replacedMessageIds ?? []) visit(sourceId);
    }
  };
  for (const message of selectedMessages) visit(message.id);
  return [...ids];
}

function findLatestUserInputIndex(messages: readonly AiMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.type === 'user_input') return index;
  }
  return -1;
}

function findLatestSummaryIndex(messages: readonly AiMessage[]): number {
  let latest = -1;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.type !== 'history_summary') continue;
    if (latest < 0 || (message.metadata?.summarySeq ?? -1) > (messages[latest].metadata?.summarySeq ?? -1)) latest = i;
  }
  return latest;
}

function nextSummarySeq(messages: Iterable<AiMessage>): number {
  let latest = 0;
  for (const message of messages) {
    if (message.type === 'history_summary') latest = Math.max(latest, message.metadata?.summarySeq ?? 0);
  }
  return latest + 1;
}

function hasAttachments(message: AiMessage): boolean {
  if (message.role === 'user' && message.type === 'user_input') {
    return (message.attachments?.length ?? 0) > 0;
  }
  if (message.role === 'tool') {
    return (message.attachments?.length ?? 0) > 0;
  }
  return false;
}

function readStringArray(value: unknown, key: string): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const candidate = Reflect.get(value, key);
  return Array.isArray(candidate)
    ? candidate.filter((item): item is string => typeof item === 'string')
    : [];
}

function fingerprintReplacementPlan(ids: readonly string[]): string {
  let hash = 0x811c9dc5;
  // 历史指纹按码点取首个 UTF-16 单元。逐段处理，保留 ID 之间的 NUL，避免拼出整份长字符串。
  for (let i = 0; i < ids.length; i++) {
    if (i > 0) hash = Math.imul(hash, 0x01000193);
    const id = ids[i];
    for (let j = 0; j < id.length; j++) {
      const unit = id.charCodeAt(j);
      hash = Math.imul(hash ^ unit, 0x01000193);
      // 旧版按码点迭代，遇到合法代理对只计高位。单独的代理单元仍按原值处理。
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const next = id.charCodeAt(j + 1);
        if (next >= 0xdc00 && next <= 0xdfff) j++;
      }
    }
  }
  return `context_compaction_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}
