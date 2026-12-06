import type { Type } from '@nestjs/common';
import { OmitType, PartialType, PickType } from '@nestjs/swagger';
import { MetadataStorage, type EntityProperty } from '@mikro-orm/core';
import { Type as TransformType } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

function resolveEnumItems(prop?: EntityProperty): unknown[] | null {
  if (!prop?.items) return null;
  if (Array.isArray(prop.items)) return prop.items;
  if (typeof prop.items === 'function') {
    const map = (prop.items as () => Record<string, unknown>)();
    return Object.values(map);
  }
  return null;
}

function attachPropertyValidators(
  dtoProto: object,
  entityProto: object,
  key: string,
  prop?: EntityProperty,
): void {
  const designType: unknown = Reflect.getMetadata(
    'design:type',
    entityProto,
    key,
  );
  const rawType = typeof prop?.type === 'string' ? prop.type.toLowerCase() : '';
  const isNullable = Boolean(prop?.nullable);
  const isOptional =
    isNullable || Boolean(prop?.optional) || prop?.default !== undefined;

  if (isNullable) {
    ValidateIf((_o, val) => val !== undefined && val !== null)(dtoProto, key);
  } else if (isOptional) {
    ValidateIf((_o, val) => val !== undefined)(dtoProto, key);
  }

  const enumItems = resolveEnumItems(prop);
  if (enumItems?.length) {
    IsIn(enumItems)(dtoProto, key);
    return;
  }

  if (designType === Boolean || rawType === 'boolean') {
    IsBoolean()(dtoProto, key);
    return;
  }

  if (
    designType === Number ||
    rawType === 'number' ||
    rawType === 'integer' ||
    rawType === 'smallint' ||
    rawType === 'double'
  ) {
    IsNumber()(dtoProto, key);
    return;
  }

  if (
    designType === Date ||
    rawType === 'date' ||
    rawType === 'timestamptz' ||
    rawType === 'datetime'
  ) {
    TransformType(() => Date)(dtoProto, key);
    IsDate()(dtoProto, key);
    return;
  }

  if (designType === String || rawType === 'string' || rawType === 'text') {
    IsString()(dtoProto, key);
    if (!isOptional) IsNotEmpty()(dtoProto, key);
    if (typeof prop?.length === 'number' && prop.length > 0) {
      MaxLength(prop.length)(dtoProto, key);
    }
    if (key === 'email' || key.endsWith('Email')) {
      IsEmail()(dtoProto, key);
    }
  }
}

/**
 * Tạo DTO kế thừa trực tiếp từ MikroORM Entity mà KHÔNG cần gắn class-validator lên Entity:
 * - Tự động suy luận @IsString, @IsNotEmpty, @MaxLength, @IsEmail, @IsNumber, @IsBoolean, @IsDate, @IsIn từ @Property(...)
 * - Chỉ mở đúng các trường trong `keys` cho ValidationPipe (whitelist: true), chặn đứng Mass Assignment.
 */
export function PickDto<T extends object, K extends keyof T & string>(
  EntityClass: Type<T>,
  keys: readonly K[],
): Type<Pick<T, K>> {
  const Picked = PickType(EntityClass, keys);
  const meta = MetadataStorage.getMetadataFromDecorator<T>(
    EntityClass as never,
  );
  const props = meta.properties as Record<string, EntityProperty | undefined>;

  for (const key of keys) {
    attachPropertyValidators(
      Picked.prototype as object,
      EntityClass.prototype as object,
      key,
      props[key],
    );
  }
  return Picked;
}

/**
 * Biến mọi trường của DTO thành tuỳ chọn cho thao tác cập nhật (PUT/PATCH),
 * nhưng từ chối `null` trên các cột NOT NULL (skipNullProperties: false).
 */
export function PartialDto<T extends object>(
  DtoClass: Type<T>,
): Type<Partial<T>> {
  return PartialType(DtoClass, { skipNullProperties: false });
}

/**
 * Tạo ConditionDto cho lọc/tìm kiếm và tài liệu Swagger từ Entity bằng danh sách cột loại trừ.
 */
export function OmitConditionDto<T extends object, K extends keyof T & string>(
  EntityClass: Type<T>,
  omittedKeys: readonly K[],
): Type<Partial<Omit<T, K>>> {
  return PartialType(OmitType(EntityClass, omittedKeys));
}
