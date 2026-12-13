import { describe, expect, it } from 'vitest';
import { createThoughtEvent, createUserInputEvent } from '../../../contracts';
import { createPendingUserInputQueue, createRuntimeEventRecorder } from '../../../testkit';
import { MemoryCheckpointer } from '../checkpointer/memoryCheckpointer';
import { GraphExecutor } from '../engine';
import type { EngineLocalState } from '../types';

describe('同一执行器再次运行同一断点', () => {
  it.each(['startSession', 'prime', 'resumeSession'])(
    '%s 后再次进入时沿用已提交的历史、回答和字段删除，只复用运行能力',
    async entry => {
      const checkpointer = new MemoryCheckpointer();
      const graph = new GraphExecutor(checkpointer);
      const input = createUserInputEvent('input', 'conversation', 'turn', '继续');
      const thought = createThoughtEvent('thought', 'conversation', 'turn', '已有结果', { is_complete: true });
      const recorder = createRuntimeEventRecorder();
      const local: EngineLocalState = {
        history: [input], finalAnswer: 'original', pendingInteractionSpec: { id: 'question' },
        runtimeEventSink: recorder.sink, toolContext: {}, signal: new AbortController().signal,
        pendingUserInputPort: createPendingUserInputQueue().port,
      };
      const visits: EngineLocalState[] = [];
      graph.registerNode({
        id: 'llm',
        async run(state) {
          const current = state.local ?? {};
          visits.push(current);
          if (visits.length === 1) {
            state.local = { ...current, history: [...(current.history ?? []), thought], finalAnswer: 'saved' };
            delete state.local.pendingInteractionSpec;
          }
          return { kind: 'yield' };
        },
      });

      try {
        if (entry === 'prime') {
          await graph.prime('run', local, 'llm');
          await graph.runUntilYield('run');
        } else if (entry === 'resumeSession') {
          await checkpointer.save('run', { nodeId: 'wait_user', revision: 4, local: {} });
          await graph.resumeSession('run', { expectedRevision: 4, localPatch: local });
        } else {
          await graph.startSession('run', local, 'llm');
        }
        const saved = { history: [input, thought], finalAnswer: 'saved' };
        expect((await checkpointer.load('run'))?.local).toMatchObject(saved);

        await graph.runUntilYield('run');

        expect(visits[1]).toMatchObject(saved);
        expect(visits[1]).not.toHaveProperty('pendingInteractionSpec');
        const persisted = (await checkpointer.load('run'))?.local;
        expect(persisted).toMatchObject(saved);
        expect(persisted).not.toHaveProperty('pendingInteractionSpec');
        for (const key of ['runtimeEventSink', 'toolContext', 'signal', 'pendingUserInputPort']) {
          expect(visits[1][key]).toBe(local[key]);
          expect(persisted).not.toHaveProperty(key);
        }
      } finally {
        recorder.close();
      }
    },
  );

  it('prime 后先用 setNode 推进断点时，首次运行就读取新版本', async () => {
    const graph = new GraphExecutor(new MemoryCheckpointer());
    const memory = {};
    graph.registerNode({
      id: 'llm',
      async run(state) {
        expect(state.local?.memory).toBe(memory);
        return { kind: 'yield' };
      },
    });
    await graph.prime('run', { memory, finalAnswer: 'original' });
    await graph.setNode('run', 'llm', { finalAnswer: 'updated' });
    const result = await graph.runUntilYield('run');
    expect(result.checkpoint.local?.finalAnswer).toBe('updated');
  });
});
