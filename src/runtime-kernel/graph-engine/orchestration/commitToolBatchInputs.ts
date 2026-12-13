import {
  createUserInputEvent,
  parseRuntimeEvents,
  type RoutedRuntimeEvent,
} from '../../../contracts';
import type { EngineState, NodeResult } from '../types';
import type { PendingUserInputPort } from '../definitions/pendingUserInput';
import { requireRuntimeEventSink } from '../graphLocal';
import { appendWorkingHistory } from '../functions/appendWorkingHistory';
import { notificationDrafts } from '../functions/notificationDrafts';

interface ClaimedPendingInputs {
  readonly events: RoutedRuntimeEvent[];
  confirm(): Promise<void>;
  release(): Promise<void>;
}

function isPendingUserInputPort(value: unknown): value is PendingUserInputPort {
  return !!value && typeof value === 'object'
    && typeof Reflect.get(value, 'claim') === 'function'
    && typeof Reflect.get(value, 'confirm') === 'function'
    && typeof Reflect.get(value, 'release') === 'function';
}

function readRemainingSteps(state: EngineState): number | undefined {
  const value = state.local?.executorLocal?.remainingSteps;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readIdentity(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`ToolNode pending user input requires ${field}`);
  }
  return value;
}

/** 两个端口独立归还和确认。一个 Host 回调失败时，另一个仍应收到同一提交结果。 */
interface PendingClaim {
  port: Pick<PendingUserInputPort, 'confirm' | 'release'>;
  ids: string[];
}

async function settleClaims(claims: PendingClaim[], outcome: 'confirm' | 'release'): Promise<void> {
  await Promise.all(claims.map(async ({ port, ids }) => port[outcome](ids)));
}

/** 只有整批已结算且下一步能回到模型时才取用。两类消息共用这一次工具边界。 */
async function claimPendingInputs(
  state: EngineState,
  result: NodeResult,
): Promise<ClaimedPendingInputs | undefined> {
  if (result.kind !== 'route' || result.nextNodeId !== 'llm') return undefined;
  const local = state.local;
  if (!local || local.signal?.aborted) return undefined;
  const remainingSteps = readRemainingSteps(state);
  if (remainingSteps !== undefined && remainingSteps < 1) return undefined;

  const notifications = local.pendingNotificationPort;
  const steering = local.pendingUserInputPort;
  if (!notifications && !steering) return undefined;
  const claims: PendingClaim[] = [];
  let published = false;
  try {
    const notices = notifications ? await notifications.claim() : [];
    if (notifications && notices.length) {
      claims.push({ port: notifications, ids: [...new Set(notices.map(item => item.id))] });
    }
    const inputs = isPendingUserInputPort(steering) && !local.signal?.aborted ? await steering.claim() : [];
    if (steering && inputs.length) claims.push({ port: steering, ids: inputs.map(input => input.id) });
    if (!claims.length) return undefined;
    // Host 的取用可能是异步的。暂停/取消已经到达时还没有发布事实，条目仍能原样归还。
    if (local.signal?.aborted) return undefined;

    const drafts = notices.length ? notificationDrafts(local, notices, 'mid_run') : [];
    const conversationId = readIdentity(local.conversationId, 'conversationId');
    const turnId = readIdentity(local.turnId, 'turnId');
    const steers = inputs.map(input => {
      if (notices.some(item => item.id === input.id)) {
        throw new Error(`Notification and user input share id "${input.id}".`);
      }
      return createUserInputEvent(readIdentity(input.id, 'input id'), conversationId, turnId, input.content, {
        timestamp: input.timestamp ?? Date.now(),
        delivery: 'mid_run',
      });
    });
    const sink = requireRuntimeEventSink(local);
    // 通知在前，用户的补充要求在最后。两条队列内部都保持 Host 的取用顺序。
    const events = [
      ...drafts.map(event => sink(event, 'ToolNode.pending_notification')),
      ...steers.map(event => sink(event, 'ToolNode.pending_user_input')),
    ];
    state.local = {
      ...local,
      history: appendWorkingHistory(parseRuntimeEvents(local.history ?? []), events),
    };
    published = true;
    return {
      events,
      confirm: () => settleClaims(claims, 'confirm'),
      release: () => settleClaims(claims, 'release'),
    };
  } finally {
    if (!published && claims.length) await settleClaims(claims, 'release');
  }
}

/** 由实际写入断点的一方取用和结清队列，避免节点返回时把尚未保存的插话当成已送达。 */
export async function commitToolBatchInputs(
  state: EngineState,
  result: NodeResult,
  commit: () => Promise<void>,
): Promise<RoutedRuntimeEvent[]> {
  const delivery = await claimPendingInputs(state, result);
  try {
    await commit();
  } catch (error) {
    await delivery?.release();
    throw error;
  }
  // 落盘后确认失败不能归还，Host 需要用原 ID 和已提交的历史对账。
  await delivery?.confirm();
  return delivery?.events ?? [];
}
