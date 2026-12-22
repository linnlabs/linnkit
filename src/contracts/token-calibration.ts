import { z } from 'zod';
import { TokenRoute } from './token-usage';

const tokenCount = z.number().int().nonnegative();
/**
 * 本地估算按最近一次真实用量换算的明细。
 *
 * 中文备注：系数来自同一模型最近一次成功调用的“真实输入 ÷ 当时的本地估算”；没有真实用量时不换算。
 */
export const TokenUsageCalibrationTrace = z.object({
  applied: z.boolean(),
  coefficient: z.number().positive().optional(),
  localEstimateTokens: tokenCount.optional(),
  calibratedEstimateTokens: tokenCount.optional(),
  deltaTokens: z.number().int().optional(),
});
export type TokenUsageCalibrationTrace = z.infer<typeof TokenUsageCalibrationTrace>;

/**
 * 一次 context build 最终发送消息的构建期 token 估算。
 *
 * 中文备注：
 * - localEstimateTokens 是未换算的本地 tokenizer 合计；
 * - calibratedEstimateTokens/finalTokens 是本轮实际参与预算与截断的构建期口径；
 * - 这里不表达 provider preflight count 或响应后 actual usage，避免把不同来源混成一个数字。
 */
export const ContextBuildTokenEstimate = z.object({
  route: TokenRoute.optional(),
  localEstimateTokens: tokenCount,
  calibratedEstimateTokens: tokenCount,
  finalTokens: tokenCount,
  source: z.literal('local-estimate'),
  confidence: z.literal('estimate'),
});
export type ContextBuildTokenEstimate = z.infer<typeof ContextBuildTokenEstimate>;
