import { describe, expect, it, vi } from 'vitest';
import {
  defineContextPolicy,
  RunIdSchema,
  ToolCallIdSchema,
  type AiMessage,
  type RuntimeEvent,
  type RuntimeResourceRef,
} from '../../../../../contracts';
import type { LlmImageInputEstimatorPort } from '../../../../../ports';
import {
  countOmittedToolImages,
  guaranteedRetainedToolImageCount,
  resolveToolImageRetention,
} from '../../../../features/tool-image-retention';
import {
  AgentCoreContextProvider,
  AgentWorkingMemoryProvider,
  ContextProviderRegistry,
} from '../../context/providers';
import type { IAgentTask } from '../../tasks/base';
import { ToolManager } from '../../tools/ToolManager';
import { AgentMessageOrchestrator } from '../AgentMessageOrchestrator';

// 场景：文稿类 Agent 逐页渲染后用 read_file 看每一页的渲染图。同一 run 里图片只增不减，
// 不设窗口时整次请求会超过 Provider 的图片/请求体上限并且无法继续（真实事故：67 张、33.9 MB 被拒）。

const RUN_ID = RunIdSchema.parse('run-image-review');

const task: IAgentTask = {
  name: 'tool-image-retention',
  buildMessages: (_request, history) => history,
  processResponse: response => response,
  processStreamChunk: chunk => chunk,
};

const toolManager = new ToolManager({
  getTool: () => undefined,
  getAvailableToolNames: () => ['read_file'],
  validateToolCall: () => ({ success: true }),
});

const estimator: LlmImageInputEstimatorPort = {
  estimateImageInput: vi.fn(() => ({
    estimatedTokens: 100,
    profileId: 'vision-profile',
    estimatorVersion: 'test-v1',
  })),
};

function createOrchestrator(contextPolicy?: ReturnType<typeof defineContextPolicy>): AgentMessageOrchestrator {
  const providerRegistry = new ContextProviderRegistry();
  providerRegistry.register(new AgentCoreContextProvider());
  providerRegistry.register(new AgentWorkingMemoryProvider());
  return new AgentMessageOrchestrator({
    tokenBudget: { maxTokens: 1_000_000, reservedForResponse: 10 },
    processing: { debugMode: false },
    taskResolver: () => task,
    providerRegistry,
    tokenizer: { estimateText: () => 10, estimateMessage: () => 10 },
    imageInputEstimator: estimator,
    ...(contextPolicy ? { resolveContextPolicy: () => contextPolicy } : {}),
  });
}

function image(name: string, index: number): RuntimeResourceRef {
  return {
    id: `attachment-${name}`,
    kind: 'image',
    resourceId: `asset-${name}`,
    mediaType: 'image/jpeg',
    byteLength: 400_000,
    width: 1920,
    height: 1080,
    sha256: index.toString(16).padStart(64, '0'),
    fileName: `${name}.jpg`,
  };
}

const base = {
  conversation_id: 'conversation-review', turn_id: 'turn-review', version: 1, run_id: RUN_ID,
} satisfies Pick<RuntimeEvent, 'conversation_id' | 'turn_id' | 'version' | 'run_id'>;

function userInputWithImage(): RuntimeEvent {
  return {
    ...base,
    id: 'user',
    type: 'user_input',
    timestamp: 1,
    content: '按这张参考图重做整份文稿，并逐页检查。',
    source: 'user',
    attachments: [image('reference', 999)],
  };
}

/** 一次模型调用读若干页渲染图：一条 tool_call_decision 加每页一条带图的 tool_output。 */
function readPages(round: number, pages: readonly number[]): RuntimeEvent[] {
  const calls = pages.map(page => ({
    id: ToolCallIdSchema.parse(`round-${round}-page-${page}`),
    type: 'function' as const,
    function: { name: 'read_file', arguments: JSON.stringify({ locator: `conversation:/renders/slide-${page}.jpg` }) },
  }));
  return [
    {
      ...base,
      id: `decision-${round}`,
      type: 'tool_call_decision',
      timestamp: round * 1000 + 2,
      tool_name: 'read_file',
      tool_call_id: calls[0]!.id,
      phase: 'start',
      status: 'loading',
      payload: { tool_calls: calls },
    },
    ...calls.map((call, item): RuntimeEvent => ({
      ...base,
      id: `output-${round}-${pages[item]}`,
      type: 'tool_output',
      timestamp: round * 1000 + item + 3,
      tool_name: 'read_file',
      tool_call_id: call.id,
      status: 'success',
      observation: `已读取 slide-${pages[item]}.jpg`,
      data: { locator: `conversation:/renders/slide-${pages[item]}.jpg` },
      attachments: [image(`slide-${pages[item]}`, pages[item]!)],
    })),
  ];
}

/** 逐页读图：每次模型调用只读一页，共 pageCount 页。 */
function readOneByOne(pageCount: number): RuntimeEvent[] {
  return Array.from({ length: pageCount }, (_, page) => readPages(page + 1, [page + 1])).flat();
}

function toolImageNames(messages: readonly AiMessage[]): string[] {
  return messages.flatMap(message => (
    message.role === 'tool' && message.type === 'tool_output'
      ? (message.attachments ?? []).map(ref => ref.fileName ?? ref.id)
      : []
  ));
}

function toolContent(messages: readonly AiMessage[], page: number): string {
  const message = messages.find(candidate => (
    candidate.role === 'tool' && candidate.content.startsWith(`已读取 slide-${page}.jpg`)
  ));
  if (!message) throw new Error(`missing tool output for slide ${page}`);
  return message.content;
}

async function build(history: RuntimeEvent[], policy?: ReturnType<typeof defineContextPolicy>) {
  return createOrchestrator(policy).processAgentConversation(
    { promptKey: 'default', query: '继续检查。' },
    history,
    toolManager,
  );
}

describe('工具图片保留窗口：连续读图的 run 不再让请求无限变大', () => {
  it('逐页读了 40 张渲染图：请求里只带最近 24 张，最早 16 张换成说明，用户的参考图不动，存档历史不变', async () => {
    const history = [userInputWithImage(), ...readOneByOne(40)];
    const snapshot = structuredClone(history);

    const result = await build(history);

    const kept = toolImageNames(result.messages);
    expect(kept).toEqual(Array.from({ length: 24 }, (_, index) => `slide-${index + 17}.jpg`));
    // 被移出的结果留着原文，并说明哪张图不在了、要看就再读一次。
    expect(toolContent(result.messages, 1)).toContain('An earlier image from this tool result is no longer attached');
    expect(toolContent(result.messages, 1)).toContain('slide-1.jpg');
    expect(toolContent(result.messages, 17)).toBe('已读取 slide-17.jpg');
    const user = result.messages.find(message => message.type === 'user_input');
    expect(user?.role === 'user' && user.type === 'user_input' ? user.attachments : undefined)
      .toEqual([image('reference', 999)]);
    // 交给 route preflight 的图片清单与真正发出的图片一致：24 张工具图 + 1 张用户图。
    expect(result.contextBuildResult.imageInputAdmissionEvidence?.attachments).toHaveLength(25);
    expect(history).toEqual(snapshot);
  });

  it('移出成块前进：之后连读 8 页，前 24 张一直不在、保留的始终是最新的，请求前缀只在边界上变一次', async () => {
    const retention = resolveToolImageRetention(undefined);
    const omittedByCall: string[][] = [];
    for (let pages = 41; pages <= 48; pages += 1) {
      const result = await build([userInputWithImage(), ...readOneByOne(pages)]);
      const kept = toolImageNames(result.messages);
      expect(kept.at(-1)).toBe(`slide-${pages}.jpg`);
      expect(kept.length).toBeGreaterThanOrEqual(guaranteedRetainedToolImageCount(retention));
      expect(kept.length).toBeLessThanOrEqual(retention.keepLatest);
      omittedByCall.push(
        Array.from({ length: pages }, (_, index) => `slide-${index + 1}.jpg`).filter(name => !kept.includes(name)),
      );
    }
    // 41 张时边界前进到 24 张；到 48 张都不再变，这 8 次调用的请求前缀相同。
    expect(new Set(omittedByCall.map(names => names.join(','))).size).toBe(1);
    expect(omittedByCall[0]).toHaveLength(countOmittedToolImages(41, retention));
  });

  it('模型刚一次读回的整批新图全部保留，即使这一批本身超过窗口；更早的图照常移出', async () => {
    const thirty = Array.from({ length: 30 }, (_, index) => index + 11);
    const history = [userInputWithImage(), ...readOneByOne(10), ...readPages(99, thirty)];

    const result = await build(history);

    expect(toolImageNames(result.messages)).toEqual(thirty.map(page => `slide-${page}.jpg`));
    expect(toolContent(result.messages, 10)).toContain('no longer attached');
  });

  it('Agent 可以按自己的读图量改窗口：最近 6 张、一次移出 3 张', async () => {
    const policy = defineContextPolicy({ toolOutput: { imageRetention: { keepLatest: 6, removalStep: 3 } } });

    const result = await build([userInputWithImage(), ...readOneByOne(10)], policy);

    // 10 张超出 4 张，向上取整成两块共 6 张，保留最近 4 张。
    expect(toolImageNames(result.messages)).toEqual(['slide-7.jpg', 'slide-8.jpg', 'slide-9.jpg', 'slide-10.jpg']);
  });

  it('窗口配置自相矛盾时在定义 Agent 时就报错', () => {
    expect(() => defineContextPolicy({ toolOutput: { imageRetention: { keepLatest: 4, removalStep: 5 } } }))
      .toThrow(/removalStep must not exceed keepLatest/);
  });
});
