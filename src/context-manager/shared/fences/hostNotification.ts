import type { AiMessage } from '../../../contracts';

/** 通知的身份来自事件投影，不能按标签、物理 role 或某个 Host 的 kind 猜测。 */
export function isHostNotification(message: AiMessage): boolean {
  return message.type === 'context_injection' && message.role === 'user'
    && message.metadata?.hostNotification?.source === 'host';
}

/** 核心层与压缩候选要保护同一段历史。插话和通知都不推进当前轮边界。 */
export function isCurrentRunSupplement(message: AiMessage, index: number, latestUserIndex: number): boolean {
  return latestUserIndex !== -1 && index > latestUserIndex
    && (message.type === 'user_steer' || isHostNotification(message));
}
