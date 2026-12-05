import type { Type } from '@nestjs/common';
import type { EntityManager } from '@mikro-orm/core';
import type { BaseEntity } from '@/common/entity/base.entity';
import type { Role } from '@/common/constants/role.constant';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';

export type RouteName =
  | 'getPage'
  | 'getMany'
  | 'getOne'
  | 'getById'
  | 'create'
  | 'updateById'
  | 'updateOne'
  | 'updateMany'
  | 'deleteById'
  | 'deleteOne'
  | 'deleteMany'
  | 'restore';

export type ReadMethod = 'getById' | 'getOne' | 'getMany' | 'getPage';
export type SortOrder = 'asc' | 'desc';

export interface RepositoryConfig {
  populate?: Partial<Record<ReadMethod, readonly string[]>>;
}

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

export interface RowIssue {
  rowIndex?: number;
  field?: string;
  code: string;
  message: string;
}

export type ImportRow<C = Record<string, unknown>> =
  | {
      rowNumber: number;
      status: 'VALID';
      raw: Record<string, unknown>;
      data: C;
    }
  | {
      rowNumber: number;
      status: 'EXISTS_WILL_UPDATE';
      raw: Record<string, unknown>;
      data: C;
      existingId: string;
    }
  | {
      rowNumber: number;
      status: 'EXISTS_WILL_SKIP';
      raw: Record<string, unknown>;
      data: C;
    }
  | {
      rowNumber: number;
      status: 'DUPLICATE_IN_FILE';
      raw: Record<string, unknown>;
      errors: RowIssue[];
    }
  | {
      rowNumber: number;
      status: 'INVALID';
      raw: Record<string, unknown>;
      errors: RowIssue[];
    };

export interface ImportValidationResult<C = Record<string, unknown>> {
  rows: ImportRow<C>[];
  summary: {
    total: number;
    valid: number;
    invalid: number;
    willCreate: number;
    willUpdate: number;
    willSkip: number;
  };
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

export interface ImportPolicy<E extends BaseEntity, C = Partial<E>> {
  enabled?: boolean;
  mode?: ImportCommitMode;
  onConflict?: ImportConflictStrategy;
  chunkSize?: number;
  validateBatch?: (
    rows: C[],
    ctx: ImportContext<E>,
  ) => Promise<RowIssue[]> | RowIssue[];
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
  Q extends object = Record<string, unknown>,
> {
  entity: Type<E>;
  path: string;
  dto?: {
    create?: Type<C>;
    update?: Type<U>;
    condition?: Type<Q>;
  };
  softDelete?: boolean;
  populate?: RepositoryConfig['populate'];
  access?: AccessPolicy;
  routes?: {
    only?: readonly RouteName[];
    except?: readonly RouteName[];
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

export interface ActionContext {
  user?: IAuthUser;
  tx?: EntityManager;
  hard?: boolean;
  chunkSize?: number;
}

export interface QueryOptions<E extends BaseEntity> extends ActionContext {
  select?: readonly (keyof E & string)[];
  populate?: readonly string[];
  sort?: Record<string, SortOrder>;
  limit?: number;
  page?: number;
  withTotal?: boolean;
  withDeleted?: boolean;
  lean?: boolean;
}
