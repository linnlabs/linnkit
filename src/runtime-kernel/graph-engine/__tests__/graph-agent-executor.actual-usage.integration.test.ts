import { describe, expect, it, vi } from 'vitest';
import {
  createRunExecutionMetricsEvent,
  type CanonicalLlmUsage,
  type ContextUsageSnapshot,
  type RuntimeEvent,
} from '../../../contracts';
import type { LlmRequestMessage } from '../../../ports';
import type { LlmCallInvocationContext, LlmFallbackObserver } from '../../llm';
import { GraphAgentExecutor } from '../executor';

const INPUT_BUDGET = 10_000;

function model(id: string) {
  return {
    id,
    enabled: true,
    capabilities: ['chat'],
    inference_route: { context_window_tokens: INPUT_BUDGET + 1_000, max_output_tokens: 1_000 },
  };
}

function actual(inputTokens: number, cacheReadTokens = 0): CanonicalLlmUsage {
  return { inputTokens, cacheReadTokens, outputTokens: 5, source: 'provider-response-usage', confidence: 'actual' };
}

function metrics(contextUsage: ContextUsageSnapshot | undefined): RuntimeEvent {
  return createRunExecutionMetricsEvent('evt-metrics', 'conversation-1', 'turn-0', {
    execution_id: 'execution-0', outcome: 'completed', duration_ms: 1, context_usage: contextUsage,
  });
}

/** 每个字符按 1 token 估算，方便直接写出“本地估算”和“真实用量”。 */
function harness() {
  let prompt = '';
  let usage: CanonicalLlmUsage | undefined;
  const coefficients: Array<number | undefined> = [];
  const executor = new GraphAgentExecutor({
    llmCaller: {
      callWithRetries: vi.fn(async (
        modelId: string,
        messages: LlmRequestMessage[],
        _options: unknown,
        _eventHandler: unknown,
        _signal: unknown,
        observer?: LlmFallbackObserver,
        invocation?: LlmCallInvocationContext,
      ) => {
        observer?.onLlmAttemptSucceeded?.(modelId, await invocation?.measurePromptUsage?.(modelId, messages));
        return { content: '完成', ...(usage ? { canonicalUsage: usage } : {}) };
      }),
    },
    toolRuntime: { getToolSchemas: () => [], getToolDefinition: () => undefined },
    contextBuilder: {
      build: async input => {
        coefficients.push(input.calibrationCoefficient);
        return {
          llmMessages: [{ role: 'user', content: prompt }],
          promptBudget: {
            effectiveWindowTokens: INPUT_BUDGET + 1_000,
            outputLimitTokens: 1_000,
            inputBudgetTokens: INPUT_BUDGET,
            toolDefinitionTokens: input.toolDefinitionTokens,
            messageBudgetTokens: INPUT_BUDGET - input.toolDefinitionTokens,
          },
          promptUsageMeasurementPolicy: {
            remote_count_enabled: false,
            remote_count_failure_behavior: 'use-local-estimate',
            ...(input.calibrationCoefficient === undefined
              ? {}
              : { calibration_coefficient: input.calibrationCoefficient }),
          },
        };
      },
    },
    modelCatalog: {
      getModelById: model,
      getModelsByCapability: () => [],
      getModelsByUIVisibility: () => [],
    },
    modelResolver: { resolveModelId: requested => requested ?? 'model-a' },
    tokenizer: {
      estimateText: text => text.length,
      estimateMessage: message => typeof message.content === 'string' ? message.content.length : 0,
    },
  });
  return {
    coefficients,
    async call(input: {
      size: number;
      usage?: CanonicalLlmUsage;
      modelId?: string;
      history?: RuntimeEvent[];
      latest?: ContextUsageSnapshot;
    }) {
      prompt = '字'.repeat(input.size);
      usage = input.usage;
      const output = await executor.tick({
        request: { query: '继续', promptKey: 'default', model_id: input.modelId ?? 'model-a', enableTools: false },
        history: input.history ?? [],
        latestContextUsage: input.latest,
        toolContext: { conversationId: 'conversation-1', turnId: 'turn-1' },
      });
      if (!output.contextUsage) throw new Error('缺少用量快照');
      return output.contextUsage;
    },
  };
}

describe('真实用量回灌', () => {
  it('调用成功后快照换成真实输入量，缓存命中也计入', async () => {
    const usage = await harness().call({ size: 1_000, usage: actual(100, 700) });
    expect(usage).toMatchObject({
      used_tokens: 800,
      local_estimate_tokens: 1_000,
      components: { system_prompt_tokens: 0, conversation_tokens: 800, tool_definition_tokens: 0 },
      remaining_tokens: INPUT_BUDGET - 800,
      source: 'provider-response-usage',
      confidence: 'actual',
    });
  });

  it('同一次回复的下一步按上次比例换算，内容增加和整理后变少都适用', async () => {
    const { call, coefficients } = harness();
    const latest = await call({ size: 1_000, usage: actual(800) });
    expect(await call({ size: 2_000, latest })).toMatchObject({ used_tokens: 1_600, confidence: 'estimate' });
    expect(await call({ size: 100, latest })).toMatchObject({ used_tokens: 80, confidence: 'estimate' });
    expect(coefficients).toEqual([undefined, 0.8, 0.8]);
  });

  it('下一次回复从历史结算恢复比例；换模型时不借用，换回来仍可用', async () => {
    const { call } = harness();
    const first = await call({ size: 1_000, usage: actual(800) });
    const second = await call({ size: 1_000, usage: actual(1_200), modelId: 'model-b' });
    const history = [metrics(first), metrics(second), metrics(undefined)];
    expect(await call({ size: 1_000, history })).toMatchObject({ used_tokens: 800 });
    expect(await call({ size: 1_000, history, modelId: 'model-b' })).toMatchObject({ used_tokens: 1_200 });
    expect(await call({ size: 1_000, history, modelId: 'model-c' })).toMatchObject({ used_tokens: 1_000 });
  });

  it.each([
    { name: '没有上报', usage: undefined },
    { name: '只有估算', usage: { ...actual(800), confidence: 'estimate' as const } },
    { name: '漏报缓存命中', usage: actual(100) },
  ])('$name时保留本地估算，也不影响后续换算', async ({ usage }) => {
    const { call } = harness();
    const latest = await call({ size: 1_000, usage });
    expect(latest).toMatchObject({ used_tokens: 1_000, confidence: 'estimate' });
    expect(await call({ size: 2_000, latest })).toMatchObject({ used_tokens: 2_000 });
  });

  it('发送前的容量判断使用换算后的用量', async () => {
    const { call } = harness();
    const fewer = await call({ size: 1_000, usage: actual(700) });
    await expect(call({ size: 12_000, latest: fewer })).resolves.toMatchObject({ used_tokens: 8_400 });
    const more = await call({ size: 1_000, usage: actual(1_500) });
    await expect(call({ size: 8_000, latest: more })).rejects.toMatchObject({ name: 'PrimaryPromptCapacityError' });
  });
});
