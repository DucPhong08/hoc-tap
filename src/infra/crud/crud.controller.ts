import {
  Body,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
  type Type,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiExtraModels,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Type as TransformType } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import type { Response } from 'express';
import { Auditable } from '@/common/decorators/auditable.decorator';
import { Authorize } from '@/common/decorators/authorize.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ReqUser } from '@/common/decorators/request-user.decorator';
import { DeleteManyByIdsDto } from '@/common/dto/delete-many-by-ids.dto';
import type { BaseEntity } from '@/common/entity/base.entity';
import { Role } from '@/common/constants/role.constant';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import { AuditAction } from '@/modules/audit-logs/enums/audit-action.enum';
import { CrudService } from './crud.service';
import type {
  BulkResult,
  ImportCommitMode,
  ImportCommitResult,
  ImportConflictStrategy,
  ImportValidationResult,
  PageResult,
  ResourceDefinition,
  RouteName,
} from './crud.types';
import {
  buildImportErrorWorkbook,
  buildImportTemplate,
  commitImport,
  setWorkbookHeaders,
  streamExportWorkbook,
  validateImport,
  type ImportPayload,
} from './data-exchange';
import { parseQuery } from './query-parser';

class EmptyDto {}

export interface UploadedBinaryFile {
  buffer: Buffer;
  originalname?: string;
  mimetype?: string;
  size?: number;
}

export class ImportRequestDto {
  @IsOptional()
  @IsArray()
  rows?: Record<string, unknown>[];

  @IsOptional()
  @IsIn(['upsert', 'skip', 'error'])
  onConflict?: ImportConflictStrategy;

  @IsOptional()
  @IsIn(['all-or-nothing', 'partial'])
  mode?: ImportCommitMode;
}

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

type ExchangeRouteName =
  | 'importTemplate'
  | 'importValidate'
  | 'importErrors'
  | 'importCommit'
  | 'exportXlsx';

const EXCHANGE_ROUTES: readonly ExchangeRouteName[] = [
  'importTemplate',
  'importValidate',
  'importErrors',
  'importCommit',
  'exportXlsx',
];

const READ_ROUTES = new Set<RouteName>([
  'getPage',
  'getMany',
  'getOne',
  'getById',
]);

function toImportPayload(
  file: UploadedBinaryFile | undefined,
  body: ImportRequestDto | undefined,
  rawQuery: Record<string, unknown> | undefined,
): ImportPayload {
  const qConflict = rawQuery?.onConflict;
  const qMode = rawQuery?.mode;
  return {
    buffer: file?.buffer,
    rows: body?.rows,
    onConflict:
      body?.onConflict ??
      (qConflict === 'upsert' || qConflict === 'skip' || qConflict === 'error'
        ? qConflict
        : undefined),
    mode:
      body?.mode ??
      (qMode === 'all-or-nothing' || qMode === 'partial' ? qMode : undefined),
  };
}

export function CrudController<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
  Q extends object = Record<string, unknown>,
>(
  resource: ResourceDefinition<E, C, U, Q>,
): Type<{ readonly service: CrudService<E, C, U> }> {
  const CreateDto = (resource.dto?.create ?? EmptyDto) as Type<C>;
  const UpdateDto = (resource.dto?.update ?? EmptyDto) as Type<U>;

  class BulkUpdateDto {
    @IsArray()
    @IsString({ each: true })
    @ArrayMinSize(1)
    ids!: string[];

    @IsObject()
    @ValidateNested()
    @TransformType(() => UpdateDto)
    data!: U;
  }
  Object.defineProperty(BulkUpdateDto, 'name', {
    value: `BulkUpdate${resource.entity.name}Dto`,
  });

  @ApiTags(resource.path)
  @ApiExtraModels(resource.entity)
  class CrudControllerHost {
    constructor(public readonly service: CrudService<E, C, U>) {}

    getPage(
      @ReqUser() user: IAuthUser | undefined,
      @Query() rawQuery: Record<string, unknown>,
    ): Promise<PageResult<E>> {
      const q = parseQuery(rawQuery, resource, user);
      return this.service.getPage(q.where, q);
    }

    getMany(
      @ReqUser() user: IAuthUser | undefined,
      @Query() rawQuery: Record<string, unknown>,
    ): Promise<E[]> {
      const q = parseQuery(rawQuery, resource, user);
      return this.service.getMany(q.where, q);
    }

    getOne(
      @ReqUser() user: IAuthUser | undefined,
      @Query() rawQuery: Record<string, unknown>,
    ): Promise<E> {
      const q = parseQuery(rawQuery, resource, user);
      return this.service.getOne(q.where, { withDeleted: q.withDeleted });
    }

    async importTemplate(@Res() res: Response): Promise<void> {
      const buf = await buildImportTemplate(resource);
      setWorkbookHeaders(res, `mau-nhap-${resource.path}.xlsx`, buf.length);
      res.end(buf);
    }

    importValidate(
      @ReqUser() user: IAuthUser,
      @UploadedFile() file: UploadedBinaryFile | undefined,
      @Body() body: ImportRequestDto,
      @Query() rawQuery: Record<string, unknown>,
    ): Promise<ImportValidationResult<C>> {
      return validateImport(
        toImportPayload(file, body, rawQuery),
        resource,
        this.service.repo,
        user,
      );
    }

    async importErrors(
      @ReqUser() user: IAuthUser,
      @UploadedFile() file: UploadedBinaryFile | undefined,
      @Body() body: ImportRequestDto,
      @Res() res: Response,
    ): Promise<void> {
      const buf = await buildImportErrorWorkbook(
        toImportPayload(file, body, undefined),
        resource,
        this.service.repo,
        user,
      );
      setWorkbookHeaders(res, `loi-nhap-${resource.path}.xlsx`, buf.length);
      res.end(buf);
    }

    importCommit(
      @ReqUser() user: IAuthUser,
      @UploadedFile() file: UploadedBinaryFile | undefined,
      @Body() body: ImportRequestDto,
      @Query() rawQuery: Record<string, unknown>,
    ): Promise<ImportCommitResult> {
      return commitImport(
        toImportPayload(file, body, rawQuery),
        resource,
        this.service.repo,
        user,
      );
    }

    exportXlsx(
      @ReqUser() user: IAuthUser | undefined,
      @Query() rawQuery: Record<string, unknown>,
      @Res() res: Response,
    ): Promise<void> {
      return streamExportWorkbook({
        res,
        rawQuery,
        resource,
        repo: this.service.repo,
        user,
      });
    }

    create(@ReqUser() user: IAuthUser, @Body() body: C): Promise<E> {
      return this.service.create(body, { user });
    }

    updateOne(
      @ReqUser() user: IAuthUser,
      @Query() rawQuery: Record<string, unknown>,
      @Body() body: U,
    ): Promise<E> {
      const q = parseQuery(rawQuery, resource, user);
      return this.service.updateOne(q.where, body, { user });
    }

    updateMany(
      @ReqUser() user: IAuthUser,
      @Body() body: { ids: string[]; data: U },
    ): Promise<BulkResult> {
      return this.service.updateMany(
        this.service.repo.byIds(body.ids),
        body.data,
        { user },
      );
    }

    deleteOne(
      @ReqUser() user: IAuthUser,
      @Query() rawQuery: Record<string, unknown>,
    ): Promise<void> {
      const q = parseQuery(rawQuery, resource, user);
      return this.service.deleteOne(q.where, { user });
    }

    deleteMany(
      @ReqUser() user: IAuthUser,
      @Body() body: DeleteManyByIdsDto,
    ): Promise<BulkResult> {
      return this.service.deleteMany(this.service.repo.byIds(body.ids), {
        user,
      });
    }

    restore(@ReqUser() user: IAuthUser, @Param('id') id: string): Promise<E> {
      return this.service.restore(id, { user });
    }

    getById(
      @ReqUser() user: IAuthUser | undefined,
      @Param('id') id: string,
      @Query() rawQuery: Record<string, unknown>,
    ): Promise<E> {
      const q = parseQuery(rawQuery, resource, user);
      return this.service.getById(id, { withDeleted: q.withDeleted });
    }

    updateById(
      @ReqUser() user: IAuthUser,
      @Param('id') id: string,
      @Body() body: U,
    ): Promise<E> {
      return this.service.updateById(id, body, { user });
    }

    deleteById(
      @ReqUser() user: IAuthUser,
      @Param('id') id: string,
    ): Promise<void> {
      return this.service.deleteById(id, { user });
    }
  }

  Object.defineProperty(CrudControllerHost, 'name', {
    value: `${resource.entity.name}BaseController`,
  });

  const proto: object = CrudControllerHost.prototype;
  const entityRef = { $ref: getSchemaPath(resource.entity) };
  const countSchema = {
    type: 'object',
    required: ['count'],
    properties: { count: { type: 'integer' } },
  };
  const pageSchema = {
    type: 'object',
    required: ['data', 'total', 'page', 'limit', 'totalPages', 'hasNext'],
    properties: {
      data: { type: 'array', items: entityRef },
      total: { type: 'integer' },
      page: { type: 'integer' },
      limit: { type: 'integer' },
      totalPages: { type: 'integer' },
      hasNext: { type: 'boolean' },
    },
  };
  const okEnvelope = (data: Record<string, unknown>, status = HttpStatus.OK) =>
    ApiResponse({
      status,
      schema: {
        type: 'object',
        required: ['success', 'data'],
        properties: { success: { type: 'boolean', enum: [true] }, data },
      },
    });

  const importEnabled = Boolean(resource.import?.enabled);
  const exportEnabled = Boolean(resource.export?.enabled);
  const uploadInterceptor = UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  );

  for (const exRoute of EXCHANGE_ROUTES) {
    const isExport = exRoute === 'exportXlsx';
    if (!(isExport ? exportEnabled : importEnabled)) {
      Reflect.deleteProperty(proto, exRoute);
      continue;
    }

    const desc = Reflect.getOwnPropertyDescriptor(proto, exRoute);
    if (!desc) continue;

    let decorators: MethodDecorator[];
    let paramTypes: unknown[] | undefined;

    switch (exRoute) {
      case 'importTemplate':
        decorators = [Get('import/template')];
        break;
      case 'importValidate':
        paramTypes = [Object, Object, ImportRequestDto, Object];
        decorators = [
          Post('import/validate'),
          HttpCode(HttpStatus.OK),
          uploadInterceptor,
          ApiConsumes('multipart/form-data', 'application/json'),
        ];
        break;
      case 'importErrors':
        paramTypes = [Object, Object, ImportRequestDto, Object];
        decorators = [
          Post('import/errors.xlsx'),
          HttpCode(HttpStatus.OK),
          uploadInterceptor,
          ApiConsumes('multipart/form-data', 'application/json'),
        ];
        break;
      case 'importCommit':
        paramTypes = [Object, Object, ImportRequestDto, Object];
        decorators = [
          Post('import/commit'),
          HttpCode(HttpStatus.OK),
          uploadInterceptor,
          Auditable({ action: AuditAction.CREATE }),
          ApiConsumes('multipart/form-data', 'application/json'),
        ];
        break;
      case 'exportXlsx':
        decorators = [Get('export.xlsx')];
        break;
    }

    if (paramTypes) {
      Reflect.defineMetadata('design:paramtypes', paramTypes, proto, exRoute);
    }

    const policy = isExport
      ? resource.access?.export?.length
        ? resource.access.export
        : resource.access?.read === 'public'
          ? 'public'
          : resource.access?.read?.length
            ? resource.access.read
            : [Role.ADMIN]
      : resource.access?.import?.length
        ? resource.access.import
        : resource.access?.write?.length
          ? resource.access.write
          : [Role.ADMIN];

    const policyDec = policy === 'public' ? Public() : Authorize(...policy);
    policyDec(proto, exRoute, desc);
    for (const dec of decorators) dec(proto, exRoute, desc);
  }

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

    let decorators: MethodDecorator[];
    let paramTypes: unknown[] | undefined;
    let audit: AuditAction | undefined;

    switch (route) {
      case 'getPage':
        decorators = [Get(), okEnvelope(pageSchema)];
        break;
      case 'getMany':
        decorators = [
          Get('many'),
          okEnvelope({ type: 'array', items: entityRef }),
        ];
        break;
      case 'getOne':
        decorators = [
          Get('one'),
          okEnvelope(entityRef),
          ApiResponse({ status: HttpStatus.NOT_FOUND }),
        ];
        break;
      case 'create':
        paramTypes = [Object, CreateDto];
        audit = AuditAction.CREATE;
        decorators = [
          Post(),
          ApiBody({ type: CreateDto }),
          okEnvelope(entityRef, HttpStatus.CREATED),
        ];
        break;
      case 'updateOne':
        paramTypes = [Object, Object, UpdateDto];
        audit = AuditAction.UPDATE;
        decorators = [
          Put('one'),
          ApiBody({ type: UpdateDto }),
          okEnvelope(entityRef),
        ];
        break;
      case 'updateMany':
        paramTypes = [Object, BulkUpdateDto];
        audit = AuditAction.UPDATE;
        decorators = [
          Put('bulk'),
          ApiBody({ type: BulkUpdateDto }),
          okEnvelope(countSchema),
        ];
        break;
      case 'deleteOne':
        audit = AuditAction.DELETE;
        decorators = [
          Delete('one'),
          HttpCode(HttpStatus.NO_CONTENT),
          ApiResponse({ status: HttpStatus.NO_CONTENT }),
        ];
        break;
      case 'deleteMany':
        paramTypes = [Object, DeleteManyByIdsDto];
        audit = AuditAction.DELETE;
        decorators = [
          Delete('bulk'),
          ApiBody({ type: DeleteManyByIdsDto }),
          okEnvelope(countSchema),
        ];
        break;
      case 'restore':
        audit = AuditAction.UPDATE;
        decorators = [
          Post(':id/restore'),
          HttpCode(HttpStatus.OK),
          okEnvelope(entityRef),
        ];
        break;
      case 'getById':
        decorators = [
          Get(':id'),
          okEnvelope(entityRef),
          ApiResponse({ status: HttpStatus.NOT_FOUND }),
        ];
        break;
      case 'updateById':
        paramTypes = [Object, String, UpdateDto];
        audit = AuditAction.UPDATE;
        decorators = [
          Put(':id'),
          ApiBody({ type: UpdateDto }),
          okEnvelope(entityRef),
          ApiResponse({ status: HttpStatus.NOT_FOUND }),
        ];
        break;
      case 'deleteById':
        audit = AuditAction.DELETE;
        decorators = [
          Delete(':id'),
          HttpCode(HttpStatus.NO_CONTENT),
          ApiResponse({ status: HttpStatus.NO_CONTENT }),
          ApiResponse({ status: HttpStatus.NOT_FOUND }),
        ];
        break;
    }

    if (paramTypes) {
      Reflect.defineMetadata('design:paramtypes', paramTypes, proto, route);
    }

    const policy =
      route === 'restore'
        ? resource.access?.restore?.length
          ? resource.access.restore
          : [Role.ADMIN]
        : READ_ROUTES.has(route)
          ? resource.access?.read === 'public'
            ? 'public'
            : resource.access?.read?.length
              ? resource.access.read
              : [Role.ADMIN]
          : resource.access?.write?.length
            ? resource.access.write
            : [Role.ADMIN];

    const policyDec = policy === 'public' ? Public() : Authorize(...policy);
    policyDec(proto, route, desc);

    if (audit) Auditable({ action: audit })(proto, route, desc);
    for (const dec of decorators) dec(proto, route, desc);
  }

  return CrudControllerHost;
}
