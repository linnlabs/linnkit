import { ENGINE_ERROR_CODES } from '../../../shared/errorClassifier';
import type { ToolCallId } from '../../../contracts';

/**
 * 工具协议熔断按模型轮次计数：一轮是模型一次回复里的全部工具调用。连续这么多轮、每轮的调用全是协议错误，
 * 才中断本次 execution。
 *
 * 为什么按轮次而不是按调用：熔断防的是模型看到报错后仍反复发坏调用。同一轮里一起发出的同样错误，
 * 模型一条报错都还没看到，按调用计数会在它有机会改正之前就停掉（例如一轮里 4 个参数都不合法的并行搜索）。
 * 一轮里只要有一个调用成功，或以非协议错误结束（执行失败、能力不匹配），连续计数清零。
 */
export const TOOL_PROTOCOL_ERROR_FUSE_THRESHOLD = 4;

/** 连续“全是协议错误”的轮数，随断点持久化。 */
const CONSECUTIVE_ROUNDS_KEY = '_consecutiveToolProtocolErrors';
/**
 * 当前这一轮已结算的调用是否全是协议错误。一轮结算完或被取消时删除；暂停、崩溃后继续同一轮时随断点保留，
 * 已结算的调用不会重跑，结论不能丢。
 */
const ROUND_PROTOCOL_ERRORS_ONLY_KEY = '_toolBatchProtocolErrorsOnly';

export interface ToolProtocolFuseError extends Error {
  readonly name: 'ToolProtocolFuseError';
  readonly errorCode: typeof ENGINE_ERROR_CODES.TOOL_PROTOCOL_FUSE;
}

export interface ToolProtocolErrorAudit {
  toolName: string;
  toolCallId?: ToolCallId;
  rawArguments?: string;
  parsedArguments: Record<string, unknown>;
  error: string;
}

type ProtocolExecLike = {
  errorKind?: 'protocol' | 'execution' | 'capability';
  error?: string;
};

/** 这次失败是不是协议错误；是的话给出审计事实。工具执行错误和能力不匹配不算协议错误。 */
export function readToolProtocolError(params: {
  exec: ProtocolExecLike;
  toolName: string;
  toolCallId?: ToolCallId;
  rawArguments?: string;
  parsedArguments: Record<string, unknown>;
}): ToolProtocolErrorAudit | undefined {
  if (params.exec.errorKind !== 'protocol') return undefined;
  return {
    toolName: params.toolName,
    ...(params.toolCallId === undefined ? {} : { toolCallId: params.toolCallId }),
    ...(params.rawArguments === undefined ? {} : { rawArguments: params.rawArguments }),
    parsedArguments: params.parsedArguments,
    error: params.exec.error ?? 'unknown protocol error',
  };
}

export function readProtocolErrorCount(local: Record<string, unknown>): number {
  const value = local[CONSECUTIVE_ROUNDS_KEY];
  return typeof value === 'number' ? value : 0;
}

/** 本轮又结算了一个调用：记下它是不是协议错误。只要有一个不是，这一轮就不算协议错误轮次。 */
export function recordProtocolFuseOutcome(local: Record<string, unknown>, isProtocolError: boolean): void {
  if (!isProtocolError) {
    local[ROUND_PROTOCOL_ERRORS_ONLY_KEY] = false;
  } else if (local[ROUND_PROTOCOL_ERRORS_ONLY_KEY] === undefined) {
    local[ROUND_PROTOCOL_ERRORS_ONLY_KEY] = true;
  }
}

/** 本轮全部调用都已结算：全是协议错误时连续轮数加一，否则清零；达到阈值时熔断。 */
export function settleProtocolFuseRound(local: Record<string, unknown>): {
  readonly count: number;
  readonly shouldFuse: boolean;
} {
  const count = local[ROUND_PROTOCOL_ERRORS_ONLY_KEY] === true ? readProtocolErrorCount(local) + 1 : 0;
  delete local[ROUND_PROTOCOL_ERRORS_ONLY_KEY];
  if (count > 0) {
    local[CONSECUTIVE_ROUNDS_KEY] = count;
  } else {
    delete local[CONSECUTIVE_ROUNDS_KEY];
  }
  return { count, shouldFuse: count >= TOOL_PROTOCOL_ERROR_FUSE_THRESHOLD };
}

/** 本轮被取消、没有正常结算：丢掉这一轮的结论，下一轮从头记，连续轮数不变。 */
export function discardProtocolFuseRound(local: Record<string, unknown>): void {
  delete local[ROUND_PROTOCOL_ERRORS_ONLY_KEY];
}

export function createToolProtocolFuseError(
  rounds: number,
  error: string | undefined
): ToolProtocolFuseError {
  const fuseError = new Error(
    `[ToolNode] Tool calls in ${rounds} consecutive rounds were all protocol errors, reaching the fuse threshold: ${error ?? 'unknown protocol error'}`
  ) as ToolProtocolFuseError;
  Object.defineProperty(fuseError, 'name', {
    value: 'ToolProtocolFuseError',
    enumerable: false,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(fuseError, 'errorCode', {
    value: ENGINE_ERROR_CODES.TOOL_PROTOCOL_FUSE,
    enumerable: true,
    writable: false,
  });
  return fuseError;
}
