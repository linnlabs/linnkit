import { describe, expect, it, vi } from 'vitest';
import { ToolCallIdSchema } from '../../../contracts';
import {
  createPendingNotificationQueue,
  createPendingUserInputQueue,
  createRuntimeEventRecorder,
  createScriptedToolRuntime,
} from '../../../testkit';
import { MemoryCheckpointer } from '../checkpointer/memoryCheckpointer';
import { GraphExecutor } from '../engine';
import { ToolNode } from '../nodes/toolNode';
import type { EngineLocalState, EngineState } from '../types';

function fixture() {
  const checkpointer = new MemoryCheckpointer();
  const graph = new GraphExecutor(checkpointer);
  const recorder = createRuntimeEventRecorder();
  const queue = createPendingUserInputQueue();
  const id = queue.submit('只看今年的');
  const tools = createScriptedToolRuntime({ search: () => 'done' });
  const order: string[] = [];
  graph.registerNode(new ToolNode({
    toolRuntime: tools,
    observationPreview: { truncateObservation: async ({ text }) => ({ truncated: false, preview: text }) },
  }));
  graph.registerNode({
    id: 'llm',
    async run(state) {
      order.push('model');
      expect(state.local?.history?.at(-1)).toMatchObject({ id, type: 'user_input', delivery: 'mid_run' });
      return { kind: 'yield' };
    },
  });

  const confirm = queue.port.confirm;
  const receipt = vi.spyOn(queue.port, 'confirm').mockImplementation(ids => {
    order.push('confirm');
    return confirm(ids);
  });
  const release = vi.spyOn(queue.port, 'release');
  const local: EngineLocalState = {
    conversationId: 'conversation', turnId: 'turn', toolContext: {}, runtimeEventSink: recorder.sink,
    pendingUserInputPort: queue.port,
    pendingToolCalls: [{
      id: ToolCallIdSchema.parse('call'), type: 'function', function: { name: 'search', arguments: '{}' },
    }],
  };
  return {
    checkpointer, queue, id, order, receipt, release, tools, local,
    start: () => graph.startSession('run', local, 'tool').finally(() => recorder.close()),
  };
}

describe('普通 Checkpointer 的工具批次送达', () => {
  it('包含插话的断点写入成功后才确认，随后模型收到同一条插话', async () => {
    const f = fixture();
    const save = f.checkpointer.save.bind(f.checkpointer);
    const snapshots: EngineState[] = [];
    vi.spyOn(f.checkpointer, 'save').mockImplementation(async (key, state) => {
      await save(key, state);
      snapshots.push(state);
      if (state.local?.history?.some(event => event.id === f.id)) f.order.push('saved');
    });

    const result = await f.start();

    // 启动、路由、模型结束各保存一次，不能靠多写一份断点提前确认。
    expect(f.order).toEqual(['saved', 'confirm', 'model', 'saved']);
    expect(snapshots.map(state => state.revision)).toEqual([1, 2, 3]);
    expect(snapshots[1].local?.history?.slice(-2)).toMatchObject([
      { type: 'tool_output' }, { id: f.id, type: 'user_input', delivery: 'mid_run' },
    ]);
    expect(snapshots[1].local).not.toHaveProperty('pendingUserInputPort');
    expect(result.events.filter(event => event.id === f.id)).toHaveLength(1);
    expect(f.queue.delivered()).toMatchObject([{ id: f.id }]);
    expect(f.release).not.toHaveBeenCalled();
  });

  it('写入插话失败时保留旧断点并按原 ID 归还，不确认也不调用模型', async () => {
    const f = fixture();
    const save = f.checkpointer.save.bind(f.checkpointer);
    vi.spyOn(f.checkpointer, 'save').mockImplementation(async (key, state) => {
      if (state.local?.history?.some(event => event.id === f.id)) throw new Error('disk full');
      await save(key, state);
    });

    await expect(f.start()).rejects.toThrow('disk full');
    expect(f.receipt).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledExactlyOnceWith([f.id]);
    expect(f.queue.pending()).toMatchObject([{ id: f.id }]);
    expect(f.order).not.toContain('model');
    expect(await f.checkpointer.load('run')).toMatchObject({ revision: 1, nodeId: 'tool' });
  });

  it('落盘后确认失败时不归还，Host 能按原 ID 对账', async () => {
    const f = fixture();
    f.receipt.mockRejectedValueOnce(new Error('missing receipt'));

    await expect(f.start()).rejects.toThrow('missing receipt');
    expect(f.release).not.toHaveBeenCalled();
    expect(f.queue.claimed()).toMatchObject([{ id: f.id }]);
    const saved = await f.checkpointer.load('run');
    expect(saved?.local?.history?.at(-1)).toMatchObject({ id: f.id, delivery: 'mid_run' });
  });

  it('异步取用插话期间取消，归还尚未发布的条目', async () => {
    const f = fixture();
    const controller = new AbortController();
    f.local.signal = controller.signal;
    const claim = f.queue.port.claim;
    vi.spyOn(f.queue.port, 'claim').mockImplementation(async () => {
      const inputs = await claim();
      controller.abort();
      return inputs;
    });

    await expect(f.start()).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.receipt).not.toHaveBeenCalled();
    expect(f.queue.pending()).toMatchObject([{ id: f.id }]);
    expect((await f.checkpointer.load('run'))?.local?.history ?? []).not.toContainEqual(
      expect.objectContaining({ id: f.id }),
    );
  });

  it('中途通知仍要求执行断点端口，在执行工具和取用任一队列前拒绝', async () => {
    const f = fixture();
    const notifications = createPendingNotificationQueue();
    notifications.submit({ kind: 'access', content: 'changed' });
    f.local.pendingNotificationPort = notifications.port;

    await expect(f.start()).rejects.toThrow(/ExecutionCheckpointPort/);
    expect(f.tools.executions).toHaveLength(0);
    expect(notifications.pending()).toHaveLength(1);
    expect(f.queue.pending()).toHaveLength(1);
  });
});
