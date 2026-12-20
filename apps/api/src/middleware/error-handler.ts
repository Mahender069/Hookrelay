import type { NextFunction, Request, Response } from 'express';
import { getRequestId, type Logger } from '@hookrelay/observability';
import { AppError, type ErrorCode, type ErrorDetail } from '../errors/app-error.js';

interface BodyParserError extends Error {
  status?: number;
  type?: string;
}

function isBodyParserError(err: unknown): err is BodyParserError {
  return err instanceof Error && typeof (err as BodyParserError).type === 'string';
}

/**
 * Creates the Express error-handling middleware that formats all errors
 * into the standard API error envelope.
 */
export function createErrorHandler(logger: Logger) {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    const requestId = getRequestId(res);

    let code: ErrorCode = 'INTERNAL';
    let httpStatus = 500;
    let message = 'An unexpected error occurred';
    let details: ErrorDetail[] | undefined;

    if (err instanceof AppError) {
      code = err.code;
      httpStatus = err.httpStatus;
      message = err.message;
      details = err.details;
    } else if (isBodyParserError(err) && err.type === 'entity.too.large') {
      code = 'PAYLOAD_TOO_LARGE';
      httpStatus = 413;
      message = 'Request payload exceeds size limit';
    } else if (isBodyParserError(err) && err.type === 'entity.parse.failed') {
      code = 'BAD_REQUEST';
      httpStatus = 400;
      message = 'Malformed JSON request body';
    } else {
      logger.error({ err, requestId }, 'unhandled request error');
    }

    const body: {
      error: {
        code: ErrorCode;
        message: string;
        request_id: string;
        details?: ErrorDetail[];
      };
    } = {
      error: {
        code,
        message,
        request_id: requestId,
        ...(details ? { details } : {}),
      },
    };

    res.status(httpStatus).json(body);
  };
}
