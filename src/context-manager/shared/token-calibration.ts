import type { TokenUsageCalibrationTrace } from '../../contracts';

type MessageCalibrationTrace = TokenUsageCalibrationTrace & { calibratedEstimateTokens: number };

/**
 * 按最近一次真实用量换算本地估算。没有系数时原样返回。
 *
 * 中文备注：裁剪、压缩计划和最终 Prompt 计量必须用同一口径，否则会先被静默裁剪，才轮到压缩。
 */
export function calibratedTokenCount(localEstimateTokens: number, coefficient: number | undefined): number {
  return coefficient === undefined ? localEstimateTokens : Math.ceil(localEstimateTokens * coefficient);
}

export function createTokenCalibrationTrace(
  localEstimateTokens: number,
  coefficient: number | undefined,
): MessageCalibrationTrace {
  const calibratedEstimateTokens = calibratedTokenCount(localEstimateTokens, coefficient);
  // 每条消息各有自己的追踪值，不能把同一份对象暴露给多个可改写状态的 Provider。
  const trace: MessageCalibrationTrace = {
    applied: coefficient !== undefined,
    localEstimateTokens,
    calibratedEstimateTokens,
    deltaTokens: calibratedEstimateTokens - localEstimateTokens,
  };
  if (coefficient !== undefined) trace.coefficient = coefficient;
  return trace;
}
