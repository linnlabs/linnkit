import { describe, expect, it } from 'vitest';
import { AiMessage, type ContextCompactionCandidate } from '../../../../../contracts';
import { AgentContextManager } from '../AgentContextManager';
import {
  AgentCoreContextProvider,
  AgentWorkingMemoryProvider,
  ContextProviderRegistry,
  type MessageProcessingState,
  type ProviderContext,
} from '../providers';

function message(
  id: string,
  role: AiMessage['role'],
  type: AiMessage['type'],
  content: string,
  timestamp: number
): AiMessage {
  return AiMessage.parse({ id, role, type, content, timestamp });
}

function createManagerWithWorkingMemory(): AgentContextManager {
  const registry = new ContextProviderRegistry();
  registry.register(new AgentCoreContextProvider());
  registry.register(
    new AgentWorkingMemoryProvider({
      WORKING_MEMORY_BUDGET_PERCENTAGE: 1,
      MIN_TOOL_INTERACTIONS_TO_KEEP: 1,
    })
  );
  return new AgentContextManager({
    debugMode: false,
    providerRegistry: registry,
    tokenizer: {
      estimateText: text => text.length,
      estimateMessage: msg => msg.content?.length ?? 0,
    },
  });
}

describe('Agent 上下文的决策与计划', () => {
  it('追加问答后各轮独立选择，复用各自的逐条计量且不改变账本与追踪', async () => {
    const manager = createManagerWithWorkingMemory();
    const request = { promptKey: 'default', query: 'question' };
    const history = [
      message('a', 'user', 'user_input', 'first', 1),
      message('b', 'assistant', 'final_answer', 'reply', 2),
      message('c', 'user', 'user_input', 'question', 3),
    ];
    const selectors: Array<() => ContextCompactionCandidate | undefined> = [];
    const inputs = [history, [...history,
      message('d', 'assistant', 'final_answer', 'follow up', 4),
      message('e', 'user', 'user_input', 'latest', 5)]];
    const expected: Array<ContextCompactionCandidate | undefined> = [];
    for (const messages of inputs) {
      const policy = { enabled: true };
      const eager = await manager.buildContextFromPreprocessedMessages(request, messages, 1000, { policy });
      const deferred = await manager.buildContextFromPreprocessedMessages(request, messages, 1000, {
        policy, deferContextCompaction: select => selectors.push(select),
      });
      expect(eager.contextCompactionCandidate).toBeDefined();
      expected.push(eager.contextCompactionCandidate);
      expect(deferred.contextCompactionCandidate).toBeUndefined();
      expect(deferred.tokenComponents).toEqual(eager.tokenComponents);
      expect(deferred.contextTrace?.tokenComponents).toEqual(eager.contextTrace?.tokenComponents);
    }
    expect(selectors.map(select => select())).toEqual(expected);
  });

  it('内置策略关闭追踪仍逐条校准，扩展策略可改写自己的决策明细', async () => {
    const registry = new ContextProviderRegistry();
    registry.register(new AgentCoreContextProvider());
    registry.register(new AgentWorkingMemoryProvider());
    const manager = new AgentContextManager({
      providerRegistry: registry,
      tokenizer: {
        estimateText: text => text.length,
        estimateMessage: msg => msg.content?.length ?? 0,
      },
    });
    const messages = [
      message('old', 'user', 'user_input', 'hello', 1),
      message('latest', 'user', 'user_input', 'world', 2),
    ];
    const request = { promptKey: 'default', query: 'world' };
    const ordinary = await manager.buildContextFromPreprocessedMessages(request, messages, 1000);
    const traced = await manager.buildContextFromPreprocessedMessages(request, messages, 1000, {
      policy: { enabled: true },
    });
    expect(ordinary.tokenComponents).toEqual(traced.tokenComponents);
    expect(ordinary.tokenUsage).toEqual(traced.tokenUsage);
    expect(traced.contextTrace?.events).toContainEqual(expect.objectContaining({
      kind: 'message-decision', messageId: 'old',
      tokenCalibration: expect.objectContaining({ localEstimateTokens: 5 }),
    }));

    class CustomWorkingMemory extends AgentWorkingMemoryProvider {
      override async provide(states: MessageProcessingState[], budget: number, context: ProviderContext) {
        const first = states[0].tokenCalibration;
        const last = states[1].tokenCalibration;
        expect(first?.localEstimateTokens).toBe(5);
        expect(last?.localEstimateTokens).toBe(5);
        expect(first).not.toBe(last);
        states[0].overrideContent = 'shorter?';
        return super.provide(states, budget, context);
      }
    }
    registry.register(new CustomWorkingMemory());
    const changed = await manager.buildContextFromPreprocessedMessages(request, messages, 1000);
    expect(changed.messages[0].content).toBe('shorter?');
    expect(changed.tokenUsage.used).toBe(13);
    expect(messages[0].content).toBe('hello');
  });
});
