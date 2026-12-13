import { z } from 'zod';
import { RuntimeEventIdSchema, SerializableJsonRecord } from '../../../contracts';
import type { PendingUserInputPort } from './pendingUserInput';

/** Host 自有队列的条目。id 同时是发布、重试和回放的事实身份。 */
export interface PendingNotification {
  readonly id: string;
  readonly kind: string;
  readonly content: string;
  readonly attrs?: SerializableJsonRecord;
  readonly timestamp?: number;
}

export const notificationFence = z.object({
  notificationId: RuntimeEventIdSchema,
  kind: z.string(),
  content: z.string(),
  attrs: SerializableJsonRecord.optional(),
});

/** 通知与用户插话分别取用，在同一个工具边界提交。只有提交成功才能确认。 */
export interface PendingNotificationPort extends Pick<PendingUserInputPort, 'confirm' | 'release'> {
  claim(): Promise<readonly PendingNotification[]> | readonly PendingNotification[];
}
