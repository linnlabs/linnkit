import type {
  CanonicalLlmUsage,
  ContextUsageSnapshot,
  RuntimeEvent,
} from '../../../contracts';
import { normalizePromptUsageComponents } from './promptUsageComponents';

/**
 * 不同模型的分词差异在一倍以内。超出这个范围说明 Provider 上报的输入量不完整
 * （例如漏掉缓存命中的部分），拿来换算会把后续 Prompt 严重算少，不能当作真实用量。
 */
const MIN_COEFFICIENT = 0.5;
const MAX_COEFFICIENT = 2;

/** Provider 成功返回后，用它上报的真实输入量替换发送前的估算；没有可信的真实用量时保持估算。 */
export function settlePromptUsage(
  candidate: ContextUsageSnapshot,
  usage: CanonicalLlmUsage | undefined,
): ContextUsageSnapshot {
  const local = candidate.local_estimate_tokens;
  if (!usage || usage.confidence !== 'actual' || !local) return candidate;
  const actual = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  if (actual < local * MIN_COEFFICIENT || actual > local * MAX_COEFFICIENT) return candidate;
  return {
    ...candidate,
    used_tokens: actual,
    components: normalizePromptUsageComponents(actual, {
      systemPromptTokens: candidate.components.system_prompt_tokens,
      conversationTokens: candidate.components.conversation_tokens,
      toolDefinitionTokens: candidate.components.tool_definition_tokens,
    }),
    remaining_tokens: candidate.input_budget_tokens - actual,
    source: usage.source,
    confidence: usage.confidence,
  };
}

/**
 * 读取同一模型最近一次真实用量与本地估算的比值。
 *
 * 用比值而不是“上次真实用量 + 新增估算”：内容增加时两者一样准，但压缩之后内容大幅减少，
 * 相减会把模型间的分词差异全部留在剩下的少量内容上，甚至算出负数。
 *
 * @param latest 本次 run 内最近一次成功 Prompt 的快照；首次调用时没有，改从历史里的运行结算读取。
 */
export function readPromptUsageCoefficient(input: {
  readonly modelId: string;
  readonly history: readonly RuntimeEvent[];
  readonly latest?: ContextUsageSnapshot;
}): number | undefined {
  const fromLatest = coefficientFor(input.latest, input.modelId);
  if (fromLatest !== undefined) return fromLatest;
  for (let index = input.history.length - 1; index >= 0; index--) {
    const event = input.history[index];
    if (event?.type !== 'run_execution_metrics') continue;
    const coefficient = coefficientFor(event.context_usage, input.modelId);
    if (coefficient !== undefined) return coefficient;
  }
  return undefined;
}

function coefficientFor(
  snapshot: ContextUsageSnapshot | undefined,
  modelId: string,
): number | undefined {
  if (!snapshot?.local_estimate_tokens || snapshot.confidence !== 'actual') return undefined;
  if ((snapshot.served_model_id ?? snapshot.budget_model_id) !== modelId) return undefined;
  return snapshot.used_tokens / snapshot.local_estimate_tokens;
}
