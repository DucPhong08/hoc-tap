import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import * as exceljs from 'exceljs';
import type { Response } from 'express';
import type { BaseEntity } from '@/common/entity/base.entity';
import { AppError, type ErrorDetail } from '@/common/errors/app.error';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import type { BaseRepository } from './base.repository';
import {
  EXPORT_STREAM_BATCH_SIZE,
  IMPORT_CHUNK_SIZE,
  MAX_IMPORT_ROWS,
} from './crud.constants';
import type {
  ColumnDef,
  ImportCommitMode,
  ImportCommitResult,
  ImportConflictStrategy,
  ImportContext,
  ImportRow,
  ImportValidationResult,
  ResourceDefinition,
  RowIssue,
} from './crud.types';
import { parseQuery } from './query-parser';

export interface ResolvedColumn extends ColumnDef {
  field: string;
  order: number;
  width: number;
}

export interface ImportPayload {
  buffer?: Buffer;
  rows?: Record<string, unknown>[];
  onConflict?: ImportConflictStrategy;
  mode?: ImportCommitMode;
}

export const EXCEL_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const TRUE_TOKENS = new Set(['true', '1', 'x', 'yes', 'có', 'co']);
const FALSE_TOKENS = new Set(['false', '0', '', 'no', 'không', 'khong']);

/** Ranh giới đọc thuộc tính động theo tên trường metadata trên object đã xác thực. */
function readProp(target: object, key: string): unknown {
  return (target as Record<string, unknown>)[key];
}

function asText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return val.toISOString();
  return '';
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

export function setWorkbookHeaders(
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

export function escapeFormula(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return /^[=+\-@]/.test(value.trimStart()) || /^[\t\r]/.test(value)
    ? `'${value}`
    : value;
}

export function resolveColumns<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  resource: ResourceDefinition<E, C, U, Q>,
  mode: 'import' | 'export',
): ResolvedColumn[] {
  const entries = Object.entries(resource.columns ?? {}) as Array<
    [string, ColumnDef | undefined]
  >;

  return entries
    .filter((entry): entry is [string, ColumnDef] => {
      const col = entry[1];
      if (!col) return false;
      return mode === 'export'
        ? col.export !== false && !col.sensitive
        : col.import !== false;
    })
    .map(([field, col], idx) => ({
      ...col,
      field,
      order: col.order ?? idx + 1,
      width:
        col.width ??
        (col.type === 'date'
          ? 18
          : col.type === 'boolean'
            ? 14
            : Math.max(18, col.label.length + 5)),
      example: col.sensitive ? undefined : col.example,
    }))
    .sort((a, b) => a.order - b.order);
}

function colLetter(colIdx1Based: number): string {
  let n = colIdx1Based;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function unwrapCell(val: exceljs.CellValue): unknown {
  if (val === null || val === undefined) return undefined;
  if (val instanceof Date || typeof val !== 'object') return val;
  if ('result' in val) return val.result ?? undefined;
  if ('richText' in val && Array.isArray(val.richText)) {
    return val.richText.map((part) => part.text).join('');
  }
  if ('text' in val && typeof val.text === 'string') return val.text;
  return undefined;
}

function parseStrictDate(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1) {
    const d = new Date(Math.round((raw - 25569) * 86_400_000));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (dmy) {
    const [day, month, year] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
    const d = new Date(Date.UTC(year, month - 1, day));
    return d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
      ? d
      : null;
  }
  const iso = new Date(text);
  return Number.isNaN(iso.getTime()) ? null : iso;
}

function flattenDtoErrors(errors: ValidationError[], prefix = ''): RowIssue[] {
  const out: RowIssue[] = [];
  for (const err of errors) {
    const field = prefix ? `${prefix}.${err.property}` : err.property;
    if (err.constraints) {
      for (const [code, message] of Object.entries(err.constraints)) {
        out.push({ field, code, message });
      }
    }
    if (err.children?.length) {
      out.push(...flattenDtoErrors(err.children, field));
    }
  }
  return out;
}

export async function buildImportTemplate<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(resource: ResourceDefinition<E, C, U, Q>): Promise<Buffer> {
  const cols = resolveColumns(resource, 'import');
  if (!cols.length) throw AppError.badRequest('IMPORT_COLUMNS_NOT_CONFIGURED');

  const wb = new exceljs.Workbook();
  const dataSheet = wb.addWorksheet('Dữ liệu', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const guideSheet = wb.addWorksheet('Hướng dẫn', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const enumSheet = wb.addWorksheet('_Enums', { state: 'veryHidden' });

  dataSheet.columns = cols.map((col) => ({
    header: `${col.label}${col.required ? ' *' : ''}`,
    key: col.field,
    width: col.width,
  }));
  dataSheet.getRow(1).font = { bold: true };

  if (cols.some((c) => c.example !== undefined)) {
    const sample: Record<string, unknown> = {};
    for (const col of cols) {
      if (col.example !== undefined) {
        const key = asText(col.example);
        sample[col.field] =
          col.type === 'enum' && col.enumLabels?.[key]
            ? col.enumLabels[key]
            : col.example;
      }
    }
    dataSheet.addRow(sample);
  }

  const dvContainer = readProp(dataSheet, 'dataValidations') as
    | { model: Record<string, exceljs.DataValidation> }
    | undefined;
  const validations = dvContainer?.model ?? {};

  let enumColIdx = 1;
  cols.forEach((col, idx) => {
    const options =
      col.type === 'enum' && col.enumLabels
        ? Object.values(col.enumLabels)
        : col.type === 'boolean'
          ? ['Có', 'Không']
          : null;
    if (!options?.length) return;

    const refLetter = colLetter(enumColIdx++);
    options.forEach((opt, rowIdx) => {
      enumSheet.getCell(`${refLetter}${rowIdx + 1}`).value = opt;
    });
    const targetLetter = colLetter(idx + 1);
    validations[`${targetLetter}2:${targetLetter}${MAX_IMPORT_ROWS + 1}`] = {
      type: 'list',
      allowBlank: !col.required,
      formulae: [`'_Enums'!$${refLetter}$1:$${refLetter}$${options.length}`],
    };
  });

  guideSheet.columns = [
    { header: 'Tên cột', key: 'label', width: 26 },
    { header: 'Mã trường', key: 'field', width: 20 },
    { header: 'Bắt buộc', key: 'required', width: 14 },
    { header: 'Khóa định danh', key: 'key', width: 16 },
    { header: 'Kiểu & Giá trị hợp lệ', key: 'rule', width: 44 },
  ];
  guideSheet.getRow(1).font = { bold: true };
  for (const col of cols) {
    guideSheet.addRow({
      label: col.label,
      field: col.field,
      required: col.required ? 'Có' : 'Không',
      key: col.key ? 'Có' : 'Không',
      rule:
        col.type === 'enum' && col.enumLabels
          ? `Chọn một trong: ${Object.values(col.enumLabels).join(', ')}`
          : col.type === 'date'
            ? 'Ngày định dạng dd/MM/yyyy'
            : col.type === 'boolean'
              ? 'Có / Không (hoặc true / false / 1 / 0)'
              : col.type,
    });
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function extractRawRows(
  payload: ImportPayload,
  cols: ResolvedColumn[],
): Promise<Array<{ rowNumber: number; raw: Record<string, unknown> }>> {
  if (payload.buffer !== undefined) {
    if (!payload.buffer.length) throw AppError.badRequest('IMPORT_EMPTY_FILE');
    const wb = new exceljs.Workbook();
    try {
      await wb.xlsx.load(toArrayBuffer(payload.buffer));
    } catch {
      throw AppError.badRequest('INVALID_EXCEL_FILE');
    }

    const sheet = wb.worksheets[0];
    if (!sheet || sheet.rowCount < 2) {
      throw AppError.badRequest('IMPORT_EMPTY_FILE');
    }

    const normHeader = (s: string) =>
      s.replace(/\*+$/, '').normalize('NFC').trim().toLowerCase();
    const byHeader = new Map<string, ResolvedColumn>();
    for (const col of cols) {
      byHeader.set(normHeader(col.label), col);
      byHeader.set(normHeader(col.field), col);
    }

    const colIndexMap = new Map<number, ResolvedColumn>();
    sheet.getRow(1).eachCell((cell, colNumber) => {
      const key = normHeader(asText(unwrapCell(cell.value)));
      if (!key || key === 'lỗi' || key === 'error') return;
      const matched = byHeader.get(key);
      if (matched) colIndexMap.set(colNumber, matched);
    });

    const mapped = new Set([...colIndexMap.values()].map((c) => c.field));
    const missing = cols.filter((c) => c.required && !mapped.has(c.field));
    if (!colIndexMap.size || missing.length) {
      throw AppError.badRequest(
        'IMPORT_INVALID_HEADERS',
        missing.map<ErrorDetail>((c) => ({
          field: c.field,
          code: 'MISSING_HEADER',
          message: `Thiếu cột bắt buộc "${c.label}"`,
        })),
      );
    }

    const out: Array<{ rowNumber: number; raw: Record<string, unknown> }> = [];
    for (let r = 2; r <= sheet.rowCount; r++) {
      const excelRow = sheet.getRow(r);
      const record: Record<string, unknown> = {};
      let hasValue = false;
      for (const [colIdx, col] of colIndexMap.entries()) {
        const val = unwrapCell(excelRow.getCell(colIdx).value);
        if (
          val !== undefined &&
          val !== null &&
          !(typeof val === 'string' && !val.trim())
        ) {
          hasValue = true;
          record[col.field] = val;
        }
      }
      if (hasValue) out.push({ rowNumber: r, raw: record });
    }

    if (!out.length) throw AppError.badRequest('IMPORT_EMPTY_FILE');
    if (out.length > MAX_IMPORT_ROWS) {
      throw AppError.badRequest('IMPORT_MAX_ROWS_EXCEEDED');
    }
    return out;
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

function normalizeCellValue(
  val: unknown,
  col: ResolvedColumn,
  enumLookup?: Map<string, string>,
): { value?: unknown; error?: RowIssue } {
  switch (col.type) {
    case 'email':
      return { value: asText(val).normalize('NFC').trim().toLowerCase() };
    case 'string':
      return { value: asText(val).normalize('NFC').trim() };
    case 'number': {
      const n =
        typeof val === 'number'
          ? val
          : Number(asText(val).replace(/,/g, '').trim());
      return Number.isFinite(n)
        ? { value: n }
        : {
            error: {
              field: col.field,
              code: 'INVALID_NUMBER',
              message: `${col.label} phải là số hợp lệ`,
            },
          };
    }
    case 'boolean': {
      if (typeof val === 'boolean') return { value: val };
      const token = asText(val).normalize('NFC').trim().toLowerCase();
      if (TRUE_TOKENS.has(token)) return { value: true };
      if (FALSE_TOKENS.has(token)) return { value: false };
      return {
        error: {
          field: col.field,
          code: 'INVALID_BOOLEAN',
          message: `${col.label} không hợp lệ (chấp nhận Có/Không, true/false, 1/0)`,
        },
      };
    }
    case 'date': {
      const d = parseStrictDate(val);
      return d
        ? { value: d }
        : {
            error: {
              field: col.field,
              code: 'INVALID_DATE',
              message: `${col.label} không đúng định dạng ngày hợp lệ (dd/MM/yyyy)`,
            },
          };
    }
    case 'enum': {
      const token = asText(val).normalize('NFC').trim().toLowerCase();
      const resolved = enumLookup ? enumLookup.get(token) : asText(val).trim();
      return resolved
        ? { value: resolved }
        : {
            error: {
              field: col.field,
              code: 'INVALID_ENUM',
              message: `${col.label} không thuộc danh sách giá trị cho phép`,
            },
          };
    }
  }
}

async function evaluateImport<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  payload: ImportPayload,
  resource: ResourceDefinition<E, C, U, Q>,
  repo: BaseRepository<E>,
  user: IAuthUser,
) {
  const cols = resolveColumns(resource, 'import');
  if (!cols.length) throw AppError.badRequest('IMPORT_COLUMNS_NOT_CONFIGURED');

  const keyCols = cols.filter((c) => c.key);
  const onConflict: ImportConflictStrategy =
    payload.onConflict ?? resource.import?.onConflict ?? 'upsert';
  const mode: ImportCommitMode =
    payload.mode ?? resource.import?.mode ?? 'all-or-nothing';

  const rawRows = await extractRawRows(payload, cols);
  const CreateDto = resource.dto?.create;

  const enumLookups = new Map<string, Map<string, string>>();
  for (const col of cols) {
    if (col.type === 'enum' && col.enumLabels) {
      const map = new Map<string, string>();
      for (const [val, label] of Object.entries(col.enumLabels)) {
        map.set(val.normalize('NFC').trim().toLowerCase(), val);
        map.set(label.normalize('NFC').trim().toLowerCase(), val);
      }
      enumLookups.set(col.field, map);
    }
  }

  let rows: ImportRow<C>[] = [];
  const seenKeys = new Map<string, number>();

  for (const { rowNumber, raw } of rawRows) {
    const normalized: Record<string, unknown> = {};
    const errors: RowIssue[] = [];

    for (const col of cols) {
      const val = raw[col.field];
      const empty =
        val === undefined ||
        val === null ||
        (typeof val === 'string' && !val.trim());
      if (empty) {
        if (col.required) {
          errors.push({
            field: col.field,
            code: 'REQUIRED',
            message: `${col.label} là bắt buộc`,
          });
        }
        continue;
      }
      const res = normalizeCellValue(val, col, enumLookups.get(col.field));
      if (res.error) errors.push(res.error);
      else normalized[col.field] = res.value;
    }

    let dtoInstance = normalized as C;
    if (!errors.length && CreateDto) {
      dtoInstance = plainToInstance(CreateDto, normalized);
      const dtoErrors = validateSync(dtoInstance as object, {
        whitelist: true,
      });
      if (dtoErrors.length) errors.push(...flattenDtoErrors(dtoErrors));
    }

    if (errors.length) {
      rows.push({ rowNumber, status: 'INVALID', raw, errors });
      continue;
    }

    if (keyCols.length) {
      const compositeKey = keyCols
        .map((k) => asText(normalized[k.field]))
        .join('||');
      const firstRow = seenKeys.get(compositeKey);
      if (firstRow !== undefined) {
        rows.push({
          rowNumber,
          status: 'DUPLICATE_IN_FILE',
          raw,
          errors: [
            {
              field: keyCols[0]?.field,
              code: 'DUPLICATE_IN_FILE',
              message: `Trùng khóa định danh trong file với dòng ${firstRow}`,
            },
          ],
        });
        continue;
      }
      seenKeys.set(compositeKey, rowNumber);
    }

    rows.push({ rowNumber, status: 'VALID', raw, data: dtoInstance });
  }

  const existing = new Map<string, E>();
  const singleKey = keyCols.length === 1 ? keyCols[0] : undefined;
  if (singleKey) {
    const keyField = singleKey.field;
    const candidateKeys = [
      ...new Set(
        rows.flatMap((r) =>
          r.status === 'VALID' ? [asText(readProp(r.data, keyField))] : [],
        ),
      ),
    ].filter(Boolean);

    for (let i = 0; i < candidateKeys.length; i += IMPORT_CHUNK_SIZE) {
      const batchKeys = candidateKeys.slice(i, i + IMPORT_CHUNK_SIZE);
      const found = await repo.getMany(
        repo.where({ [keyField]: { $in: batchKeys } }),
        { limit: batchKeys.length, withDeleted: true, lean: true },
      );
      for (const entity of found) {
        existing.set(asText(readProp(entity, keyField)), entity);
      }
    }

    rows = rows.map((row): ImportRow<C> => {
      if (row.status !== 'VALID') return row;
      const k = asText(readProp(row.data, keyField));
      const matched = existing.get(k);
      if (!matched) return row;
      if (onConflict === 'upsert') {
        return {
          rowNumber: row.rowNumber,
          status: 'EXISTS_WILL_UPDATE',
          raw: row.raw,
          data: row.data,
          existingId: matched.id,
        };
      }
      if (onConflict === 'skip') {
        return {
          rowNumber: row.rowNumber,
          status: 'EXISTS_WILL_SKIP',
          raw: row.raw,
          data: row.data,
        };
      }
      return {
        rowNumber: row.rowNumber,
        status: 'INVALID',
        raw: row.raw,
        errors: [
          {
            field: keyField,
            code: 'ALREADY_EXISTS',
            message: `${singleKey.label} "${k}" đã tồn tại trong hệ thống`,
          },
        ],
      };
    });
  }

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
      const ctx: ImportContext<E> = { user, existing, mode };
      const issues = await resource.import.validateBatch(candidateDtos, ctx);
      const byRowIdx = new Map<number, RowIssue[]>();
      for (const issue of issues) {
        if (issue.rowIndex === undefined) continue;
        const globalIdx = candidateIndices[issue.rowIndex];
        if (globalIdx === undefined) continue;
        const list = byRowIdx.get(globalIdx) ?? [];
        list.push(issue);
        byRowIdx.set(globalIdx, list);
      }
      rows = rows.map((r, idx) => {
        const rowIssues = byRowIdx.get(idx);
        return rowIssues?.length
          ? {
              rowNumber: r.rowNumber,
              status: 'INVALID',
              raw: r.raw,
              errors: rowIssues,
            }
          : r;
      });
    }
  }

  let willCreate = 0;
  let willUpdate = 0;
  let willSkip = 0;
  let invalid = 0;
  for (const r of rows) {
    if (r.status === 'VALID') willCreate++;
    else if (r.status === 'EXISTS_WILL_UPDATE') willUpdate++;
    else if (r.status === 'EXISTS_WILL_SKIP') willSkip++;
    else invalid++;
  }

  const result: ImportValidationResult<C> = {
    rows,
    summary: {
      total: rows.length,
      valid: willCreate + willUpdate,
      invalid,
      willCreate,
      willUpdate,
      willSkip,
    },
  };

  return { cols, keyCols, onConflict, mode, existing, result };
}

export async function validateImport<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  payload: ImportPayload,
  resource: ResourceDefinition<E, C, U, Q>,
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
  resource: ResourceDefinition<E, C, U, Q>,
  repo: BaseRepository<E>,
  user: IAuthUser,
): Promise<Buffer> {
  const { cols, result } = await evaluateImport(payload, resource, repo, user);
  const wb = new exceljs.Workbook();
  const sheet = wb.addWorksheet('Dữ liệu', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    ...cols.map((col) => ({
      header: `${col.label}${col.required ? ' *' : ''}`,
      key: col.field,
      width: col.width,
    })),
    { header: 'Lỗi', key: '__errors__', width: 45 },
  ];

  const errFill: exceljs.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFFFC7CE' },
  };
  const header = sheet.getRow(1);
  header.font = { bold: true };
  const errHeaderCell = header.getCell(cols.length + 1);
  errHeaderCell.font = { bold: true, color: { argb: 'FF9C0006' } };
  errHeaderCell.fill = errFill;

  for (const row of result.rows) {
    const outRow: Record<string, unknown> = {};
    for (const col of cols) {
      outRow[col.field] = escapeFormula(row.raw[col.field] ?? '');
    }
    const errList =
      row.status === 'INVALID' || row.status === 'DUPLICATE_IN_FILE'
        ? row.errors
        : [];
    const errText = errList.map((e) => e.message).join('; ');
    outRow.__errors__ = escapeFormula(errText);
    const added = sheet.addRow(outRow);
    if (errText) {
      const errCell = added.getCell(cols.length + 1);
      errCell.font = { color: { argb: 'FF9C0006' } };
      errCell.fill = errFill;
    }
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function commitImport<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(
  payload: ImportPayload,
  resource: ResourceDefinition<E, C, U, Q>,
  repo: BaseRepository<E>,
  user: IAuthUser,
): Promise<ImportCommitResult> {
  const { keyCols, onConflict, mode, existing, result } = await evaluateImport(
    payload,
    resource,
    repo,
    user,
  );

  if (mode === 'all-or-nothing' && result.summary.invalid > 0) {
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
      const existingId = updateRows[idx]?.existingId;
      const prev = existingId ? existingById.get(existingId) : undefined;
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

export async function streamExportWorkbook<
  E extends BaseEntity,
  C extends object,
  U extends object,
  Q extends object,
>(params: {
  res: Response;
  rawQuery: Record<string, unknown>;
  resource: ResourceDefinition<E, C, U, Q>;
  repo: BaseRepository<E>;
  user?: IAuthUser;
}): Promise<void> {
  const { res, rawQuery, resource, repo, user } = params;
  const cols = resolveColumns(resource, 'export');
  if (!cols.length) throw AppError.badRequest('EXPORT_COLUMNS_NOT_CONFIGURED');

  const q = parseQuery(rawQuery, resource, user);
  setWorkbookHeaders(res, resource.export?.fileName ?? `${resource.path}.xlsx`);

  const wb = new exceljs.stream.xlsx.WorkbookWriter({
    stream: res,
    useStyles: true,
  });
  const sheet = wb.addWorksheet('Dữ liệu');
  sheet.columns = cols.map((col) => ({
    header: col.label,
    key: col.field,
    width: col.width,
  }));
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  headerRow.commit();

  const selectFields = [
    ...new Set(['id', ...cols.map((c) => c.field)]),
  ] as (keyof E & string)[];

  const pad = (n: number) => String(n).padStart(2, '0');
  for await (const batch of repo.streamKeyset(q.where, {
    select: selectFields,
    batchSize: resource.export?.batchSize ?? EXPORT_STREAM_BATCH_SIZE,
    withDeleted: q.withDeleted,
  })) {
    for (const entity of batch) {
      const rowValues: Record<string, unknown> = {};
      for (const col of cols) {
        const val = readProp(entity, col.field);
        if (val === null || val === undefined) {
          rowValues[col.field] = '';
        } else if (col.type === 'boolean') {
          rowValues[col.field] = val ? 'Có' : 'Không';
        } else if (col.type === 'enum') {
          const key = asText(val);
          rowValues[col.field] = escapeFormula(col.enumLabels?.[key] ?? key);
        } else if (col.type === 'date') {
          const d = val instanceof Date ? val : new Date(asText(val));
          if (Number.isNaN(d.getTime())) rowValues[col.field] = '';
          else {
            const base = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
            rowValues[col.field] = col.format?.includes('HH:mm')
              ? `${base} ${pad(d.getHours())}:${pad(d.getMinutes())}`
              : base;
          }
        } else {
          rowValues[col.field] = escapeFormula(val);
        }
      }
      sheet.addRow(rowValues).commit();
    }
  }

  await wb.commit();
}
