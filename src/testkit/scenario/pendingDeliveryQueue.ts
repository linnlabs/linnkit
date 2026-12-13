import type { PendingNotification, PendingNotificationPort, PendingUserInput, PendingUserInputPort } from '../../runtime-kernel';

export type PendingUserInputWithdrawResult = 'withdrawn' | 'claimed' | 'delivered' | 'unknown';

interface PendingQueue<Item, Port> {
  readonly port: Port;
  /** 只能撤回还没被取用的；已被取用或已送达的保持原状。 */
  withdraw(id: string): PendingUserInputWithdrawResult;
  drain(): Item[];
  pending(): readonly Item[];
  claimed(): readonly Item[];
  delivered(): readonly Item[];
}

export interface PendingUserInputQueue extends PendingQueue<PendingUserInput, PendingUserInputPort> {
  submit(content: string, options?: { id?: string; timestamp?: number }): string;
}

export interface PendingNotificationQueue extends PendingQueue<PendingNotification, PendingNotificationPort> {
  submit(input: Omit<PendingNotification, 'id'> & { id?: string }): string;
}

/** 两种输入有各自的所有权和顺序，共用从待送达到已确认的状态转换。 */
function createQueue<Item extends { readonly id: string }>() {
  let pending: Item[] = [];
  const claimed = new Map<string, Item>();
  const delivered: Item[] = [];

  const port = {
    claim() {
      const taken = pending;
      pending = [];
      for (const input of taken) claimed.set(input.id, input);
      return taken;
    },
    confirm(ids: readonly string[]) {
      for (const id of ids) {
        const input = claimed.get(id);
        if (!input) continue;
        claimed.delete(id);
        delivered.push(input);
      }
    },
    release(ids: readonly string[]) {
      const returned = ids.flatMap(id => {
        const input = claimed.get(id);
        claimed.delete(id);
        return input ? [input] : [];
      });
      pending = [...returned, ...pending];
    },
  };

  return {
    port,
    enqueue(item: Item) {
      pending.push(item);
      return item.id;
    },
    withdraw(id: string): PendingUserInputWithdrawResult {
      if (pending.some(input => input.id === id)) {
        pending = pending.filter(input => input.id !== id);
        return 'withdrawn';
      }
      if (claimed.has(id)) return 'claimed';
      if (delivered.some(input => input.id === id)) return 'delivered';
      return 'unknown';
    },
    drain() {
      const taken = pending;
      pending = [];
      return taken;
    },
    pending: () => [...pending],
    claimed: () => [...claimed.values()],
    delivered: () => [...delivered],
  };
}

export function createPendingUserInputQueue(): PendingUserInputQueue {
  const { enqueue, ...queue } = createQueue<PendingUserInput>();
  let sequence = 0;
  return {
    ...queue,
    submit(content, options = {}) {
      sequence += 1;
      const id = options.id ?? `steer_${sequence}`;
      return enqueue({ id, content, timestamp: options.timestamp ?? Date.now() });
    },
  };
}

export function createPendingNotificationQueue(): PendingNotificationQueue {
  const { enqueue, ...queue } = createQueue<PendingNotification>();
  let sequence = 0;
  return {
    ...queue,
    submit(input) {
      sequence += 1;
      const id = input.id ?? `notification_${sequence}`;
      // 同一事实重投沿用原身份，不能覆盖已被 Graph 取用或确认的正文。
      if ([...queue.pending(), ...queue.claimed(), ...queue.delivered()].some(item => item.id === id)) return id;
      return enqueue({ ...input, id, timestamp: input.timestamp ?? Date.now() });
    },
  };
}
