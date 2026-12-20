import { describe, expect, it } from 'vitest';
import type { LlmCallOptions, ResolvedLlmInputMessage } from '../../../../ports';
import { buildCanonicalInferenceRequest } from './buildCanonicalInferenceRequest';

describe('buildCanonicalInferenceRequest', () => {
  it('为上下文压缩保留原消息前缀、终端 Reminder、有序工具、none 与稳定前缀断点', () => {
    const messages: ResolvedLlmInputMessage[] = [
      { role: 'system', content: 'ROOT_SYSTEM' },
      { role: 'system', content: 'HISTORY_SUMMARY' },
      { role: 'user', content: 'CURRENT_GOAL' },
      { role: 'user', content: '<system-reminder>\nCONTEXT_COMPACTION\n</system-reminder>' },
    ];
    const options: LlmCallOptions = {
      tools: [
        {
          name: 'read_file',
          description: '读取文件',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string', description: '文件路径' } },
            required: ['path'],
            additionalProperties: false,
          },
        },
        {
          name: 'write_file',
          description: '写入文件',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '文件路径' },
              content: { type: 'string', description: '文件内容' },
            },
            required: ['path', 'content'],
            additionalProperties: false,
          },
        },
      ],
      tool_choice: 'none',
      cache_policy: {
        breakpoints: [
          { anchor: 'end_of_system_prompt', message_index: 0 },
          { anchor: 'end_of_history_summary', message_index: 1 },
        ],
      },
      max_tokens: 8_192,
    };

    const request = buildCanonicalInferenceRequest({
      model_id: 'model-1',
      messages,
      options,
      trace_id: 'trace-1',
      attempt_id: 'attempt-1',
    });

    expect(request.messages).toEqual([
      { role: 'system', content: 'ROOT_SYSTEM' },
      { role: 'system', content: 'HISTORY_SUMMARY' },
      {
        role: 'user',
        content: [{ type: 'text', text: 'CURRENT_GOAL' }],
      },
      {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>\nCONTEXT_COMPACTION\n</system-reminder>' }],
      },
    ]);
    expect(request.tools.map(tool => tool.name)).toEqual(['read_file', 'write_file']);
    expect(request.tool_choice).toBe('none');
    expect(request.cache_policy).toEqual(options.cache_policy);
    expect(request.sampling.max_output_tokens).toBe(8_192);
  });

  it('并行执行按完成先后写入的工具结果，发给模型时按调用顺序排列', () => {
    const toolCall = (id: string) => ({ id, type: 'function', function: { name: 'search', arguments: '{}' } });
    const tool = (id: string) => ({ role: 'tool' as const, tool_call_id: id, content: `result ${id}` });
    const messages: ResolvedLlmInputMessage[] = [
      { role: 'user', content: 'compare' },
      { role: 'assistant', content: '', tool_calls: [toolCall('a'), toolCall('b'), toolCall('c')] },
      tool('c'), tool('a'), tool('b'),
      { role: 'user', content: 'next' },
    ];
    const request = buildCanonicalInferenceRequest({ model_id: 'model-1', messages, options: {} });
    expect(request.messages.map(message => (message.role === 'tool' ? message.tool_call_id : message.role)))
      .toEqual(['user', 'assistant', 'a', 'b', 'c', 'user']);
  });

  it('回放按正文中的调用顺序稳定整理带图结果，未配对段和输入历史保持原序', () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const toolCall = (id: string) => ({ id, type: 'function', function: { name: 'read', arguments: '{}' } });
    const call: ResolvedLlmInputMessage = {
      role: 'assistant', content: '', tool_calls: [toolCall('a'), toolCall('b')],
      assistant_replay_parts: [
        { type: 'tool_call', tool_call_id: 'b' },
        { type: 'text', text: '继续' },
        { type: 'tool_call', tool_call_id: 'a' },
      ],
    };
    const messages: ResolvedLlmInputMessage[] = [
      { role: 'assistant', content: '正文' },
      call,
      { role: 'tool', tool_call_id: 'a', content: '第一段' },
      { role: 'tool', tool_call_id: 'b', content: '图', attachments: [{
        id: 'attachment', resourceId: 'image', placement: 'tool_result_image',
        mediaType: 'image/png', width: 1, height: 1, byteLength: bytes.length, bytes,
      }] },
      { role: 'tool', tool_call_id: 'a', content: '第二段' },
      { role: 'user', content: '下一轮' },
      call,
      { role: 'tool', tool_call_id: 'a', content: 'A' },
      { role: 'tool', tool_call_id: 'unknown', content: '未配对' },
      { role: 'tool', tool_call_id: 'b', content: 'B' },
    ];
    const original = structuredClone(messages);
    const { messages: output } = buildCanonicalInferenceRequest({ model_id: 'm', messages, options: {} });
    expect(messages).toEqual(original);
    expect(output[0]).toEqual({ role: 'assistant', parts: [{ type: 'text', text: '正文' }] });
    expect(output.filter(m => m.role === 'tool').map(m => m.content[0])).toEqual(
      ['图', '第一段', '第二段', 'A', '未配对', 'B'].map(text => ({ type: 'text', text })),
    );
    expect(output[2]).toMatchObject({
      role: 'tool', tool_call_id: 'b', content: [{ type: 'text' }, { type: 'image', bytes }],
    });
  });
});
