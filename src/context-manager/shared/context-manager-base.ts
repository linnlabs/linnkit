import { Logger } from '../../shared/logger';
import type { ContextProviderRegistry } from './providers/registry';
import type { ProviderContext } from './providers/base';
import { createDefaultTokenizerPort } from '../../shared/defaultTokenizerPort';
import {
  runContextPipeline,
  type ContextPipelineStats,
  type RunContextPipelineResult,
} from './context-pipeline';
import type {
  AgentSpecTokenEstimationPolicy,
  AiMessage,
  PromptUsageMeasurementPolicy,
  TokenRoute,
  TokenUsageCalibrationSample,
  TokenUsageCalibrationTrace,
} from '../../contracts';
import type {
  LlmImageInputEstimatorPort,
  TokenCounterPort,
  TokenizerPort,
} from '../../ports';
import type { ContextTraceCollector } from './context-trace';
import type { IContextProvider, RemoteTokenCountTrace } from './providers/base';
import {
  buildTokenUsageCalibrationState,
  calibratedTokenCount,
  createTokenCalibrationTrace,
} from './token-calibration';
import {
  estimateMessageImageInputs,
  hasImageInputs,
  type MessageImageInputEstimate,
} from './image-input-estimation';

export interface ContextManagerBaseConfig {
  AVG_CHARS_PER_TOKEN: number;
  TOOL_CALL_OVERHEAD_TOKENS?: number;
  TOKEN_ENCODING_NAME?: string;
}

export interface ContextManagerBaseOptions<TConfig, TRegistry> {
  debugMode?: boolean;
  customConfig?: Partial<TConfig>;
  providerRegistry?: TRegistry;
  tokenizer?: TokenizerPort;
  tokenizerModelId?: string;
  tokenCounter?: TokenCounterPort;
  tokenRoute?: TokenRoute;
  remoteCount?: AgentSpecTokenEstimationPolicy['remoteCount'];
  tokenCalibration?: {
    policy?: AgentSpecTokenEstimationPolicy['calibration'];
    route?: TokenRoute;
    samples?: readonly TokenUsageCalibrationSample[];
  };
  imageInputEstimator?: LlmImageInputEstimatorPort;
}

interface ContextManagerBaseInit<TConfig, TRegistry> {
  defaultConfig: TConfig;
  validateConfig: (config: TConfig) => boolean;
  createRegistry: () => TRegistry;
  loggerName: string;
  invalidConfigMessage: string;
}

export abstract class ContextManagerBase<
  TConfig extends ContextManagerBaseConfig,
  TRegistry extends ContextProviderRegistry<TConfig>,
> {
  protected config: TConfig;
  protected debugMode: boolean;
  protected providerRegistry: TRegistry;
  protected logger: Logger;
  protected tokenizer: TokenizerPort;
  protected tokenizerModelId?: string;
  private readonly tokenCounter?: TokenCounterPort;
  private readonly tokenRoute?: TokenRoute;
  private readonly remoteCountPolicy?: AgentSpecTokenEstimationPolicy['remoteCount'];
  private tokenCalibrationState: ReturnType<typeof buildTokenUsageCalibrationState>;
  private readonly validateConfigFn: (config: TConfig) => boolean;
  private readonly invalidConfigMessage: string;
  private readonly hasCustomTokenizer: boolean;
  private readonly imageInputEstimator?: LlmImageInputEstimatorPort;

  protected constructor(
    options: ContextManagerBaseOptions<TConfig, TRegistry>,
    init: ContextManagerBaseInit<TConfig, TRegistry>,
  ) {
    this.debugMode = options.debugMode ?? false;
    this.config = options.customConfig
      ? { ...init.defaultConfig, ...options.customConfig }
      : init.defaultConfig;
    this.providerRegistry = options.providerRegistry ?? init.createRegistry();
    this.logger = new Logger(init.loggerName);
    this.validateConfigFn = init.validateConfig;
    this.invalidConfigMessage = init.invalidConfigMessage;
    this.hasCustomTokenizer = options.tokenizer !== undefined;
    this.tokenizer = options.tokenizer ?? this.createDefaultTokenizer();
    this.tokenizerModelId = options.tokenizerModelId;
    this.tokenCounter = options.tokenCounter;
    this.tokenRoute = options.tokenRoute;
    this.remoteCountPolicy = options.remoteCount;
    this.tokenCalibrationState = buildTokenUsageCalibrationState(options.tokenCalibration ?? {});
    this.imageInputEstimator = options.imageInputEstimator;

    if (!this.validateConfigFn(this.config)) {
      throw new Error(this.invalidConfigMessage);
    }
  }

  private createDefaultTokenizer(): TokenizerPort {
    return createDefaultTokenizerPort({
      encoding: this.config.TOKEN_ENCODING_NAME,
      avgCharsPerToken: this.config.AVG_CHARS_PER_TOKEN,
      toolCallOverhead: this.config.TOOL_CALL_OVERHEAD_TOKENS,
    });
  }

  protected estimateTokens(message: AiMessage): number {
    return this.countMessageTokens(message);
  }

  private countMessageTokens(
    message: AiMessage,
    record?: (message: AiMessage, local: number, calibrated: number) => void,
  ): number {
    // 图片不参与文本校准，也不能从逐条上取整后的校准值反推本地值。
    const text = this.tokenizer.estimateMessage(message, this.tokenizerModelId);
    const images = this.estimateImageTokens(message);
    const calibrated = calibratedTokenCount(text, this.tokenCalibrationState) + images;
    record?.(message, text + images, calibrated);
    return calibrated;
  }

  private estimateImageTokens(message: AiMessage): number {
    if (!hasImageInputs(message)) return 0;
    return this.estimateImageInputs(message).reduce(
      (total, attachment) => total + attachment.estimatedTokens,
      0,
    );
  }

  protected estimateTextTokens(text: string): number {
    const localEstimateTokens = this.tokenizer.estimateText(text, this.tokenizerModelId);
    return calibratedTokenCount(localEstimateTokens, this.tokenCalibrationState);
  }

  protected estimateTokensWithCalibrationTrace(message: AiMessage): {
    tokens: number;
    calibrationTrace: TokenUsageCalibrationTrace;
  } {
    const localEstimateTokens = this.tokenizer.estimateMessage(message, this.tokenizerModelId);
    const calibrationTrace = createTokenCalibrationTrace(localEstimateTokens, this.tokenCalibrationState);
    return {
      tokens: calibrationTrace.calibratedEstimateTokens + this.estimateImageTokens(message),
      calibrationTrace,
    };
  }

  protected estimateImageInputs(message: AiMessage): MessageImageInputEstimate[] {
    return estimateMessageImageInputs({
      message,
      activeModelId: this.tokenizerModelId,
      estimator: this.imageInputEstimator,
    });
  }

  protected getTokenCalibrationTrace(): TokenUsageCalibrationTrace {
    return createTokenCalibrationTrace(0, this.tokenCalibrationState);
  }

  protected getTokenRoute(): TokenRoute | undefined {
    return this.tokenRoute ?? this.tokenCalibrationState.route;
  }

  protected getPromptUsageMeasurementPolicy(): PromptUsageMeasurementPolicy {
    const tokenRoute = this.getTokenRoute();
    return {
      ...(tokenRoute ? { token_route: tokenRoute } : {}),
      remote_count_enabled: this.remoteCountPolicy?.enabled === true,
      remote_count_failure_behavior:
        this.remoteCountPolicy?.failureBehavior ?? 'use-local-estimate',
      ...(this.tokenCalibrationState.coefficient !== undefined
        ? { calibration_coefficient: this.tokenCalibrationState.coefficient }
        : {}),
    };
  }

  protected estimateLocalTokens(messages: readonly AiMessage[]): number {
    return messages.reduce(
      (total, message) => total
        + this.tokenizer.estimateMessage(message, this.tokenizerModelId)
        + this.estimateImageTokens(message),
      0,
    );
  }

  protected async countMessagesWithRemoteCounter(input: {
    messages: readonly AiMessage[];
    localEstimateTokens: number;
    signal?: AbortSignal;
  }): Promise<{
    tokens: number;
    trace: RemoteTokenCountTrace;
  }> {
    const failureBehavior = this.remoteCountPolicy?.failureBehavior ?? 'use-local-estimate';
    const baseTrace: RemoteTokenCountTrace = {
      enabled: this.remoteCountPolicy?.enabled === true,
      attempted: false,
      applied: false,
      ...(this.tokenRoute ? { route: this.tokenRoute } : {}),
      localEstimateTokens: input.localEstimateTokens,
      failureBehavior,
    };

    if (input.messages.some(hasImageInputs)) {
      return {
        tokens: input.localEstimateTokens,
        trace: {
          ...baseTrace,
          skipReason: 'image_input_local_only',
        },
      };
    }

    if (
      this.remoteCountPolicy?.enabled !== true ||
      !this.tokenCounter ||
      !this.tokenRoute ||
      this.tokenRoute.capabilities?.supportsRemoteTokenCount !== true
    ) {
      return {
        tokens: input.localEstimateTokens,
        trace: baseTrace,
      };
    }

    try {
      const result = await this.tokenCounter.countMessages({
        route: this.tokenRoute,
        messages: [...input.messages],
        ...(input.signal ? { signal: input.signal } : {}),
      });
      return {
        tokens: result.inputTokens,
        trace: {
          ...baseTrace,
          attempted: true,
          applied: true,
          inputTokens: result.inputTokens,
          deltaTokens: result.inputTokens - input.localEstimateTokens,
          source: result.source,
          confidence: result.confidence,
        },
      };
    } catch (error) {
      if (failureBehavior === 'fail-fast') {
        throw error;
      }
      return {
        tokens: input.localEstimateTokens,
        trace: {
          ...baseTrace,
          attempted: true,
          failureReason: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  protected debug(message: string, data?: Record<string, unknown>): void {
    if (this.debugMode) {
      this.logger.debug(message, data);
    }
  }

  protected runPipeline<
    TContext extends ProviderContext<TConfig>,
    TPhase extends PropertyKey,
    TStats extends ContextPipelineStats<TPhase>,
  >(options: {
    messages: AiMessage[];
    totalBudget: number;
    buildStats: TStats;
    providerContext: TContext;
    getPhaseByProviderName: (providerName: string) => TPhase | null;
    contextTrace?: ContextTraceCollector;
    usesOnlyTokenCounts?: (provider: IContextProvider<TConfig>) => boolean;
    onFinalMessageTokens?: (message: AiMessage, local: number, calibrated: number) => void;
    yieldDuringTokenization?: () => Promise<void>;
  }): Promise<RunContextPipelineResult> {
    return runContextPipeline({
      messages: options.messages,
      totalBudget: options.totalBudget,
      buildStats: options.buildStats,
      providerRegistry: this.providerRegistry,
      usesOnlyTokenCounts: options.usesOnlyTokenCounts,
      providerContext: options.providerContext,
      estimateTokens: message => {
        const estimate = this.estimateTokensWithCalibrationTrace(message);
        return {
          tokens: estimate.tokens,
          tokenCalibration: estimate.calibrationTrace,
        };
      },
      estimateFinalTokens: message => this.countMessageTokens(message, options.onFinalMessageTokens),
      yieldDuringTokenization: options.yieldDuringTokenization,
      getPhaseByProviderName: options.getPhaseByProviderName,
      debug: (message, data) => this.debug(message, data),
      contextTrace: options.contextTrace,
    });
  }

  getConfig(): TConfig {
    return { ...this.config };
  }

  updateConfig(newConfig: Partial<TConfig>): void {
    this.config = { ...this.config, ...newConfig };
    if (!this.validateConfigFn(this.config)) {
      throw new Error(this.invalidConfigMessage);
    }
    if (!this.hasCustomTokenizer) {
      this.tokenizer = this.createDefaultTokenizer();
    }
  }

  /**
   * 更新传给 TokenizerPort 的模型 ID。
   *
   * 中文备注：同一个 context manager 被复用到不同模型时，host 必须同步更新这里；
   * AgentMessageOrchestrator 会按 request 自动处理，直接使用 ContextManager 的高级接入方才需要手动调用。
   */
  updateTokenizerModelId(modelId: string | undefined): void {
    this.tokenizerModelId = modelId;
  }

  updateTokenCalibration(input: ContextManagerBaseOptions<TConfig, TRegistry>['tokenCalibration']): void {
    this.tokenCalibrationState = buildTokenUsageCalibrationState(input ?? {});
  }
}
