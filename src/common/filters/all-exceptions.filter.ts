import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import {
  ForeignKeyConstraintViolationException,
  NotFoundError,
  NotNullConstraintViolationException,
  UniqueConstraintViolationException,
} from '@mikro-orm/core';
import type { Request, Response } from 'express';
import { I18nContext } from 'nestjs-i18n';
import { AppError, type ErrorDetail } from '../errors/app.error';

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'RECORD_NOT_FOUND',
  408: 'REQUEST_TIMEOUT',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'TOO_MANY_REQUESTS',
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(err: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const i18n = I18nContext.current(host);

    const t = (key: string): string => {
      if (!i18n) return key;
      const fullKey = `error-message.${key}`;
      const out = String(i18n.t(fullKey));
      return out !== fullKey ? out : key;
    };

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = t('INTERNAL_ERROR');
    let details: ErrorDetail[] | undefined;

    if (err instanceof AppError) {
      status = err.status;
      code = err.code;
      message = t(err.code);
      details = err.details?.map((item) => ({
        ...item,
        message: t(item.message),
      }));
    } else if (err instanceof UniqueConstraintViolationException) {
      const driver = err as { detail?: string; constraint?: string };
      const parsed = driver.detail?.match(/\(([^)]+)\)=/)?.[1]?.trim();
      const field =
        parsed && !parsed.includes(',')
          ? parsed
          : driver.constraint?.includes('email')
            ? 'email'
            : undefined;
      status = HttpStatus.CONFLICT;
      code = field === 'email' ? 'EMAIL_TAKEN' : 'UNIQUE_VIOLATION';
      message = t(code);
      if (field) details = [{ field, code, message }];
    } else if (err instanceof ForeignKeyConstraintViolationException) {
      status = HttpStatus.CONFLICT;
      code = 'FOREIGN_KEY_VIOLATION';
      message = t(code);
    } else if (err instanceof NotNullConstraintViolationException) {
      const field = (err as { column?: string }).column;
      status = HttpStatus.BAD_REQUEST;
      code = 'NOT_NULL_VIOLATION';
      message = t(code);
      if (field) details = [{ field, code, message }];
    } else if (err instanceof NotFoundError) {
      status = HttpStatus.NOT_FOUND;
      code = 'RECORD_NOT_FOUND';
      message = t(code);
    } else if (err instanceof HttpException) {
      status = err.getStatus();
      const raw = err.getResponse();
      const rawMsg =
        typeof raw === 'string'
          ? raw
          : typeof raw === 'object' && raw !== null && 'message' in raw
            ? (raw as { message?: unknown }).message
            : err.message;

      if (Array.isArray(rawMsg)) {
        code = STATUS_CODES[status] ?? 'VALIDATION_ERROR';
        message = rawMsg.map((m) => t(String(m))).join(', ');
      } else {
        const key = typeof rawMsg === 'string' ? rawMsg : err.message;
        const isCode = /^[A-Z0-9_]+$|^error-[a-z0-9-]+$/.test(key);
        code = isCode ? key : (STATUS_CODES[status] ?? 'HTTP_ERROR');
        message = isCode ? t(key) : key;
      }
    } else if (
      err instanceof Error &&
      'status' in err &&
      typeof err.status === 'number'
    ) {
      const s = err.status;
      status = s >= 400 && s < 600 ? s : HttpStatus.INTERNAL_SERVER_ERROR;
      code = STATUS_CODES[status] ?? 'HTTP_ERROR';
      message = status < 500 ? err.message : t('INTERNAL_ERROR');
    }

    const line = `[${req?.method ?? 'UNKNOWN'}] ${req?.url ?? ''} [${status}] ${code}: ${message}`;
    if (status >= 500) {
      this.logger.error(line, err instanceof Error ? err.stack : undefined);
    } else {
      this.logger.warn(line);
    }

    res.status(status).json({
      success: false,
      error: {
        code,
        message,
        ...(details?.length && { details }),
      },
    });
  }
}
