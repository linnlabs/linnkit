import { describe, expect, it } from 'vitest';

import {
  createToolProtocolFuseError,
  discardProtocolFuseRound,
  readToolProtocolError,
  recordProtocolFuseOutcome,
  settleProtocolFuseRound,
  TOOL_PROTOCOL_ERROR_FUSE_THRESHOLD,
} from '../toolNode.protocolFuse';
import { ToolCallIdSchema } from '../../../../contracts';

/** 一轮调用依次结算后结算整轮；返回整轮结论。 */
function settleRound(local: Record<string, unknown>, outcomes: readonly ('protocol' | 'other')[]) {
  for (const outcome of outcomes) recordProtocolFuseOutcome(local, outcome === 'protocol');
  return settleProtocolFuseRound(local);
}

describe('toolNode.protocolFuse', () => {
  it('只有协议错误给出审计事实；执行错误与能力不匹配不算', () => {
    expect(readToolProtocolError({
      exec: { errorKind: 'protocol', error: 'missing required field' },
      toolName: 'document_create',
      toolCallId: ToolCallIdSchema.parse('call_3'),
      rawArguments: '{}',
      parsedArguments: {},
    })).toEqual({
      toolName: 'document_create',
      toolCallId: 'call_3',
      rawArguments: '{}',
      parsedArguments: {},
      error: 'missing required field',
    });
    for (const errorKind of ['execution', 'capability'] as const) {
      expect(readToolProtocolError({ exec: { errorKind, error: 'x' }, toolName: 'search', parsedArguments: {} }))
        .toBeUndefined();
    }
  });

  it('一轮里多个协议错误只算一轮；连续四轮全是协议错误才熔断', () => {
    const local: Record<string, unknown> = {};
    const rounds = [
      settleRound(local, ['protocol', 'protocol', 'protocol', 'protocol', 'protocol', 'protocol']),
      settleRound(local, ['protocol']),
      settleRound(local, ['protocol', 'protocol']),
      settleRound(local, ['protocol', 'protocol', 'protocol']),
    ];
    expect(rounds).toEqual([
      { count: 1, shouldFuse: false },
      { count: 2, shouldFuse: false },
      { count: 3, shouldFuse: false },
      { count: TOOL_PROTOCOL_ERROR_FUSE_THRESHOLD, shouldFuse: true },
    ]);
  });

  it('一轮里有一个调用不是协议错误，这一轮清零，不论它排在前面还是后面', () => {
    for (const outcomes of [['protocol', 'other'], ['other', 'protocol', 'protocol']] as const) {
      const local: Record<string, unknown> = { _consecutiveToolProtocolErrors: 3 };
      expect(settleRound(local, outcomes)).toEqual({ count: 0, shouldFuse: false });
      expect('_consecutiveToolProtocolErrors' in local).toBe(false);
    }
  });

  it('被取消的一轮不计入，也不把半轮结论带进下一轮', () => {
    const local: Record<string, unknown> = { _consecutiveToolProtocolErrors: 2 };
    recordProtocolFuseOutcome(local, false);
    discardProtocolFuseRound(local);
    expect(settleRound(local, ['protocol'])).toEqual({ count: 3, shouldFuse: false });
  });

  it('createToolProtocolFuseError 应产出稳定错误类型', () => {
    const error = createToolProtocolFuseError(4, 'missing required field');
    expect(error.name).toBe('ToolProtocolFuseError');
    expect(error.errorCode).toBe('tool.protocol_fuse');
    expect(error.message).toContain('4');
    expect(error.message).toContain('missing required field');
  });
});
