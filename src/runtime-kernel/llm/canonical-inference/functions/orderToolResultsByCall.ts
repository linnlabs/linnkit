import type { CanonicalInferenceMessage } from '../../../../ports';

/**
 * 把紧跟在 assistant 工具调用后的那一段工具结果，按调用在 assistant 里的顺序排列。
 *
 * 并行执行时结果按完成先后写入历史，顺序会随耗时变化。有的 Provider 按位置把结果
 * 对应到调用，顺序不稳定也会让前缀缓存失效。只在这一段结果都能对应到该 assistant 的
 * 调用时才重排，排序稳定；其余情况原样保留，交给上游的配对校验处理。
 */
export function orderToolResultsByCallInPlace(ordered: CanonicalInferenceMessage[]): void {
  // 只修改本次投影新建的数组。没有连续两条工具结果就不可能发生重排。
  for (let index = 0; index < ordered.length; index += 1) {
    const assistant = ordered[index];
    if (assistant.role !== 'assistant' || assistant.parts.length < 2) continue;
    let end = index + 1;
    while (end < ordered.length && ordered[end].role === 'tool') end += 1;
    if (end - index <= 2) continue;

    const callOrder = new Map<string, number>();
    for (const part of assistant.parts) {
      if (part.type === 'tool_call' && !callOrder.has(part.call.id)) {
        callOrder.set(part.call.id, callOrder.size);
      }
    }
    if (callOrder.size < 2) continue;
    const results: { message: CanonicalInferenceMessage; rank: number }[] = [];
    for (let i = index + 1; i < end; i += 1) {
      const message = ordered[i];
      const rank = message.role === 'tool' ? callOrder.get(message.tool_call_id) : undefined;
      if (rank === undefined) break;
      results.push({ message, rank });
    }
    // 整段配对成功后才写回。稳定排序保留同一调用的多条结果在历史中的相对顺序。
    if (results.length === end - index - 1) {
      results.sort((left, right) => left.rank - right.rank);
      for (let i = 0; i < results.length; i += 1) ordered[index + 1 + i] = results[i].message;
    }
    index = end - 1;
  }
}
