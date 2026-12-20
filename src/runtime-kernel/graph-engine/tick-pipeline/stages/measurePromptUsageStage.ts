import { shouldPlanContextCompaction } from '../../features/context-compaction';
import type { PromptUsageMeasurer } from '../../orchestration/measurePromptUsage';
import { defineTickStage, type TickStage } from '../types';

export interface MeasurePromptUsageStageDependencies {
  promptUsageMeasurer: PromptUsageMeasurer;
}

export function createMeasurePromptUsageStage(
  dependencies: MeasurePromptUsageStageDependencies,
): TickStage {
  return defineTickStage({
    id: 'measure_prompt_usage',
    reads: [
      'modelId',
      'llmMessages',
      'llmOptions',
      'promptBudget',
      'promptUsageMeasurementPolicy',
      'imageInputAdmissionEvidence',
      'selectContextCompaction',
      'contextCompactionPolicy',
      'contextCompactionCandidate',
      'signal',
    ],
    writes: ['promptUsageCandidate', 'selectContextCompaction', 'contextCompactionCandidate'],
    async run(ctx) {
      if (!ctx.promptBudget || !ctx.promptUsageMeasurementPolicy) {
        return { promptUsageCandidate: undefined, selectContextCompaction: undefined };
      }
      const imageInputTokens = ctx.imageInputAdmissionEvidence?.attachments.reduce(
        (total, attachment) => total + attachment.estimatedTokens,
        0,
      ) ?? 0;
      const promptUsageCandidate = await dependencies.promptUsageMeasurer({
        budgetModelId: ctx.modelId,
        servedModelId: ctx.modelId,
        messages: ctx.llmMessages,
        llmOptions: ctx.llmOptions,
        promptBudget: ctx.promptBudget,
        measurementPolicy: ctx.promptUsageMeasurementPolicy,
        imageInputTokens,
        signal: ctx.signal,
      });
      const policy = ctx.contextCompactionPolicy;
      const contextCompactionCandidate = ctx.contextCompactionCandidate
        ?? (policy && shouldPlanContextCompaction(policy, promptUsageCandidate)
          ? ctx.selectContextCompaction?.()
          : undefined);
      // 选择器持有本轮的原始消息和逐条估算，不随网络请求继续驻留。
      return { promptUsageCandidate, contextCompactionCandidate, selectContextCompaction: undefined };
    },
  });
}
