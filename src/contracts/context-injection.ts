import { z } from 'zod';
import { SerializableJsonRecord } from './json';

export const FENCE_KIND_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Graph 只需要读取注册策略，不持有 Context Manager 的 formatter 或注册权限。 */
export interface FencePolicy {
  llmRole: 'user' | 'system';
  placement: 'after-system' | 'before-current-user' | 'after-current-user' | 'after-last-tool-result';
  lifetime: 'turn-only' | 'persisted';
}

/** 写入前和历史回放时遵守同一约束，避免换一份注册表就把通知变成中途的 system 指令。 */
export function requireNotificationFence<T extends FencePolicy>(kind: string, descriptor: T | undefined): T {
  if (!descriptor || descriptor.lifetime !== 'persisted' || descriptor.llmRole !== 'user'
    || descriptor.placement !== 'after-current-user') {
    throw new Error(`Notification fence "${kind}" must be registered as persisted, user, after-current-user.`);
  }
  return descriptor;
}

export const HostNotificationOrigin = z.object({
  source: z.literal('host'),
  delivery: z.enum(['run_start', 'mid_run']),
});

/** 正式事实和 SSE 共用同一载荷，不能从自由文本或开放 metadata 推断来源。 */
export const ContextInjectionPayload = HostNotificationOrigin.extend({
  type: z.literal('context_injection'),
  fence_kind: z.string().regex(FENCE_KIND_PATTERN),
  content: z.string().refine(value => value.trim().length > 0, 'notification content must not be blank'),
  attrs: SerializableJsonRecord.optional(),
});
