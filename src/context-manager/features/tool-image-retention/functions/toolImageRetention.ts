import {
  AgentSpecToolImageRetentionPolicy,
  DEFAULT_TOOL_IMAGE_RETENTION,
  type AgentSpecToolImageRetentionPolicy as AgentSpecToolImageRetentionPolicyValue,
  type ResolvedToolImageRetention,
} from '../../../../contracts';

/** AgentSpec 的 optional 字段先补齐默认值再执行，校验与 schema 同一条规则。 */
export function resolveToolImageRetention(
  policy: AgentSpecToolImageRetentionPolicyValue | undefined,
): ResolvedToolImageRetention {
  const resolved = { ...DEFAULT_TOOL_IMAGE_RETENTION, ...policy };
  AgentSpecToolImageRetentionPolicy.parse(resolved);
  return resolved;
}

/**
 * 请求里一共有 `total` 张工具结果图片时，从最早一端移出几张。
 *
 * 中文备注：超出 keepLatest 后按 removalStep 向上取整成块移出，保留张数落在
 * `keepLatest - removalStep + 1` 到 `keepLatest` 之间；新图每多 removalStep 张，移出边界才前进一次，
 * 请求前缀因此不会每次调用都变，前缀缓存只在边界前进时失效。
 * 因为 removalStep ≤ keepLatest，结果总小于 total，至少保留最新一张。
 */
export function countOmittedToolImages(total: number, retention: ResolvedToolImageRetention): number {
  const excess = total - retention.keepLatest;
  if (excess <= 0) return 0;
  return Math.ceil(excess / retention.removalStep) * retention.removalStep;
}

/**
 * 不论窗口处在哪一步，最新的这么多张工具图片一定还在请求里。
 *
 * 中文备注：Host 判断“模型现在还能看到这张图、不必重新附带”时只能信这个数；
 * 更早的图可能已被移出，重新读取时必须再附带一次，否则模型再也看不到它。
 */
export function guaranteedRetainedToolImageCount(retention: ResolvedToolImageRetention): number {
  return retention.keepLatest - retention.removalStep + 1;
}
