import { createContextInjectionEvent, type ContextInjectionEvent } from '../../../contracts';
import { requireNotificationFence } from '../../../contracts/context-injection';
import { notificationFence, type PendingNotification } from '../definitions/pendingNotification';
import type { EngineLocalState } from '../types';
import { requireRuntimeIdentity } from '../tick-pipeline/helpers';

/** 普通围栏保留原样，只有显式携带通知身份的条目才进入持久化通道。 */
export function partitionStartFences(requested: readonly unknown[]) {
  const notifications: PendingNotification[] = [];
  const fences: unknown[] = [];
  for (const fence of requested) {
    if (fence && typeof fence === 'object' && 'notificationId' in fence && fence.notificationId !== undefined) {
      const { notificationId, ...input } = notificationFence.parse(fence);
      notifications.push({ ...input, id: notificationId });
    } else {
      fences.push(fence);
    }
  }
  return { notifications, fences };
}

/**
 * 两个入口共用事实身份。确认丢失后的重投只需再确认，不能把已有 run_start 改写成 mid_run。
 * 同一批先全部校验再发布，避免后面的非法围栏让前面的消息提前出现在实时通道。
 */
export function notificationDrafts(
  local: EngineLocalState,
  notifications: readonly PendingNotification[],
  delivery: ContextInjectionEvent['delivery'],
): ContextInjectionEvent[] {
  const existing = new Map(local.history?.map(event => [event.id, event.type]));
  const conversationId = requireRuntimeIdentity(local.conversationId, 'conversationId');
  const turnId = requireRuntimeIdentity(local.turnId, 'turnId');
  const drafts: ContextInjectionEvent[] = [];
  for (const item of notifications) {
    const previous = existing.get(item.id);
    if (previous === 'context_injection') continue;
    if (previous) throw new Error(`Notification id "${item.id}" already belongs to ${previous}.`);
    requireNotificationFence(item.kind, local.notificationFenceRegistry?.get(item.kind));
    drafts.push(createContextInjectionEvent(item.id, conversationId, turnId, {
      delivery, fence_kind: item.kind, content: item.content, attrs: item.attrs, timestamp: item.timestamp,
    }));
    existing.set(item.id, 'context_injection');
  }
  return drafts;
}
