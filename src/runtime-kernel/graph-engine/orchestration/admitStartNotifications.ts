import type { RoutedRuntimeEvent } from '../../../contracts';
import { appendWorkingHistory } from '../functions/appendWorkingHistory';
import { notificationDrafts, partitionStartFences } from '../functions/notificationDrafts';
import { requireRuntimeEventSink } from '../graphLocal';
import type { EngineLocalState } from '../types';

/** 只在创建运行时消费带身份的围栏。后续 tick、恢复和压缩重建都只读已接纳的历史。 */
export function admitStartNotifications(local: EngineLocalState): {
  local: EngineLocalState;
  events: RoutedRuntimeEvent[];
} {
  const request = local.request;
  if (!Array.isArray(request?.fences)) return { local, events: [] };

  const { notifications, fences } = partitionStartFences(request.fences);
  if (!notifications.length) return { local, events: [] };

  local.signal?.throwIfAborted();
  const sink = requireRuntimeEventSink(local);
  const events = notificationDrafts(local, notifications, 'run_start')
    .map(event => sink(event, 'GraphExecutor.start_notification'));
  return {
    local: { ...local, request: { ...request, fences }, history: appendWorkingHistory(local.history ?? [], events) },
    events,
  };
}
