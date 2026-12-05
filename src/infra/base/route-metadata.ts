import {
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  type Type,
} from '@nestjs/common';
import { ApiBody, ApiQuery, ApiResponse, getSchemaPath } from '@nestjs/swagger';
import { Role } from '@/common/constants/role.constant';
import { Auditable } from '@/common/decorators/auditable.decorator';
import { Authorize } from '@/common/decorators/authorize.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { DeleteManyByIdsDto } from '@/common/dto/delete-many-by-ids.dto';
import type { BaseEntity } from '@/common/entity/base.entity';
import { AuditAction } from '@/modules/audit-logs/constants/audit-log.constant';
import type { ResourceDefinition, RouteName } from './base.types';

const ROUTES: readonly RouteName[] = [
  'getPage',
  'getMany',
  'getOne',
  'create',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'restore',
  'getById',
  'updateById',
  'deleteById',
];

const READ_ROUTES = new Set<RouteName>([
  'getPage',
  'getMany',
  'getOne',
  'getById',
]);

const COUNT_SCHEMA = {
  type: 'object',
  required: ['count'],
  properties: { count: { type: 'integer' } },
};

export interface RouteWireContext {
  entity: Type<unknown>;
  CreateDto: Type<unknown>;
  UpdateDto: Type<unknown>;
  BulkUpdateDto: Type<unknown>;
  ConditionDto?: Type<unknown>;
}

interface RouteSpec {
  decorators: MethodDecorator[];
  paramTypes?: unknown[];
  audit?: AuditAction;
}

function okEnvelope(
  data: Record<string, unknown>,
  status = HttpStatus.OK,
): MethodDecorator {
  return ApiResponse({
    status,
    schema: {
      type: 'object',
      required: ['success', 'data'],
      properties: { success: { type: 'boolean', enum: [true] }, data },
    },
  });
}

function conditionDoc(ConditionDto?: Type<unknown>): MethodDecorator[] {
  if (!ConditionDto) return [];
  return [
    ApiQuery({
      name: 'filter',
      required: false,
      style: 'deepObject',
      explode: true,
      type: ConditionDto,
    }),
  ];
}

function buildReadRouteSpec(
  route: 'getPage' | 'getMany' | 'getOne' | 'getById',
  entityRef: Record<string, string>,
  ConditionDto?: Type<unknown>,
): RouteSpec {
  const notFound = ApiResponse({ status: HttpStatus.NOT_FOUND });
  const filterDoc = conditionDoc(ConditionDto);

  switch (route) {
    case 'getPage':
      return {
        decorators: [
          Get(),
          ...filterDoc,
          okEnvelope({
            type: 'object',
            required: [
              'data',
              'total',
              'page',
              'limit',
              'totalPages',
              'hasNext',
            ],
            properties: {
              data: { type: 'array', items: entityRef },
              total: { type: 'integer' },
              page: { type: 'integer' },
              limit: { type: 'integer' },
              totalPages: { type: 'integer' },
              hasNext: { type: 'boolean' },
            },
          }),
        ],
      };
    case 'getMany':
      return {
        decorators: [
          Get('many'),
          ...filterDoc,
          okEnvelope({ type: 'array', items: entityRef }),
        ],
      };
    case 'getOne':
      return {
        decorators: [Get('one'), ...filterDoc, okEnvelope(entityRef), notFound],
      };
    case 'getById':
      return { decorators: [Get(':id'), okEnvelope(entityRef), notFound] };
  }
}

function buildWriteRouteSpec(
  route: Exclude<RouteName, 'getPage' | 'getMany' | 'getOne' | 'getById'>,
  ctx: RouteWireContext,
  entityRef: Record<string, string>,
): RouteSpec {
  const notFound = ApiResponse({ status: HttpStatus.NOT_FOUND });
  const noContent = [
    HttpCode(HttpStatus.NO_CONTENT),
    ApiResponse({ status: HttpStatus.NO_CONTENT }),
  ];
  const okEntity = okEnvelope(entityRef);
  const okCount = okEnvelope(COUNT_SCHEMA);
  const filterDoc = conditionDoc(ctx.ConditionDto);

  const specs: Record<typeof route, RouteSpec> = {
    create: {
      paramTypes: [Object, ctx.CreateDto],
      audit: AuditAction.CREATE,
      decorators: [
        Post(),
        ApiBody({ type: ctx.CreateDto }),
        okEnvelope(entityRef, HttpStatus.CREATED),
      ],
    },
    updateOne: {
      paramTypes: [Object, Object, ctx.UpdateDto],
      audit: AuditAction.UPDATE,
      decorators: [
        Put('one'),
        ...filterDoc,
        ApiBody({ type: ctx.UpdateDto }),
        okEntity,
      ],
    },
    updateMany: {
      paramTypes: [Object, ctx.BulkUpdateDto],
      audit: AuditAction.UPDATE,
      decorators: [Put('bulk'), ApiBody({ type: ctx.BulkUpdateDto }), okCount],
    },
    deleteOne: {
      audit: AuditAction.DELETE,
      decorators: [Delete('one'), ...filterDoc, ...noContent],
    },
    deleteMany: {
      paramTypes: [Object, DeleteManyByIdsDto],
      audit: AuditAction.DELETE,
      decorators: [
        Delete('bulk'),
        ApiBody({ type: DeleteManyByIdsDto }),
        okCount,
      ],
    },
    restore: {
      audit: AuditAction.UPDATE,
      decorators: [Post(':id/restore'), HttpCode(HttpStatus.OK), okEntity],
    },
    updateById: {
      paramTypes: [Object, String, ctx.UpdateDto],
      audit: AuditAction.UPDATE,
      decorators: [
        Put(':id'),
        ApiBody({ type: ctx.UpdateDto }),
        okEntity,
        notFound,
      ],
    },
    deleteById: {
      audit: AuditAction.DELETE,
      decorators: [Delete(':id'), ...noContent, notFound],
    },
  };

  return specs[route];
}

function resolveRoutePolicy<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  route: RouteName,
  resource: ResourceDefinition<E, C, U, Q>,
): 'public' | Role[] {
  if (route === 'restore') {
    return resource.access?.restore?.length
      ? resource.access.restore
      : [Role.ADMIN];
  }
  if (READ_ROUTES.has(route)) {
    if (resource.access?.read === 'public') return 'public';
    return resource.access?.read?.length ? resource.access.read : [Role.ADMIN];
  }
  return resource.access?.write?.length ? resource.access.write : [Role.ADMIN];
}

export function wireBaseRoutes<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  proto: object,
  resource: ResourceDefinition<E, C, U, Q>,
  ctx: RouteWireContext,
): void {
  const entityRef = { $ref: getSchemaPath(ctx.entity) };

  for (const route of ROUTES) {
    const enabled =
      route === 'restore' && !resource.softDelete
        ? false
        : route === 'getOne' && !resource.routes?.only?.includes('getOne')
          ? false
          : resource.routes?.only
            ? resource.routes.only.includes(route)
            : resource.routes?.except
              ? !resource.routes.except.includes(route)
              : true;

    if (!enabled) {
      Reflect.deleteProperty(proto, route);
      continue;
    }

    const desc = Reflect.getOwnPropertyDescriptor(proto, route);
    if (!desc) continue;

    const spec =
      route === 'getPage' ||
      route === 'getMany' ||
      route === 'getOne' ||
      route === 'getById'
        ? buildReadRouteSpec(route, entityRef, ctx.ConditionDto)
        : buildWriteRouteSpec(route, ctx, entityRef);

    if (spec.paramTypes) {
      Reflect.defineMetadata(
        'design:paramtypes',
        spec.paramTypes,
        proto,
        route,
      );
    }

    const policy = resolveRoutePolicy(route, resource);
    (policy === 'public' ? Public() : Authorize(...policy))(proto, route, desc);
    if (spec.audit) Auditable({ action: spec.audit })(proto, route, desc);
    for (const dec of spec.decorators) dec(proto, route, desc);
  }
}
