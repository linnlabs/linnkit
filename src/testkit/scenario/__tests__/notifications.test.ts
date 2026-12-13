import { describe, expect, it, vi } from 'vitest';
import { parseRoutedRuntimeEvent, runtimeEventToSSEEvent, validateSSEEvent, type RuntimeEvent } from '../../../contracts';
import { agentContext, createFenceRegistry, formatAgentLlmMessages } from '../../../context-manager';
import { AgentMessageOrchestrator } from '../../../context-manager/profiles/agent/orchestration/AgentMessageOrchestrator';
import {
  AgentCoreContextProvider, AgentWorkingMemoryProvider, ContextProviderRegistry,
} from '../../../context-manager/profiles/agent/context/providers';
import { BaseAgentTask } from '../../../context-manager/profiles/agent/tasks/BaseAgentTask';
import { ToolManager } from '../../../context-manager/profiles/agent/tools/ToolManager';
import { convertAiMessageToEvent } from '../../../context-manager/profiles/agent/utils/eventConverter';
import { describeRuntimeEventLifecycle, eventMapper, projectRuntimeEventToAiMessage } from '../../../runtime-kernel/events';
import { parseEngineCheckpoint, type GraphExecutorContextBuilder } from '../../../runtime-kernel';
import { createGraphScenario, type ScriptedLlmCall } from '../../index';

const kind = 'access-change';
const fenceRegistry = createFenceRegistry([
  {
    kind, llmRole: 'user', placement: 'after-current-user', lifetime: 'persisted',
    formatter: (content, attrs) => `<access scope="${attrs.scope}">${content}</access>`,
  },
  {
    kind: 'view', llmRole: 'user', placement: 'before-current-user', lifetime: 'turn-only',
    formatter: content => `<view>${content}</view>`,
  },
]);

const initial = { notificationId: 'start-notice', kind, content: 'read only', attrs: { scope: 'A' } };
const changed = { id: 'later-notice', kind, content: 'expired', attrs: { scope: 'B' } };
const startText = '<system-notification source="host">\n<access scope="A">read only</access>\n</system-notification>';
const changedText = '<system-notification source="host">\n<access scope="B">expired</access>\n</system-notification>';
const lookup = { toolCalls: [{ name: 'lookup' }] };
const done = { contentChunks: ['done'] };

class Task extends BaseAgentTask {
  readonly name = 'notification-test';
  protected getSystemPrompt() { return 'Use the available tools.'; }
}

// 经过真实组装、过期清理与工作记忆，能发现仅对事件数组做断言看不到的合并、重排与丢失。
function contextBuilder(): GraphExecutorContextBuilder {
  const providerRegistry = new ContextProviderRegistry();
  providerRegistry.register(new AgentCoreContextProvider());
  providerRegistry.register(new AgentWorkingMemoryProvider());
  const task = new Task({ fenceRegistry });
  const tools = new ToolManager({
    getTool: () => undefined,
    getAvailableToolNames: () => ['lookup'],
    validateToolCall: () => ({ success: true }),
  });
  const orchestrator = new AgentMessageOrchestrator({
    providerRegistry, fenceRegistry, taskResolver: () => task,
    tokenBudget: { maxTokens: 32_000, reservedForResponse: 1000 }, processing: { debugMode: false },
  });
  return {
    async build({ request, history }) {
      const result = await orchestrator.processAgentConversation(request, history, tools);
      return { llmMessages: formatAgentLlmMessages(result.messages, { fenceRegistry }) };
    },
  };
}

function userTexts(call: ScriptedLlmCall): string[] {
  return call.messages.flatMap(message => message.role === 'user'
    ? [message.content.map(block => block.type === 'text' ? block.text : '').join('')] : []);
}

function notices(events: readonly RuntimeEvent[]) {
  return events.filter(event => event.type === 'context_injection');
}

describe('Graph 持久 Host 通知', () => {
  it('起点与批次收口共用一种围栏，只发布一次，按工具结果、通知、插话的顺序进入每次模型调用', async () => {
    const commits: string[][] = [];
    const scenario = createGraphScenario({
      fenceRegistry, contextBuilder: contextBuilder(),
      model: [{ toolCalls: [{ name: 'lookup' }, { name: 'lookup' }] }, lookup, done],
      tools: {
        lookup: ({ count }) => {
          if (count === 1) {
            scenario.steer('continue carefully', { id: 'steer' });
            scenario.notify(changed);
            // 同一条起点通知被投进中途的队列，不能重复发布，也不能改变首次送达时点。
            scenario.notify({ ...initial, id: initial.notificationId });
            return { observation: changedText, data: { type: 'context_injection', source: 'host' } };
          }
          return `result ${count}`;
        },
      },
      beforeCheckpointWrite({ events }) {
        if (events.some(event => event.id === 'later-notice')) {
          // 写入完成前，通知与插话都必须仍由各自的 Host 队列持有。
          expect(scenario.notifications.claimed().map(item => item.id)).toEqual(['later-notice', 'start-notice']);
          expect(scenario.steering.claimed().map(item => item.id)).toEqual(['steer']);
        }
        if (notices(events).length) commits.push(events.map(event => event.id));
      },
    });
    const run = await scenario.start({
      query: 'inspect', runId: 'first',
      request: { currentUserEventId: 'user_first', fences: [initial, { kind: 'view', content: 'here' }, initial] },
    });
    expect(run).toMatchObject({ status: 'yielded', undeliveredNotifications: [], undeliveredSteers: [] });
    const history = await scenario.history();
    const delivered = notices(history);
    expect(delivered.map(event => [event.id, event.delivery])).toEqual([
      ['start-notice', 'run_start'], ['later-notice', 'mid_run'],
    ]);
    expect(notices(scenario.live)).toEqual(delivered);
    expect(commits).toEqual([
      ['user_first', 'start-notice'],
      [history.filter(e => e.type === 'tool_output')[1].id, 'later-notice', 'steer'],
    ]);
    expect(scenario.notifications.delivered().map(item => item.id)).toEqual(['later-notice', 'start-notice']);
    expect(scenario.steering.delivered().map(item => item.id)).toEqual(['steer']);
    const calls = scenario.modelCalls();
    expect(calls).toHaveLength(3);
    const request = '<view>here</view>\n\n<user_request>\ninspect\n</user_request>';
    expect(userTexts(calls[0])).toEqual([request, startText]);
    for (const call of calls.slice(1)) {
      expect(userTexts(call)).toEqual([request, startText, changedText, 'continue carefully']);
    }
    // 工具能复制字面标签，但没有产生独立的 Host 消息或送达回执。
    expect(calls[1].messages.slice(-4)).toMatchObject([
      { role: 'tool', content: [{ type: 'text', text: changedText }] },
      { role: 'tool', content: [{ type: 'text', text: 'result 2' }] },
      { role: 'user', content: [{ type: 'text', text: changedText }] },
      { role: 'user', content: [{ type: 'text', text: 'continue carefully' }] },
    ]);
    for (const event of delivered) {
      expect(describeRuntimeEventLifecycle(event)).toEqual({
        uiProjectionKind: 'context_injection', persist: true, replayToUi: true,
        enterAgentContext: true, realtimeChannel: 'event_bus_sse',
      });
      const parsed = validateSSEEvent(runtimeEventToSSEEvent(event));
      expect(parsed).toMatchObject({ success: true, data: { id: event.id, run_id: 'first', delivery: event.delivery } });
      const projected = projectRuntimeEventToAiMessage(event);
      if (!projected) throw new Error('Missing notification');
      expect(projected.metadata?.hostNotification).toEqual({ source: 'host', delivery: event.delivery });
      expect(convertAiMessageToEvent(projected, event)).toMatchObject({
        type: event.type, id: event.id, source: 'host', delivery: event.delivery, attrs: event.attrs,
      });
    }
    const saved = await scenario.checkpoint();
    expect(saved?.local?.request?.fences).toEqual([{ kind: 'view', content: 'here' }]);
    expect(saved?.local).not.toHaveProperty('pendingNotificationPort');
    expect(saved?.local).not.toHaveProperty('notificationFenceRegistry');
    expect(notices(saved?.local?.history ?? [])).toEqual(delivered);
    await scenario.assertInvariants();

    // 有些 Host 会保留入站的原始请求。回放时也只能看到同一条通知。
    const rebuilt = await contextBuilder().build({
      request: {
        query: 'inspect', currentUserEventId: 'user_first', promptKey: 'agent',
        fences: [initial, { kind: 'view', content: 'here' }],
      },
      history, modelId: 'scripted-model', toolDefinitionTokens: 0,
    });
    expect(rebuilt.llmMessages.filter(message => message.role === 'user').map(message => message.content))
      .toEqual(userTexts(calls[2]));

    const reloaded = createGraphScenario({
      fenceRegistry, contextBuilder: contextBuilder(), model: [done],
      history: history.map(event => parseRoutedRuntimeEvent(JSON.parse(JSON.stringify(event)))),
    });
    const replay = await reloaded.start({ query: 'again', runId: 'next', request: { currentUserEventId: 'user_next' } });
    expect(replay.status).toBe('yielded');
    expect(userTexts(reloaded.modelCalls()[0])).toEqual(['inspect', startText, changedText, 'continue carefully', 'again']);
    expect(notices(reloaded.live)).toEqual([]);
    const memory = new agentContext.ConversationSession('');
    eventMapper.rebuildMemory(history, memory);
    const restored = agentContext.ConversationSession.deserialize(memory.serialize());
    expect(restored.getRecentUserMessages(5).map(message => message.type)).toEqual(['user_input', 'user_steer']);
    expect(restored.getHistory().filter(message => message.type === 'context_injection'))
      .toEqual(delivered.map(projectRuntimeEventToAiMessage));
  });

  it('并行结果全部返回才按队列顺序交付，正文相同的不同 id 都保留', async () => {
    const scenario = createGraphScenario({
      fenceRegistry, model: [{ toolCalls: [{ name: 'lookup' }, { name: 'lookup' }] }, done],
      tools: { lookup: { parallel: true, run: ({ count }) => {
        scenario.notify({ ...changed, id: `n${count}` });
        return `result ${count}`;
      } } },
    });
    const claim = vi.spyOn(scenario.notifications.port, 'claim');
    expect((await scenario.start('go')).status).toBe('yielded');
    expect(claim).toHaveBeenCalledTimes(1);
    expect(notices(await scenario.history()).map(event => event.id)).toEqual(['n1', 'n2']);
    expect(scenario.modelCalls()[1].messages.slice(-4).map(message => message.role)).toEqual(['tool', 'tool', 'user', 'user']);
    expect(userTexts(scenario.modelCalls()[1])).toEqual(['go', changedText, changedText]);
  });

  it('异步取用通知时收到暂停信号，放回已取条目且不再取插话', async () => {
    const scenario = createGraphScenario({ fenceRegistry, model: [lookup], tools: { lookup: () => 'ok' } });
    const take = scenario.notifications.port.claim;
    vi.spyOn(scenario.notifications.port, 'claim').mockImplementation(async () => {
      const items = await take();
      scenario.pause();
      return items;
    });
    const steer = vi.spyOn(scenario.steering.port, 'claim');
    scenario.notify(changed);
    const run = await scenario.start('go');
    expect(run.status).toBe('paused');
    expect(steer).not.toHaveBeenCalled();
    expect(run.undeliveredNotifications).toMatchObject([changed]);
    expect(notices(scenario.live)).toEqual([]);
    await scenario.close();
  });

  it.each(['pause', 'cancel'] as const)('%s 时不取用，Host 可用同一 id 在下次起点送达', async action => {
    const scenario = createGraphScenario({
      fenceRegistry, model: [lookup, done],
      tools: { lookup: () => { scenario.notify(changed); scenario[action](); return 'result'; } },
    });
    const claim = vi.spyOn(scenario.notifications.port, 'claim');
    const stopped = await scenario.start('inspect');
    expect(stopped.status).toBe(action === 'pause' ? 'paused' : 'cancelled');
    expect(claim).not.toHaveBeenCalled();
    expect(notices(scenario.live)).toEqual([]);
    expect(stopped.undeliveredNotifications).toMatchObject([changed]);
    const fences = stopped.undeliveredNotifications.map(({ id, ...item }) => ({ ...item, notificationId: id }));
    expect((await scenario.start({ query: 'again', request: { fences } })).status).toBe('yielded');
    expect(notices(await scenario.history())).toMatchObject([{ id: changed.id, delivery: 'run_start' }]);
    await scenario.close();
  });

  it('上一批暂停后继续时恢复临时能力，已提交的通知不重新发布', async () => {
    const scenario = createGraphScenario({
      fenceRegistry, model: [{ toolCalls: [{ name: 'lookup' }, { name: 'lookup' }] }, done],
      tools: { lookup: ({ count }) => {
        if (count === 1) scenario.pause();
        else scenario.notify(changed);
        return 'ok';
      } },
    });
    expect((await scenario.start({ query: 'go', request: { fences: [initial] } })).status).toBe('paused');
    const saved = await scenario.checkpoint();
    expect(() => parseEngineCheckpoint({ ...saved, local: { ...saved?.local, pendingNotificationPort: {} } }))
      .toThrow(/execution capability/);
    expect((await scenario.continue()).status).toBe('yielded');
    expect(notices(scenario.live).map(event => event.id)).toEqual(['start-notice', 'later-notice']);
    expect(userTexts(scenario.modelCalls()[1])).toEqual(['go', startText, changedText]);
  });

  it('同一次边界提交失败时两队列都归还，断点和持久历史都没有未提交的通知', async () => {
    const scenario = createGraphScenario({
      fenceRegistry, model: [lookup, done],
      tools: { lookup: () => { scenario.notify(changed); scenario.steer('wait'); return 'ok'; } },
      beforeCheckpointWrite({ events }) {
        if (notices(events).length) throw new Error('disk full');
      },
    });
    const run = await scenario.start('go');
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('disk full');
    expect(run.undeliveredNotifications).toMatchObject([changed]);
    expect(run.undeliveredSteers).toMatchObject([{ content: 'wait' }]);
    expect(scenario.notifications.delivered()).toEqual([]);
    expect(notices(await scenario.history())).toEqual([]);
    expect(notices((await scenario.checkpoint())?.local?.history ?? [])).toEqual([]);
  });

  it('提交后确认中断，重载后按原 id 重投只确认已落盘事实', async () => {
    const options = { fenceRegistry, model: [lookup, done], tools: { lookup: () => 'ok' } };
    const first = createGraphScenario(options);
    first.notify(changed);
    vi.spyOn(first.notifications.port, 'confirm').mockRejectedValueOnce(new Error('missing receipt'));
    const failed = await first.start({ query: 'go', runId: 'original' });
    expect(failed.status).toBe('failed');
    expect(String(failed.error)).toContain('missing receipt');
    expect(first.notifications.claimed()).toMatchObject([changed]);
    const history = await first.history();
    expect(notices(history)).toMatchObject([{ id: changed.id, run_id: 'original' }]);

    const retry = createGraphScenario({ ...options, history });
    retry.notify(changed);
    expect((await retry.start('continue')).status).toBe('yielded');
    expect(retry.notifications.delivered()).toMatchObject([changed]);
    expect(notices(retry.live)).toEqual([]);
    expect(notices(await retry.history())).toEqual(notices(history));
    expect(userTexts(retry.modelCalls()[1])).toEqual(['go', changedText, 'continue']);
  });

  it('拒绝未注册和临时的通知围栏，未发布的条目仍归 Host', async () => {
    const scenario = createGraphScenario({
      fenceRegistry, model: [lookup], tools: { lookup: () => 'ok' },
    });
    const start = await scenario.start({ query: 'go', request: { fences: [{ ...initial, kind: 'view' }] } });
    expect(start.status).toBe('failed');
    expect(String(start.error)).toContain('Notification fence');
    scenario.notify(changed);
    scenario.notify({ ...changed, id: 'unknown', kind: 'unknown' });
    const run = await scenario.start('go');
    expect(run.status).toBe('failed');
    expect(run.undeliveredNotifications.map(item => item.id)).toEqual(['later-notice', 'unknown']);
    expect(notices(scenario.live)).toEqual([]);
  });
});
