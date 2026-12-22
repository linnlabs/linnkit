import { describe, expect, it } from 'vitest';
import type { LlmRequestMessage } from '../../../ports';
import { TokenCalculator } from '../../../shared/TokenCalculator';
import { createDefaultTokenizerPort } from '../defaultTokenizerPort';

describe('DefaultTokenizerPort', () => {
  it('matches TokenCalculator message estimation', () => {
    const message: LlmRequestMessage = {
      role: 'assistant',
      content: 'hello',
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'lookup', arguments: '{"q":"hello"}' },
        },
      ],
    };
    const config = {
      avgCharsPerToken: 2,
      toolCallOverhead: 17,
    };

    const tokenizer = createDefaultTokenizerPort(config);

    expect(tokenizer.estimateMessage(message, 'model-a')).toBe(
      TokenCalculator.estimateMessageTokens(message, config),
    );
  });

  it('uses the Host text estimator for every text part and keeps the framework message overhead', () => {
    const estimated: string[] = [];
    const tokenizer = createDefaultTokenizerPort({
      encoding: 'cl100k_base',
      toolCallOverhead: 17,
      estimateText: text => {
        estimated.push(text);
        return 100;
      },
    });
    const toolCall = {
      id: 'call_1',
      type: 'function' as const,
      function: { name: 'lookup', arguments: '{"q":"hello"}' },
    };

    expect(tokenizer.estimateText('plain')).toBe(100);
    expect(tokenizer.estimateText('')).toBe(0);
    estimated.length = 0;
    // 正文、工具名、参数各一次，再加每条消息 5 与每次工具调用 17 的固定开销。
    expect(tokenizer.estimateMessage({ role: 'assistant', content: 'hello', tool_calls: [toolCall] }))
      .toBe(5 + 100 + 17 + 200);
    expect(estimated).toEqual(['hello', 'lookup', '{"q":"hello"}']);
    estimated.length = 0;
    expect(tokenizer.estimateMessage({ role: 'tool', content: 'result', tool_call_id: 'call_1' }))
      .toBe(5 + 200);
    expect(estimated).toEqual(['result', 'call_1']);
  });

  it('does not infer encoding from modelId when no encoding is configured', () => {
    const tokenizer = createDefaultTokenizerPort({
      avgCharsPerToken: 2,
    });

    expect(tokenizer.estimateText('hello world', 'model-a')).toBe(6);
    expect(tokenizer.estimateText('hello world', 'model-b')).toBe(6);
  });

  it('keeps explicit encoding ahead of modelId', () => {
    const tokenizer = createDefaultTokenizerPort({
      encoding: 'cl100k_base',
      avgCharsPerToken: 2,
    });

    expect(tokenizer.estimateText('hello world', 'model-a')).toBe(
      TokenCalculator.estimateTokens('hello world', {
        encoding: 'cl100k_base',
        avgCharsPerToken: 2,
      }),
    );
  });
});
