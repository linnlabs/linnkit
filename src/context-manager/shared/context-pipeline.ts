import type {
  MessageProcessingState,
  ProviderContext,
} from './providers/base';
import { isContextProviderError } from './providers/base';
import type { ContextProviderRegistry } from './providers/registry';
import type { AiMessage } from '../../contracts';
import type { TokenUsageCalibrationTrace } from '../../contracts';
import type { ContextTraceCollector } from './context-trace';

// 分词器为同步端口。只在 Host 接入调度时抽查耗时，热缓存命中时不必逐条读取时钟或创建 Promise。
const CLOCK_CHECK_INTERVAL = 32;
const ESTIMATION_SLICE_MS = 8;

export interface ContextPipelineStats<TPhase extends PropertyKey> {
  phaseTiming: Record<TPhase, number>;
  phaseTokenUsage: Record<TPhase, { used: number; percentage: number }>;
  messageStats: {
    original: number;
    afterCoreContext: number;
    afterWorkingMemory: number;
  };
}

export interface RunContextPipelineOptions<
  TConfig,
  TContext extends ProviderContext<TConfig>,
  TPhase extends PropertyKey,
  TStats extends ContextPipelineStats<TPhase>,
> {
  messages: AiMessage[];
  totalBudget: number;
  buildStats: TStats;
  providerRegistry: ContextProviderRegistry<TConfig>;
  providerContext: TContext;
  estimateTokens: (message: AiMessage) => {
    tokens: number;
    tokenCalibration?: TokenUsageCalibrationTrace;
  };
  /** 只对最终视图调用。没有单独的计数方法时沿用逐条决策估算器。 */
  estimateFinalTokens?: (message: AiMessage) => number;
  /** 初次估算长历史时由 Host 主动让出执行权，完成全部估算后才把状态交给 Provider。 */
  yieldDuringTokenization?: () => Promise<void>;
  getPhaseByProviderName: (providerName: string) => TPhase | null;
  debug?: (message: string, data?: Record<string, unknown>) => void;
  contextTrace?: ContextTraceCollector;
}

export interface RunContextPipelineResult {
  finalMessages: AiMessage[];
  finalTokens: number;
  strategiesApplied: string[];
  states: MessageProcessingState[];
}

export async function runContextPipeline<
  TConfig,
  TContext extends ProviderContext<TConfig>,
  TPhase extends PropertyKey,
  TStats extends ContextPipelineStats<TPhase>,
>(options: RunContextPipelineOptions<TConfig, TContext, TPhase, TStats>): Promise<RunContextPipelineResult> {
  const {
    messages,
    totalBudget,
    buildStats,
    providerRegistry,
    providerContext,
    estimateTokens,
    getPhaseByProviderName,
    debug,
    contextTrace,
    yieldDuringTokenization,
  } = options;

  let sliceStart = yieldDuringTokenization ? performance.now() : 0;
  let states = new Array<MessageProcessingState>(messages.length);
  for (let index = 0; index < messages.length; index++) {
    if (yieldDuringTokenization && index > 0 && index % CLOCK_CHECK_INTERVAL === 0
      && performance.now() - sliceStart >= ESTIMATION_SLICE_MS) {
      await yieldDuringTokenization();
      sliceStart = performance.now();
    }
    const message = messages[index];
    const { tokens, tokenCalibration } = estimateTokens(message);
    const state: MessageProcessingState = { message, originalIndex: index, action: 'skip', tokens };
    if (tokenCalibration) state.tokenCalibration = tokenCalibration;
    states[index] = state;
  }

  const providers = providerRegistry.getAllProviders();
  let availableBudget = totalBudget;
  const allStrategiesApplied: string[] = [];

  debug?.('🎯 [ContextPipeline] 开始 Provider 链式处理', {
    totalProviders: providers.length,
    providerOrder: providers.map(provider => `${provider.name}(优先级:${provider.priority})`),
  });

  for (const provider of providers) {
    const phaseStartTime = performance.now();

    if (provider.shouldSkip?.(states, availableBudget, providerContext)) {
      debug?.(`⏭️ 跳过Provider: ${provider.name}`, { availableBudget });
      contextTrace?.recordProvider({
        providerName: provider.name,
        skipped: true,
        durationMs: performance.now() - phaseStartTime,
        beforeStates: states,
        afterStates: states,
        tokensUsed: 0,
        strategiesApplied: [],
        remainingBudget: availableBudget,
      });
      continue;
    }

    debug?.(`🔄 执行Provider: ${provider.name}`, { availableBudget });

    try {
      // Provider 会原地修改状态，只有追踪开启时需要保留执行前的快照。
      const beforeStates = contextTrace ? cloneStatesForTrace(states) : states;
      const result = await provider.provide(states, availableBudget, providerContext);

      states = result.states;

      availableBudget -= result.tokensUsed;
      allStrategiesApplied.push(...result.strategiesApplied);
      contextTrace?.recordProvider({
        providerName: provider.name,
        skipped: false,
        durationMs: performance.now() - phaseStartTime,
        beforeStates,
        afterStates: states,
        tokensUsed: result.tokensUsed,
        strategiesApplied: result.strategiesApplied,
        remainingBudget: availableBudget,
      });

      const phaseName = getPhaseByProviderName(provider.name);
      if (phaseName !== null) {
        buildStats.phaseTiming[phaseName] = performance.now() - phaseStartTime;
        buildStats.phaseTokenUsage[phaseName] = {
          used: result.tokensUsed,
          percentage: (result.tokensUsed / totalBudget) * 100,
        };
      }

      debug?.(`✅ Provider完成: ${provider.name}`, {
        tokensUsed: result.tokensUsed,
        remainingBudget: availableBudget,
        processedCount: result.stats.processedCount,
        strategiesApplied: result.strategiesApplied,
      });
    } catch (error) {
      debug?.(`❌ Provider失败: ${provider.name}`, { error });

      if (!shouldContinueAfterProviderError(error)) {
        throw error;
      }
    }
  }

  const finalMessages = generateFinalMessages(states);
  let coreCount = 0;
  for (const state of states) if (state.action === 'keep_core') coreCount++;
  buildStats.messageStats.afterCoreContext = coreCount;
  buildStats.messageStats.afterWorkingMemory = finalMessages.length;

  const countFinal = options.estimateFinalTokens ?? (message => estimateTokens(message).tokens);
  let finalTokens = 0;
  for (const message of finalMessages) finalTokens += countFinal(message);
  contextTrace?.recordMessageDecisions(states);

  return {
    finalMessages,
    finalTokens,
    strategiesApplied: [...new Set(allStrategiesApplied)],
    states,
  };
}

function cloneStatesForTrace(states: ReadonlyArray<MessageProcessingState>): MessageProcessingState[] {
  return states.map(state => ({ ...state }));
}

export function generateFinalMessages(states: MessageProcessingState[]): AiMessage[] {
  // 标准 Provider 通常已按原序给出保留项。只有分层或原序确实发生变化才需要排序。
  const kept: MessageProcessingState[] = [];
  let ordered = true;
  for (const state of states) {
    if (!state.action.startsWith('keep_')) continue;
    if (ordered && kept.length && compareFinalStates(kept[kept.length - 1], state) > 0) ordered = false;
    kept.push(state);
  }
  if (!ordered) kept.sort(compareFinalStates);
  // 即使没有改写，调用方也必须拿到独立的顶层消息，不能反向修改历史。
  return kept.map(state => {
    const message = { ...state.message };
    message.content = state.overrideContent ?? state.message.content;
    if (state.overrideMetadata) message.metadata = state.overrideMetadata;
    return message;
  });
}

function finalMessageRank(message: AiMessage): number {
  if (message.type === 'system_prompt') return 0;
  return message.type === 'history_summary' ? 1 : 2;
}

function compareFinalStates(left: MessageProcessingState, right: MessageProcessingState): number {
  return finalMessageRank(left.message) - finalMessageRank(right.message) || left.originalIndex - right.originalIndex;
}

export function shouldContinueAfterProviderError(error: unknown): boolean {
  return isContextProviderError(error) && error.fatal === false;
}
