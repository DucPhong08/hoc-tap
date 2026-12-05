import type { Type } from '@nestjs/common';
import type { EntityManager, FilterQuery } from '@mikro-orm/core';
import type { BaseEntity } from '@/common/entity/base.entity';
import type { Role } from '@/common/constants/role.constant';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';

export type CrudRouteName =
  | 'list'
  | 'many'
  | 'getById'
  | 'create'
  | 'updateById'
  | 'updateOne'
  | 'bulkUpdate'
  | 'deleteById'
  | 'deleteOne'
  | 'bulkDelete'
  | 'restore';

export type SortOrder = 'asc' | 'desc' | 1 | -1;

export interface AccessPolicy {
  read?: 'public' | Role[];
  write?: Role[];
  restore?: Role[];
  import?: Role[];
  export?: Role[];
}

export interface QueryPolicy<E extends BaseEntity> {
  filterable?: readonly (keyof E & string)[];
  sortable?: readonly (keyof E & string)[];
  searchable?: readonly (keyof E & string)[];
  defaultSort?: Partial<Record<keyof E & string, SortOrder>>;
  defaultLimit?: number;
  maxLimit?: number;
}

export type ColumnType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'date'
  | 'enum'
  | 'email';

export interface ColumnDef {
  label: string;
  type: ColumnType;
  required?: boolean;
  key?: boolean;
  sensitive?: boolean;
  import?: boolean;
  export?: boolean;
  example?: string | number | boolean;
  enumLabels?: Record<string, string>;
  width?: number;
  format?: string;
  order?: number;
}

export type ImportCommitMode = 'all-or-nothing' | 'partial';
export type ImportConflictStrategy = 'upsert' | 'skip' | 'error';

export type ImportRowStatus =
  | 'VALID'
  | 'INVALID'
  | 'DUPLICATE_IN_FILE'
  | 'EXISTS_WILL_UPDATE'
  | 'EXISTS_WILL_SKIP';

export interface ImportRowError {
  field?: string;
  code: string;
  message: string;
}

export interface ImportRowReport<C = Record<string, unknown>> {
  rowNumber: number;
  status: ImportRowStatus;
  raw: Record<string, unknown>;
  normalized?: C;
  errors: ImportRowError[];
}

export interface ImportSummary {
  total: number;
  valid: number;
  invalid: number;
  willCreate: number;
  willUpdate: number;
  willSkip: number;
}

export interface ImportValidationResult<C = Record<string, unknown>> {
  rows: ImportRowReport<C>[];
  summary: ImportSummary;
}

export interface ImportCommitResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

export interface ImportContext<E extends BaseEntity> {
  user: IAuthUser;
  tx?: EntityManager;
  existing: Map<string, E>;
  mode: ImportCommitMode;
}

export interface RowValidationIssue {
  rowIndex: number;
  field?: string;
  code: string;
  message: string;
}

export interface ImportPolicy<E extends BaseEntity, C = Partial<E>> {
  enabled?: boolean;
  mode?: ImportCommitMode;
  onConflict?: ImportConflictStrategy;
  chunkSize?: number;
  validateBatch?: (
    rows: C[],
    ctx: ImportContext<E>,
  ) => Promise<RowValidationIssue[]> | RowValidationIssue[];
  beforeSave?: (
    rows: C[],
    ctx: ImportContext<E>,
  ) => Promise<Partial<E>[]> | Partial<E>[];
  afterCommit?: (
    result: ImportCommitResult,
    ctx: { user: IAuthUser },
  ) => Promise<void> | void;
}

export interface ExportPolicy {
  enabled?: boolean;
  fileName?: string;
  batchSize?: number;
}

export interface ResourceDefinition<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
> {
  entity: Type<E>;
  path: string;
  dto?: {
    create?: Type<C>;
    update?: Type<U>;
  };
  /** Tự động suy luận từ `entity extends SoftDeletableEntity` nếu không truyền. */
  softDelete?: boolean;
  /** Mặc định tất cả các nhóm quyền đều khoá `[Role.ADMIN]`. */
  access?: AccessPolicy;
  routes?: {
    only?: readonly CrudRouteName[];
    except?: readonly CrudRouteName[];
  };
  query?: QueryPolicy<E>;
  columns?: Partial<Record<keyof E & string, ColumnDef>>;
  import?: ImportPolicy<E, C>;
  export?: ExportPolicy;
}

export interface PageResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext: boolean;
}

export interface BulkResult {
  count: number;
}

export interface ServiceContext {
  tx?: EntityManager;
  user?: IAuthUser;
}

export interface WriteOptions {
  tx?: EntityManager;
}

export interface DeleteOptions extends ServiceContext {
  hard?: boolean;
}

export interface ReadOptions<E extends BaseEntity> extends ServiceContext {
  select?: readonly (keyof E & string)[];
  populate?: readonly string[];
  sort?: Record<string, SortOrder>;
  limit?: number;
  withDeleted?: boolean;
  lean?: boolean;
}

export interface PageOptions<E extends BaseEntity> extends ReadOptions<E> {
  page?: number;
  withTotal?: boolean;
}

export type Where<E extends BaseEntity> = FilterQuery<E>;
