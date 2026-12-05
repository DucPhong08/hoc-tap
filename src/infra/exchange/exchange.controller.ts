import {
  Body,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
  type Type,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes } from '@nestjs/swagger';
import { IsArray, IsIn, IsOptional } from 'class-validator';
import type { Response } from 'express';
import { Role } from '@/common/constants/role.constant';
import { Auditable } from '@/common/decorators/auditable.decorator';
import { Authorize } from '@/common/decorators/authorize.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ReqUser } from '@/common/decorators/request-user.decorator';
import type { BaseEntity } from '@/common/entity/base.entity';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import { BaseController } from '@/infra/base/base.controller';
import type { BaseService } from '@/infra/base/base.service';
import { parseQuery } from '@/infra/base/query-parser';
import { resolveColumns } from '@/infra/excel/workbook';
import { AppError } from '@/common/errors/app.error';
import { AuditAction } from '@/modules/audit-logs/constants/audit-log.constant';
import {
  buildImportErrorWorkbook,
  buildImportTemplate,
  commitImport,
  exportToWritable,
  validateImport,
} from './exchange.service';
import type {
  ExchangeResourceDefinition,
  ImportCommitMode,
  ImportCommitResult,
  ImportConflictStrategy,
  ImportPayload,
  ImportValidationResult,
} from './exchange.types';

const EXCEL_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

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

function setWorkbookHeaders(
  res: Response,
  fileName: string,
  byteLength?: number,
): void {
  res.setHeader('Content-Type', EXCEL_CONTENT_TYPE);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${encodeURIComponent(fileName)}"`,
  );
  if (byteLength !== undefined) res.setHeader('Content-Length', byteLength);
}

function toImportPayload(
  file: UploadedBinaryFile | undefined,
  body: ImportRequestDto | undefined,
  rawQuery?: Record<string, unknown>,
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

function buildExchangeSpec(
  exRoute: ExchangeRouteName,
  uploadInterceptor: MethodDecorator,
): { decorators: MethodDecorator[]; paramTypes?: unknown[] } {
  switch (exRoute) {
    case 'importTemplate':
      return { decorators: [Get('import/template')] };
    case 'importValidate':
      return {
        paramTypes: [Object, Object, ImportRequestDto, Object],
        decorators: [
          Post('import/validate'),
          HttpCode(HttpStatus.OK),
          uploadInterceptor,
          ApiConsumes('multipart/form-data', 'application/json'),
        ],
      };
    case 'importErrors':
      return {
        paramTypes: [Object, Object, ImportRequestDto, Object],
        decorators: [
          Post('import/errors.xlsx'),
          HttpCode(HttpStatus.OK),
          uploadInterceptor,
          ApiConsumes('multipart/form-data', 'application/json'),
        ],
      };
    case 'importCommit':
      return {
        paramTypes: [Object, Object, ImportRequestDto, Object],
        decorators: [
          Post('import/commit'),
          HttpCode(HttpStatus.OK),
          uploadInterceptor,
          Auditable({ action: AuditAction.CREATE }),
          ApiConsumes('multipart/form-data', 'application/json'),
        ],
      };
    case 'exportXlsx':
      return { decorators: [Get('export.xlsx')] };
  }
}

function wireExchangeRoutes<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(proto: object, resource: ExchangeResourceDefinition<E, C, U, Q>): void {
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

    const spec = buildExchangeSpec(exRoute, uploadInterceptor);
    if (spec.paramTypes) {
      Reflect.defineMetadata(
        'design:paramtypes',
        spec.paramTypes,
        proto,
        exRoute,
      );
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
    for (const dec of spec.decorators) dec(proto, exRoute, desc);
  }
}

function prepareExport<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  rawQuery: Record<string, unknown>,
  resource: ExchangeResourceDefinition<E, C, U, Q>,
  user?: IAuthUser,
) {
  const cols = resolveColumns(resource.columns, 'export');
  if (!cols.length) throw AppError.badRequest('EXPORT_COLUMNS_NOT_CONFIGURED');
  return { cols, query: parseQuery(rawQuery, resource, user) };
}

export function ExchangeController<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
  Q extends object = Record<string, unknown>,
>(
  resource: ExchangeResourceDefinition<E, C, U, Q>,
): Type<{ readonly service: BaseService<E, C, U> }> {
  class ExchangeControllerHost extends BaseController(resource) {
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
        toImportPayload(file, body),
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

    async exportXlsx(
      @ReqUser() user: IAuthUser | undefined,
      @Query() rawQuery: Record<string, unknown>,
      @Res() res: Response,
    ): Promise<void> {
      const { cols, query } = prepareExport(rawQuery, resource, user);
      setWorkbookHeaders(
        res,
        resource.export?.fileName ?? `${resource.path}.xlsx`,
      );
      await exportToWritable({
        stream: res,
        cols,
        query,
        resource,
        repo: this.service.repo,
      });
    }
  }

  Object.defineProperty(ExchangeControllerHost, 'name', {
    value: `${resource.entity.name}ExchangeController`,
  });

  wireExchangeRoutes(ExchangeControllerHost.prototype, resource);
  return ExchangeControllerHost;
}
