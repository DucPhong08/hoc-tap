import type { Writable } from 'stream';
import type { BaseEntity } from '@/common/entity/base.entity';
import { AppError } from '@/common/errors/app.error';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import {
  EXPORT_STREAM_BATCH_SIZE,
  IMPORT_CHUNK_SIZE,
  MAX_IMPORT_ROWS,
} from '@/infra/base/base.constants';
import type { ParsedQuery } from '@/infra/base/base.types';
import {
  buildErrorBuffer,
  buildTemplateBuffer,
  cellToText,
  parseExcelBuffer,
  resolveColumns,
  writeExportWorkbook,
  type RawSheetRow,
  type ResolvedColumn,
} from '@/infra/excel/workbook';
import type { BaseRepository } from '@/infra/repositories/base.repository';
import type {
  ExchangeResourceDefinition,
  ImportCommitMode,
  ImportCommitResult,
  ImportConflictStrategy,
  ImportContext,
  ImportPayload,
  ImportRow,
  ImportValidationResult,
} from './exchange.types';
import {
  mergeBatchIssues,
  reconcileConflicts,
  summarizeRows,
  validateAndDedupeRows,
} from './row-validator';

function readProp(target: object, key: string): unknown {
  return (target as Record<string, unknown>)[key];
}

async function extractRawRows(
  payload: ImportPayload,
  cols: ResolvedColumn[],
): Promise<RawSheetRow[]> {
  if (payload.buffer !== undefined) {
    return parseExcelBuffer(payload.buffer, cols);
  }
  if (Array.isArray(payload.rows)) {
    if (!payload.rows.length) throw AppError.badRequest('IMPORT_EMPTY_FILE');
    if (payload.rows.length > MAX_IMPORT_ROWS) {
      throw AppError.badRequest('IMPORT_MAX_ROWS_EXCEEDED');
    }
    return payload.rows.map((raw, idx) => ({
      rowNumber: idx + 2,
      raw: raw && typeof raw === 'object' ? raw : {},
    }));
  }
  throw AppError.badRequest('VALIDATION_ERROR');
}

async function evaluateImport<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  payload: ImportPayload,
  resource: ExchangeResourceDefinition<E, C, U, Q>,
  repo: BaseRepository<E>,
  user: IAuthUser,
) {
  const cols = resolveColumns(resource.columns, 'import');
  if (!cols.length) throw AppError.badRequest('IMPORT_COLUMNS_NOT_CONFIGURED');

  const keyCols = cols.filter((c) => c.key);
  const onConflict: ImportConflictStrategy =
    payload.onConflict ?? resource.import?.onConflict ?? 'upsert';
  const mode: ImportCommitMode =
    payload.mode ?? resource.import?.mode ?? 'all-or-nothing';

  // 1–3. Đọc nguồn dữ liệu, chuẩn hoá từng ô, validate DTO và bắt trùng trong file
  const rawRows = await extractRawRows(payload, cols);
  let rows = validateAndDedupeRows(
    rawRows,
    cols,
    keyCols,
    resource.dto?.create,
  );

  // 4. Preload dữ liệu hiện có từ DB theo lô $in và đối chiếu xung đột
  const existing = new Map<string, E>();
  const singleKey = keyCols.length === 1 ? keyCols[0] : undefined;
  if (singleKey) {
    const keyField = singleKey.field;
    const keys = [
      ...new Set(
        rows.flatMap((r) =>
          r.status === 'VALID' ? [cellToText(readProp(r.data, keyField))] : [],
        ),
      ),
    ].filter(Boolean);

    for (let i = 0; i < keys.length; i += IMPORT_CHUNK_SIZE) {
      const slice = keys.slice(i, i + IMPORT_CHUNK_SIZE);
      const found = await repo.getMany(
        repo.where({ [keyField]: { $in: slice } }),
        { limit: slice.length, withDeleted: true, lean: true },
      );
      for (const item of found) {
        existing.set(cellToText(readProp(item, keyField)), item);
      }
    }
    rows = reconcileConflicts(rows, existing, singleKey, onConflict);
  }

  // 5. Validate nghiệp vụ theo lô (validateBatch)
  if (resource.import?.validateBatch) {
    const candidateIndices: number[] = [];
    const candidateDtos: C[] = [];
    rows.forEach((r, idx) => {
      if (r.status === 'VALID' || r.status === 'EXISTS_WILL_UPDATE') {
        candidateIndices.push(idx);
        candidateDtos.push(r.data);
      }
    });
    if (candidateDtos.length) {
      const issues = await resource.import.validateBatch(candidateDtos, {
        user,
        existing,
        mode,
      });
      rows = mergeBatchIssues(rows, candidateIndices, issues);
    }
  }

  // 6. Tổng hợp kết quả
  const result: ImportValidationResult<C> = {
    rows,
    summary: summarizeRows(rows),
  };
  return { cols, keyCols, onConflict, mode, existing, result };
}

export function buildImportTemplate<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(resource: ExchangeResourceDefinition<E, C, U, Q>): Promise<Buffer> {
  return buildTemplateBuffer(resolveColumns(resource.columns, 'import'));
}

export async function validateImport<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  payload: ImportPayload,
  resource: ExchangeResourceDefinition<E, C, U, Q>,
  repo: BaseRepository<E>,
  user: IAuthUser,
): Promise<ImportValidationResult<C>> {
  const { result } = await evaluateImport(payload, resource, repo, user);
  return result;
}

export async function buildImportErrorWorkbook<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  payload: ImportPayload,
  resource: ExchangeResourceDefinition<E, C, U, Q>,
  repo: BaseRepository<E>,
  user: IAuthUser,
): Promise<Buffer> {
  const { cols, result } = await evaluateImport(payload, resource, repo, user);
  return buildErrorBuffer(
    cols,
    result.rows.map((row) => ({
      raw: row.raw,
      errorText:
        row.status === 'INVALID' || row.status === 'DUPLICATE_IN_FILE'
          ? row.errors.map((e) => e.message).join('; ')
          : '',
    })),
  );
}

function assertAllOrNothingValid<C extends object>(
  mode: ImportCommitMode,
  result: ImportValidationResult<C>,
): void {
  if (mode !== 'all-or-nothing' || result.summary.invalid === 0) return;
  const details = result.rows
    .flatMap((r) =>
      r.status === 'INVALID' || r.status === 'DUPLICATE_IN_FILE'
        ? [
            {
              field: r.errors[0]?.field,
              code: r.errors[0]?.code ?? 'INVALID_ROW',
              message: `Dòng ${r.rowNumber}: ${r.errors.map((e) => e.message).join('; ')}`,
            },
          ]
        : [],
    )
    .slice(0, 20);
  throw AppError.unprocessable('IMPORT_VALIDATION_FAILED', details);
}

export async function commitImport<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  payload: ImportPayload,
  resource: ExchangeResourceDefinition<E, C, U, Q>,
  repo: BaseRepository<E>,
  user: IAuthUser,
): Promise<ImportCommitResult> {
  const { keyCols, onConflict, mode, existing, result } = await evaluateImport(
    payload,
    resource,
    repo,
    user,
  );
  assertAllOrNothingValid(mode, result);

  const createRows = result.rows.filter(
    (r): r is Extract<ImportRow<C>, { status: 'VALID' }> =>
      r.status === 'VALID',
  );
  const updateRows = result.rows.filter(
    (r): r is Extract<ImportRow<C>, { status: 'EXISTS_WILL_UPDATE' }> =>
      r.status === 'EXISTS_WILL_UPDATE',
  );
  const allDtos = [
    ...createRows.map((r) => r.data),
    ...updateRows.map((r) => r.data),
  ];

  const chunkSize = resource.import?.chunkSize ?? IMPORT_CHUNK_SIZE;
  const keyFields = keyCols.map((c) => c.field as keyof E & string);
  const existingById = new Map<string, E>(
    [...existing.values()].map((item) => [item.id, item]),
  );

  const commitSummary = await repo.transactional(async (tx) => {
    const ctx: ImportContext<E> = { user, tx, existing, mode };
    const prepared: object[] =
      allDtos.length && resource.import?.beforeSave
        ? await resource.import.beforeSave(allDtos, ctx)
        : allDtos;

    const toCreate = prepared.slice(0, createRows.length);
    const toUpdate = prepared.slice(createRows.length).map((row, idx) => {
      const prev = existingById.get(updateRows[idx]?.existingId ?? '');
      return {
        ...(prev && { id: prev.id, createdAt: prev.createdAt }),
        ...row,
        updatedAt: new Date(),
        ...(repo.supportsSoftDelete && { deletedAt: null }),
      };
    });

    if (keyFields.length > 0 && onConflict === 'upsert') {
      const merged = [...toCreate, ...toUpdate];
      if (merged.length) {
        await repo.upsertMany(merged, keyFields, { tx, chunkSize });
      }
    } else {
      if (toCreate.length) await repo.insertMany(toCreate, { tx, chunkSize });
      if (toUpdate.length && keyFields.length > 0) {
        await repo.upsertMany(toUpdate, keyFields, { tx, chunkSize });
      }
    }

    return {
      created: toCreate.length,
      updated: toUpdate.length,
      skipped: result.summary.willSkip,
      failed: result.summary.invalid,
    };
  });

  if (resource.import?.afterCommit) {
    await resource.import.afterCommit(commitSummary, { user });
  }
  return commitSummary;
}

export async function exportToWritable<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(params: {
  stream: Writable;
  cols: ResolvedColumn[];
  query: ParsedQuery<E>;
  resource: ExchangeResourceDefinition<E, C, U, Q>;
  repo: BaseRepository<E>;
}): Promise<void> {
  const { stream, cols, query, resource, repo } = params;
  const selectFields = [
    ...new Set(['id', ...cols.map((c) => c.field)]),
  ] as (keyof E & string)[];

  const batches = repo.streamKeyset(query.where, {
    select: selectFields,
    batchSize: resource.export?.batchSize ?? EXPORT_STREAM_BATCH_SIZE,
    withDeleted: query.withDeleted,
  });

  await writeExportWorkbook(stream, cols, batches);
}
