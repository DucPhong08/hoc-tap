import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import * as exceljs from 'exceljs';
import type { Response } from 'express';
import type {
  EntityData,
  FilterQuery,
  RequiredEntityData,
} from '@mikro-orm/core';
import type { BaseEntity } from '@/common/entity/base.entity';
import { AppError, type ErrorDetail } from '@/common/errors/app.error';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import {
  EXPORT_STREAM_BATCH_SIZE,
  IMPORT_CHUNK_SIZE,
  MAX_IMPORT_ROWS,
} from './crud.constants';
import { CrudService } from './crud.service';
import type {
  ColumnDef,
  ImportCommitMode,
  ImportCommitResult,
  ImportConflictStrategy,
  ImportContext,
  ImportRowError,
  ImportRowReport,
  ImportValidationResult,
  ResourceDefinition,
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

function asText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return val.toISOString();
  return '';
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
>(
  resource: ResourceDefinition<E, C, U>,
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

function flattenDtoErrors(
  errors: ValidationError[],
  prefix = '',
): ImportRowError[] {
  const out: ImportRowError[] = [];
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
>(resource: ResourceDefinition<E, C, U>): Promise<Buffer> {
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

  // Ranh giới thư viện: truy cập model dataValidations của exceljs để gắn validation theo dải ô O(1)
  const validations = (
    dataSheet as unknown as {
      dataValidations: { model: Record<string, exceljs.DataValidation> };
    }
  ).dataValidations.model;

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
      // Ranh giới thư viện: tương thích kiểu Buffer<ArrayBufferLike> của Node 22 với exceljs
      await wb.xlsx.load(
        payload.buffer as unknown as Parameters<typeof wb.xlsx.load>[0],
      );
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

async function evaluateImport<
  E extends BaseEntity,
  C extends object,
  U extends object,
>(
  payload: ImportPayload,
  resource: ResourceDefinition<E, C, U>,
  service: CrudService<E, C, U>,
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

  const enumLookup = new Map<string, Map<string, string>>();
  for (const col of cols) {
    if (col.type === 'enum' && col.enumLabels) {
      const map = new Map<string, string>();
      for (const [val, label] of Object.entries(col.enumLabels)) {
        map.set(val.normalize('NFC').trim().toLowerCase(), val);
        map.set(label.normalize('NFC').trim().toLowerCase(), val);
      }
      enumLookup.set(col.field, map);
    }
  }

  const reports: ImportRowReport<C>[] = [];
  const seenKeys = new Map<string, number>();

  for (const { rowNumber, raw } of rawRows) {
    const normalized: Record<string, unknown> = {};
    const errors: ImportRowError[] = [];

    for (const col of cols) {
      const val = raw[col.field];
      if (
        val === undefined ||
        val === null ||
        (typeof val === 'string' && !val.trim())
      ) {
        if (col.required) {
          errors.push({
            field: col.field,
            code: 'REQUIRED',
            message: `${col.label} là bắt buộc`,
          });
        }
        continue;
      }

      switch (col.type) {
        case 'email':
          normalized[col.field] = asText(val)
            .normalize('NFC')
            .trim()
            .toLowerCase();
          break;
        case 'string':
          normalized[col.field] = asText(val).normalize('NFC').trim();
          break;
        case 'number': {
          const n =
            typeof val === 'number'
              ? val
              : Number(asText(val).replace(/,/g, '').trim());
          if (!Number.isFinite(n)) {
            errors.push({
              field: col.field,
              code: 'INVALID_NUMBER',
              message: `${col.label} phải là số hợp lệ`,
            });
          } else {
            normalized[col.field] = n;
          }
          break;
        }
        case 'boolean': {
          if (typeof val === 'boolean') {
            normalized[col.field] = val;
            break;
          }
          const token = asText(val).normalize('NFC').trim().toLowerCase();
          if (TRUE_TOKENS.has(token)) normalized[col.field] = true;
          else if (FALSE_TOKENS.has(token)) normalized[col.field] = false;
          else {
            errors.push({
              field: col.field,
              code: 'INVALID_BOOLEAN',
              message: `${col.label} không hợp lệ (chấp nhận Có/Không, true/false, 1/0)`,
            });
          }
          break;
        }
        case 'date': {
          const parsedDate = parseStrictDate(val);
          if (!parsedDate) {
            errors.push({
              field: col.field,
              code: 'INVALID_DATE',
              message: `${col.label} không đúng định dạng ngày hợp lệ (dd/MM/yyyy)`,
            });
          } else {
            normalized[col.field] = parsedDate;
          }
          break;
        }
        case 'enum': {
          const lookup = enumLookup.get(col.field);
          const token = asText(val).normalize('NFC').trim().toLowerCase();
          const resolved = lookup ? lookup.get(token) : asText(val).trim();
          if (!resolved) {
            errors.push({
              field: col.field,
              code: 'INVALID_ENUM',
              message: `${col.label} không thuộc danh sách giá trị cho phép`,
            });
          } else {
            normalized[col.field] = resolved;
          }
          break;
        }
      }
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
      reports.push({ rowNumber, status: 'INVALID', raw, errors });
      continue;
    }

    if (keyCols.length) {
      const compositeKey = keyCols
        .map((k) => asText(normalized[k.field]))
        .join('||');
      const firstRow = seenKeys.get(compositeKey);
      if (firstRow !== undefined) {
        reports.push({
          rowNumber,
          status: 'DUPLICATE_IN_FILE',
          raw,
          normalized: dtoInstance,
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

    reports.push({
      rowNumber,
      status: 'VALID',
      raw,
      normalized: dtoInstance,
      errors: [],
    });
  }

  // Preload bản ghi tồn tại trong DB theo lô 500 khóa (bao gồm cả bản ghi xoá mềm)
  const existing = new Map<string, E>();
  const singleKey = keyCols.length === 1 ? keyCols[0] : undefined;
  if (singleKey) {
    const keyField = singleKey.field;
    const candidateKeys = [
      ...new Set(
        reports
          .filter((r) => r.status === 'VALID' && r.normalized)
          .map((r) =>
            asText((r.normalized as Record<string, unknown>)[keyField]),
          )
          .filter(Boolean),
      ),
    ];

    for (let i = 0; i < candidateKeys.length; i += IMPORT_CHUNK_SIZE) {
      const batchKeys = candidateKeys.slice(i, i + IMPORT_CHUNK_SIZE);
      // Ranh giới ORM: truy vấn lô theo trường khóa tự nhiên đã khai báo trong ResourceDefinition
      const where = {
        [keyField]: { $in: batchKeys },
      } as unknown as FilterQuery<E>;
      const found = await service.repo.list(where, {
        limit: batchKeys.length,
        withDeleted: true,
        lean: true,
      });
      for (const entity of found) {
        // Ranh giới ORM: đọc giá trị trường khóa tự nhiên từ thực thể E
        const k = asText(
          (entity as unknown as Record<string, unknown>)[keyField],
        );
        existing.set(k, entity);
      }
    }

    for (const report of reports) {
      if (report.status !== 'VALID' || !report.normalized) continue;
      const k = asText(
        (report.normalized as Record<string, unknown>)[keyField],
      );
      if (!existing.has(k)) continue;

      if (onConflict === 'upsert') report.status = 'EXISTS_WILL_UPDATE';
      else if (onConflict === 'skip') report.status = 'EXISTS_WILL_SKIP';
      else {
        report.status = 'INVALID';
        report.errors.push({
          field: keyField,
          code: 'ALREADY_EXISTS',
          message: `${singleKey.label} "${k}" đã tồn tại trong hệ thống`,
        });
      }
    }
  }

  const candidates = reports.filter(
    (r) =>
      (r.status === 'VALID' || r.status === 'EXISTS_WILL_UPDATE') &&
      r.normalized !== undefined,
  );
  if (
    candidates.length &&
    (service.validateImportBatch || resource.import?.validateBatch)
  ) {
    const dtos = candidates.map((r) => r.normalized!);
    const ctx: ImportContext<E> = { user, existing, mode };
    const issues = [
      ...(service.validateImportBatch
        ? await service.validateImportBatch(dtos, ctx)
        : []),
      ...(resource.import?.validateBatch
        ? await resource.import.validateBatch(dtos, ctx)
        : []),
    ];
    for (const issue of issues) {
      const target = candidates[issue.rowIndex];
      if (!target) continue;
      target.status = 'INVALID';
      target.errors.push({
        field: issue.field,
        code: issue.code,
        message: issue.message,
      });
    }
  }

  let willCreate = 0;
  let willUpdate = 0;
  let willSkip = 0;
  let invalid = 0;
  for (const r of reports) {
    if (r.status === 'VALID') willCreate++;
    else if (r.status === 'EXISTS_WILL_UPDATE') willUpdate++;
    else if (r.status === 'EXISTS_WILL_SKIP') willSkip++;
    else invalid++;
  }

  const result: ImportValidationResult<C> = {
    rows: reports,
    summary: {
      total: reports.length,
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
>(
  payload: ImportPayload,
  resource: ResourceDefinition<E, C, U>,
  service: CrudService<E, C, U>,
  user: IAuthUser,
): Promise<ImportValidationResult<C>> {
  const { result } = await evaluateImport(payload, resource, service, user);
  return result;
}

export async function buildImportErrorWorkbook<
  E extends BaseEntity,
  C extends object,
  U extends object,
>(
  payload: ImportPayload,
  resource: ResourceDefinition<E, C, U>,
  service: CrudService<E, C, U>,
  user: IAuthUser,
): Promise<Buffer> {
  const { cols, result } = await evaluateImport(
    payload,
    resource,
    service,
    user,
  );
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
    const errText = row.errors.map((e) => e.message).join('; ');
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
>(
  payload: ImportPayload,
  resource: ResourceDefinition<E, C, U>,
  service: CrudService<E, C, U>,
  user: IAuthUser,
): Promise<ImportCommitResult> {
  const { keyCols, onConflict, mode, existing, result } = await evaluateImport(
    payload,
    resource,
    service,
    user,
  );

  if (mode === 'all-or-nothing' && result.summary.invalid > 0) {
    const details = result.rows
      .filter((r) => r.errors.length > 0)
      .slice(0, 20)
      .map<ErrorDetail>((r) => ({
        field: r.errors[0]?.field,
        code: r.errors[0]?.code ?? 'INVALID_ROW',
        message: `Dòng ${r.rowNumber}: ${r.errors.map((e) => e.message).join('; ')}`,
      }));
    throw AppError.unprocessable('IMPORT_VALIDATION_FAILED', details);
  }

  const createReports = result.rows.filter(
    (r) => r.status === 'VALID' && r.normalized !== undefined,
  );
  const updateReports = result.rows.filter(
    (r) => r.status === 'EXISTS_WILL_UPDATE' && r.normalized !== undefined,
  );
  const allDtos = [
    ...createReports.map((r) => r.normalized!),
    ...updateReports.map((r) => r.normalized!),
  ];

  const chunkSize = resource.import?.chunkSize ?? IMPORT_CHUNK_SIZE;
  const keyFields = keyCols.map((c) => c.field as keyof E & string);
  const singleKeyField = keyFields.length === 1 ? keyFields[0] : undefined;

  const commitSummary = await service.repo.transactional(async (tx) => {
    const ctx: ImportContext<E> = { user, tx, existing, mode };
    // Ranh giới ORM: khởi tạo mảng dữ liệu chuẩn bị ghi từ danh sách DTO đã qua kiểm tra
    let prepared = allDtos as unknown as Partial<E>[];

    if (allDtos.length && service.beforeImportSave) {
      prepared = await service.beforeImportSave(allDtos, ctx);
    }
    if (allDtos.length && resource.import?.beforeSave) {
      // Ranh giới ORM: cho phép resource hook biến đổi tiếp dữ liệu trước khi ghi lô
      prepared = await resource.import.beforeSave(
        prepared as unknown as C[],
        ctx,
      );
    }

    const toCreate = prepared.slice(0, createReports.length);
    const toUpdate = prepared.slice(createReports.length).map((row, idx) => {
      const dto = updateReports[idx]?.normalized as
        | Record<string, unknown>
        | undefined;
      const prev =
        singleKeyField && dto
          ? existing.get(asText(dto[singleKeyField]))
          : undefined;
      return {
        ...(prev && { id: prev.id, createdAt: prev.createdAt }),
        ...row,
        updatedAt: new Date(),
        ...(service.repo.supportsSoftDelete && { deletedAt: null }),
      } as Partial<E>;
    });

    if (keyFields.length > 0 && onConflict === 'upsert') {
      const merged = [...toCreate, ...toUpdate] as EntityData<E>[];
      if (merged.length) {
        await service.repo.upsertMany(merged, keyFields, { tx, chunkSize });
      }
    } else {
      if (toCreate.length) {
        // Ranh giới ORM: chuyển mảng bản ghi hợp lệ đã qua CreateDto/beforeSave sang RequiredEntityData<E>[]
        await service.repo.insertMany(
          toCreate as unknown as RequiredEntityData<E>[],
          { tx, chunkSize },
        );
      }
      if (toUpdate.length && keyFields.length > 0) {
        await service.repo.upsertMany(toUpdate as EntityData<E>[], keyFields, {
          tx,
          chunkSize,
        });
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
>(
  res: Response,
  rawQuery: Record<string, unknown>,
  resource: ResourceDefinition<E, C, U>,
  service: CrudService<E, C, U>,
  user?: IAuthUser,
): Promise<void> {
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
  for await (const batch of service.repo.streamKeyset(q.where, {
    select: selectFields,
    batchSize: resource.export?.batchSize ?? EXPORT_STREAM_BATCH_SIZE,
    withDeleted: q.withDeleted,
  })) {
    for (const entity of batch) {
      // Ranh giới ORM: trích xuất giá trị từng cột theo tên trường trên thực thể E
      const rec = entity as unknown as Record<string, unknown>;
      const rowValues: Record<string, unknown> = {};
      for (const col of cols) {
        const val = rec[col.field];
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
