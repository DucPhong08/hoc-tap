import type { EntityManager } from '@mikro-orm/core';
import type { BaseEntity } from '@/common/entity/base.entity';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import type { ResourceDefinition } from '@/infra/base/base.types';
import { defineResource } from '@/infra/base/resource';
import type { ColumnDef } from '@/infra/excel/workbook';

export type {
  ColumnDef,
  ColumnType,
  ResolvedColumn,
} from '@/infra/excel/workbook';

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
      status: 'INVALID' | 'DUPLICATE_IN_FILE';
      raw: Record<string, unknown>;
      errors: RowIssue[];
    };

export interface ImportSummary {
  total: number;
  valid: number;
  invalid: number;
  willCreate: number;
  willUpdate: number;
  willSkip: number;
}

export interface ImportValidationResult<C = Record<string, unknown>> {
  rows: ImportRow<C>[];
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
  existing: ReadonlyMap<string, E>;
  mode: ImportCommitMode;
}

export interface ImportPayload {
  buffer?: Buffer;
  rows?: Record<string, unknown>[];
  onConflict?: ImportConflictStrategy;
  mode?: ImportCommitMode;
}

export interface ImportSpec<E extends BaseEntity, C extends object> {
  enabled: boolean;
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

export interface ExportSpec {
  enabled: boolean;
  fileName?: string;
  batchSize?: number;
}

export interface ExchangeResourceDefinition<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
  Q extends object = Record<string, unknown>,
> extends ResourceDefinition<E, C, U, Q> {
  columns?: Partial<Record<keyof E & string, ColumnDef>> &
    Record<string, ColumnDef | undefined>;
  import?: ImportSpec<E, C>;
  export?: ExportSpec;
}

export function defineExchangeResource<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
  Q extends object = Record<string, unknown>,
>(
  spec: ExchangeResourceDefinition<E, C, U, Q>,
): ExchangeResourceDefinition<E, C, U, Q> {
  return {
    ...spec,
    ...defineResource(spec),
  };
}
