import { ERROR_CODES, type ErrorCode } from './constants.ts';
import type { ErrorBody, ErrorExit } from './types.ts';

function validExit(exit: ErrorExit): boolean {
  return typeof exit?.title === 'string' && (exit.action === undefined || typeof exit.action === 'string')
    && (exit.url === undefined || (typeof exit.url === 'string' && URL.canParse(exit.url)));
}

/**
 * Protocol error. Every failure crossing the wire is an `ErrorBody` (spec §5.5).
 *
 * `exits` tell the caller — very often an LLM agent — what it can do next. Without them the
 * default failure mode of an agent is blind retry until timeout (lesson learned from the
 * 独行录 MCP server, where every 4xx carries its own way out).
 */
export class AinpError extends Error {
  readonly code: ErrorCode | `x-${string}`;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfter?: number;
  readonly exits?: ErrorExit[];

  constructor(
    code: ErrorCode | `x-${string}`,
    message: string,
    opts: { status?: number; retryable?: boolean; retryAfter?: number; exits?: ErrorExit[] } = {},
  ) {
    super(message);
    this.name = 'AinpError';
    this.code = code;
    this.status = opts.status ?? (Object.hasOwn(ERROR_CODES, code) ? ERROR_CODES[code as ErrorCode] : 400);
    this.retryable = opts.retryable ?? (code === 'rate_limited' || code === 'internal');
    this.retryAfter = opts.retryAfter;
    this.exits = opts.exits;
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        ...(this.retryAfter !== undefined ? { retryAfter: this.retryAfter } : {}),
        ...(this.exits?.length ? { exits: this.exits } : {}),
      },
    };
  }

  static fromBody(status: number, body: unknown): AinpError {
    const e = (body as ErrorBody | undefined)?.error;
    if (!e || typeof e.code !== 'string' || !(Object.hasOwn(ERROR_CODES, e.code) || e.code.startsWith('x-'))
      || typeof e.message !== 'string' || typeof e.retryable !== 'boolean'
      || (e.retryAfter !== undefined && (!Number.isSafeInteger(e.retryAfter) || e.retryAfter < 0))
      || (e.exits !== undefined && (!Array.isArray(e.exits) || !e.exits.every(validExit)))) {
      return new AinpError('internal', `peer returned HTTP ${status} without an AINP error body`, { status, retryable: status >= 500 });
    }
    return new AinpError(e.code, e.message, {
      status,
      retryable: e.retryable,
      retryAfter: e.retryAfter,
      exits: e.exits,
    });
  }
}
