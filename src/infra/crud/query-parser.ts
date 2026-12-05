import type { FilterQuery } from '@mikro-orm/core';
import type { BaseEntity } from '@/common/entity/base.entity';
import { Role } from '@/common/constants/role.constant';
import { AppError } from '@/common/errors/app.error';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import {
  ABSOLUTE_MAX_LIMIT,
  DEFAULT_LIMIT,
  DEFAULT_MAX_LIMIT,
  DEFAULT_PAGE,
  DEFAULT_SORT_DIRECTION,
  DEFAULT_SORT_FIELD,
} from './crud.constants';
import type { ResourceDefinition } from './crud.types';

export const FILTER_OPS = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'nin',
  'like',
  'ilike',
  'between',
  'null',
] as const;

export type FilterOp = (typeof FILTER_OPS)[number];

const OP_SET = new Set<string>(FILTER_OPS);
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const BRACKET_RE = /^filter\[([^\]]+)\](?:\[([^\]]+)\])?$/;

export interface ParsedQuery<E extends BaseEntity> {
  where: FilterQuery<E>;
  sort: Record<string, 'asc' | 'desc'>;
  page: number;
  limit: number;
  withTotal: boolean;
  withDeleted: boolean;
}

export function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function parseQuery<
  E extends BaseEntity,
  C extends object,
  U extends object,
>(
  rawQuery: Record<string, unknown> | undefined,
  resource: ResourceDefinition<E, C, U>,
  user?: IAuthUser,
): ParsedQuery<E> {
  const query = rawQuery ?? {};
  const cfg = resource.query;
  const maxLimit = Math.min(
    cfg?.maxLimit ?? DEFAULT_MAX_LIMIT,
    ABSOLUTE_MAX_LIMIT,
  );
  const defaultLimit = Math.min(cfg?.defaultLimit ?? DEFAULT_LIMIT, maxLimit);

  const asText = (raw: unknown, field: string): string => {
    if (
      typeof raw === 'string' ||
      typeof raw === 'number' ||
      typeof raw === 'boolean'
    ) {
      return String(raw);
    }
    throw AppError.badRequest('VALIDATION_ERROR', [
      {
        field,
        code: 'INVALID_SCALAR',
        message: `${field} phải là giá trị đơn`,
      },
    ]);
  };

  const asScalar = (
    raw: unknown,
    field: string,
  ): string | number | boolean | null => {
    if (raw === null || typeof raw === 'number' || typeof raw === 'boolean') {
      return raw;
    }
    const str = asText(raw, field);
    if (str === 'true') return true;
    if (str === 'false') return false;
    if (str === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(str) && !/^0\d+/.test(str)) {
      const n = Number(str);
      if (Number.isSafeInteger(n) || !Number.isInteger(n)) return n;
    }
    return str;
  };

  const asBool = (raw: unknown, field: string): boolean => {
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    throw AppError.badRequest('VALIDATION_ERROR', [
      { field, code: 'INVALID_BOOLEAN', message: `${field} phải là boolean` },
    ]);
  };

  const asInt = (
    raw: unknown,
    field: string,
    min: number,
    max?: number,
  ): number => {
    const n = Number(asText(raw, field).trim());
    if (!Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
      const msg =
        max !== undefined
          ? `${field} phải trong khoảng ${min}..${max}`
          : `${field} >= ${min}`;
      throw AppError.badRequest('VALIDATION_ERROR', [
        { field, code: 'INVALID_RANGE', message: msg },
      ]);
    }
    return n;
  };

  const checkToken = (token: string, field: string): void => {
    if (!token || token.startsWith('$') || UNSAFE_KEYS.has(token)) {
      throw AppError.badRequest('QUERY_OPERATOR_NOT_ALLOWED', [
        {
          field,
          code: 'QUERY_OPERATOR_NOT_ALLOWED',
          message: 'QUERY_OPERATOR_NOT_ALLOWED',
        },
      ]);
    }
  };

  const page =
    query.page !== undefined ? asInt(query.page, 'page', 1) : DEFAULT_PAGE;
  const limit =
    query.limit !== undefined
      ? asInt(query.limit, 'limit', 1, maxLimit)
      : defaultLimit;
  const withTotal =
    query.withTotal !== undefined ? asBool(query.withTotal, 'withTotal') : true;

  const wantDeleted =
    (query.withDeleted !== undefined &&
      asBool(query.withDeleted, 'withDeleted')) ||
    (query.softDelete !== undefined && asBool(query.softDelete, 'softDelete'));
  const restoreRoles =
    resource.access?.restore ?? (resource.softDelete ? [Role.ADMIN] : []);
  const withDeleted = Boolean(
    wantDeleted &&
    resource.softDelete &&
    user &&
    restoreRoles.includes(user.role),
  );

  const filterable = new Set<string>(cfg?.filterable ?? []);
  const clauses: Record<string, unknown>[] = [];

  const addFilter = (field: string, opRaw: string, val: unknown): void => {
    checkToken(field, field);
    checkToken(opRaw, field);
    if (!OP_SET.has(opRaw)) {
      throw AppError.badRequest('QUERY_OPERATOR_NOT_ALLOWED', [
        {
          field,
          code: 'QUERY_OPERATOR_NOT_ALLOWED',
          message: 'QUERY_OPERATOR_NOT_ALLOWED',
        },
      ]);
    }
    if (!filterable.has(field)) {
      throw AppError.badRequest('QUERY_FIELD_NOT_ALLOWED', [
        {
          field,
          code: 'QUERY_FIELD_NOT_ALLOWED',
          message: 'QUERY_FIELD_NOT_ALLOWED',
        },
      ]);
    }

    const asList = () =>
      Array.isArray(val)
        ? val.map((item) => asScalar(item, field))
        : asText(val, field)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s) => asScalar(s, field));

    const op = opRaw as FilterOp;
    switch (op) {
      case 'eq':
        clauses.push({ [field]: asScalar(val, field) });
        return;
      case 'ne':
        clauses.push({ [field]: { $ne: asScalar(val, field) } });
        return;
      case 'gt':
        clauses.push({ [field]: { $gt: asScalar(val, field) } });
        return;
      case 'gte':
        clauses.push({ [field]: { $gte: asScalar(val, field) } });
        return;
      case 'lt':
        clauses.push({ [field]: { $lt: asScalar(val, field) } });
        return;
      case 'lte':
        clauses.push({ [field]: { $lte: asScalar(val, field) } });
        return;
      case 'in':
        clauses.push({ [field]: { $in: asList() } });
        return;
      case 'nin':
        clauses.push({ [field]: { $nin: asList() } });
        return;
      case 'like':
        clauses.push({
          [field]: { $like: `%${escapeLike(asText(val, field))}%` },
        });
        return;
      case 'ilike':
        clauses.push({
          [field]: { $ilike: `%${escapeLike(asText(val, field))}%` },
        });
        return;
      case 'between': {
        const bounds = asList();
        if (bounds.length !== 2 || bounds[0] === null || bounds[1] === null) {
          throw AppError.badRequest('VALIDATION_ERROR', [
            {
              field,
              code: 'INVALID_RANGE',
              message: `${field} between cần đúng 2 mốc`,
            },
          ]);
        }
        clauses.push({ [field]: { $gte: bounds[0], $lte: bounds[1] } });
        return;
      }
      case 'null':
        clauses.push({
          [field]: asBool(val, field) ? null : { $ne: null },
        });
        return;
    }
  };

  for (const [key, val] of Object.entries(query)) {
    if (val === undefined) continue;
    const match = BRACKET_RE.exec(key);
    if (match) addFilter(match[1] ?? '', match[2] ?? 'eq', val);
  }

  if (
    query.filter &&
    typeof query.filter === 'object' &&
    !Array.isArray(query.filter)
  ) {
    for (const [field, rawVal] of Object.entries(
      query.filter as Record<string, unknown>,
    )) {
      if (rawVal === undefined) continue;
      checkToken(field, field);
      if (
        rawVal !== null &&
        typeof rawVal === 'object' &&
        !Array.isArray(rawVal)
      ) {
        for (const [op, opVal] of Object.entries(
          rawVal as Record<string, unknown>,
        )) {
          if (opVal !== undefined) addFilter(field, op, opVal);
        }
        continue;
      }
      addFilter(field, 'eq', rawVal);
    }
  }

  if (typeof query.q === 'string' && query.q.trim()) {
    const searchable = cfg?.searchable ?? [];
    if (!searchable.length) {
      throw AppError.badRequest('QUERY_SEARCH_NOT_ALLOWED', [
        {
          field: 'q',
          code: 'QUERY_SEARCH_NOT_ALLOWED',
          message: 'QUERY_SEARCH_NOT_ALLOWED',
        },
      ]);
    }
    const pattern = `%${escapeLike(query.q.trim())}%`;
    clauses.push({
      $or: searchable.map((f) => ({ [f]: { $ilike: pattern } })),
    });
  }

  const where = (
    clauses.length === 0
      ? {}
      : clauses.length === 1
        ? clauses[0]
        : { $and: clauses }
  ) as FilterQuery<E>;

  const defaultSort = cfg?.defaultSort ?? {
    [DEFAULT_SORT_FIELD]: DEFAULT_SORT_DIRECTION,
  };
  const sortable = new Set<string>([
    'id',
    ...Object.keys(defaultSort),
    ...(cfg?.sortable ?? []),
  ]);

  const sort: Record<string, 'asc' | 'desc'> = {};
  if (typeof query.sort === 'string' && query.sort.trim()) {
    for (const part of query.sort.split(',')) {
      const token = part.trim();
      if (!token) continue;
      const desc = token.startsWith('-');
      const field = desc ? token.slice(1) : token;
      checkToken(field, field);
      if (!sortable.has(field)) {
        throw AppError.badRequest('QUERY_SORT_NOT_ALLOWED', [
          {
            field,
            code: 'QUERY_SORT_NOT_ALLOWED',
            message: 'QUERY_SORT_NOT_ALLOWED',
          },
        ]);
      }
      sort[field] = desc ? 'desc' : 'asc';
    }
  } else {
    for (const [field, dir] of Object.entries(defaultSort)) {
      if (dir !== undefined) sort[field] = dir === -1 ? 'desc' : 'asc';
    }
  }
  sort.id ??= 'asc';

  return { where, sort, page, limit, withTotal, withDeleted };
}
