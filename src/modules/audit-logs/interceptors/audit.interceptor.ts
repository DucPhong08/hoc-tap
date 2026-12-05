import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { map, catchError } from 'rxjs/operators';
import {
  AUDIT_LOG_KEY,
  AUDIT_LOG_METADATA,
  type AuditLogProps,
  type LogActionData,
} from '../constants/audit-log.constant';
import { AuditLogQueueService } from '../services/audit-log-queue.service';

type AuditedRequest = Request & {
  [AUDIT_LOG_METADATA]?: Partial<LogActionData>;
};

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly auditQueue: AuditLogQueueService,
  ) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<unknown>,
  ): Observable<unknown> {
    const props = this.reflector.getAllAndOverride<AuditLogProps>(
      AUDIT_LOG_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!props) return next.handle();

    const kind = context.getType<'http' | 'rpc'>();
    if (kind !== 'http' && kind !== 'rpc') return next.handle();

    const base: Partial<LogActionData> = {
      sourceId: props.sourceId,
      uCode: props.uCode,
      uName: props.uName,
      uEmail: props.uEmail,
      description: props.description,
      metadata: { ...props.metadata },
    };

    let log: LogActionData;
    if (kind === 'http') {
      const req = context.switchToHttp().getRequest<AuditedRequest>();
      const body = req.body as Record<string, unknown> | undefined;
      const paramId =
        typeof req.params?.id === 'string' ? req.params.id : undefined;
      const bodyId = typeof body?.id === 'string' ? body.id : undefined;
      const forwarded = req.headers['x-forwarded-for']
        ?.toString()
        .split(',')[0]
        ?.trim();

      log = {
        ...base,
        action:
          props.action ||
          `${req.method} ${req.baseUrl || ''}${req.path || req.url || ''}`.toLowerCase(),
        entityType: context
          .getClass()
          .name.replace(/Controller$/, '')
          .toLowerCase(),
        entityId: paramId || bodyId || props.sourceId || 'unknown',
        uId: props.uId || req.user?.id || 'unknown',
        uEmail: props.uEmail || req.user?.email,
        requestType: 'http',
        ipAddress:
          forwarded || req.socket?.remoteAddress || req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || '',
        endpoint: req.originalUrl || req.url,
        method: req.method,
        data: req.body as unknown,
        query: req.query,
        param: req.params,
      };
    } else {
      const rpc = context.switchToRpc();
      log = {
        ...base,
        action: props.action || 'RPC_ACTION',
        uId: props.uId || 'unknown',
        requestType: 'rpc',
        data: {
          context: rpc.getContext<unknown>(),
          data: rpc.getData<unknown>(),
        },
      };
    }

    if (props.logResponse === false) {
      this.auditQueue.dispatch(log);
      return next.handle();
    }

    return next.handle().pipe(
      map((data: unknown) => {
        const inlineMeta =
          data && typeof data === 'object' && AUDIT_LOG_METADATA in data
            ? (data as Record<string, Partial<LogActionData>>)[
                AUDIT_LOG_METADATA
              ]
            : kind === 'http'
              ? context.switchToHttp().getRequest<AuditedRequest>()?.[
                  AUDIT_LOG_METADATA
                ]
              : undefined;

        if (inlineMeta) {
          Object.assign(log, inlineMeta, {
            metadata: { ...log.metadata, ...inlineMeta.metadata },
          });
        }
        if (props.logResponse) log.response = data;

        this.auditQueue.dispatch(log);

        if (
          !data ||
          typeof data !== 'object' ||
          !(AUDIT_LOG_METADATA in data)
        ) {
          return data;
        }
        const { [AUDIT_LOG_METADATA]: _ignored, ...clean } = data as Record<
          string,
          unknown
        >;
        void _ignored;
        return clean;
      }),
      catchError((err: unknown) => {
        if (props.logError) {
          log.error = err;
          this.auditQueue.dispatch(log);
        }
        throw err;
      }),
    );
  }
}
