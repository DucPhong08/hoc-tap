import { Injectable } from '@nestjs/common';
import type {
  EntityData,
  EntityManager,
  FilterQuery,
  RequiredEntityData,
} from '@mikro-orm/core';
import type { BaseEntity } from '@/common/entity/base.entity';
import { AppError } from '@/common/errors/app.error';
import { BaseRepository } from './base.repository';
import type {
  BulkResult,
  DeleteOptions,
  ImportContext,
  PageOptions,
  PageResult,
  ReadOptions,
  RowValidationIssue,
  ServiceContext,
} from './crud.types';

@Injectable()
export abstract class CrudService<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
> {
  constructor(public readonly repo: BaseRepository<E>) {}

  /** Hook nghiệp vụ tuỳ chọn khi kiểm tra lô dòng import (0 N+1). */
  validateImportBatch?(
    rows: C[],
    ctx: ImportContext<E>,
  ): Promise<RowValidationIssue[]> | RowValidationIssue[];

  /** Hook biến đổi dữ liệu lô trước khi ghi transaction (ví dụ băm mật khẩu hàng loạt). */
  beforeImportSave?(
    rows: C[],
    ctx: ImportContext<E>,
  ): Promise<Partial<E>[]> | Partial<E>[];

  protected withTransaction<T>(
    fn: (tx: EntityManager) => Promise<T>,
    tx?: EntityManager,
  ): Promise<T> {
    return this.repo.transactional(fn, tx);
  }

  list(
    where: FilterQuery<E> = {},
    opts?: PageOptions<E>,
  ): Promise<PageResult<E>> {
    return this.repo.paginate(where, opts);
  }

  many(where: FilterQuery<E> = {}, opts?: ReadOptions<E>): Promise<E[]> {
    return this.repo.list(where, opts);
  }

  findOne(where: FilterQuery<E>, opts?: ReadOptions<E>): Promise<E | null> {
    return this.repo.findOne(where, opts);
  }

  async getOne(where: FilterQuery<E>, opts?: ReadOptions<E>): Promise<E> {
    const entity = await this.repo.findOne(where, opts);
    if (!entity) throw AppError.notFound('RECORD_NOT_FOUND');
    return entity;
  }

  getById(id: string, opts?: ReadOptions<E>): Promise<E> {
    return this.repo.getById(id, opts);
  }

  create(dto: C, ctx?: ServiceContext): Promise<E> {
    // Ranh giới ORM: chuyển DTO đã qua ValidationPipe sang RequiredEntityData<E> của MikroORM
    return this.repo.create(dto as unknown as RequiredEntityData<E>, {
      tx: ctx?.tx,
    });
  }

  async updateById(id: string, dto: U, ctx?: ServiceContext): Promise<E> {
    const updated = await this.repo.updateById(
      id,
      // Ranh giới ORM: chuyển UpdateDto đã qua allowlist sang EntityData<E> của MikroORM
      dto as unknown as EntityData<E>,
      { tx: ctx?.tx },
    );
    if (!updated) throw AppError.notFound('RECORD_NOT_FOUND');
    return updated;
  }

  async updateOne(
    where: FilterQuery<E>,
    dto: U,
    ctx?: ServiceContext,
  ): Promise<E> {
    const updated = await this.repo.updateOne(
      where,
      // Ranh giới ORM: chuyển UpdateDto đã qua allowlist sang EntityData<E> của MikroORM
      dto as unknown as EntityData<E>,
      { tx: ctx?.tx },
    );
    if (!updated) throw AppError.notFound('RECORD_NOT_FOUND');
    return updated;
  }

  bulkUpdate(ids: string[], dto: U, ctx?: ServiceContext): Promise<BulkResult> {
    return this.repo.updateMany(
      this.repo.byIds(ids),
      // Ranh giới ORM: chuyển UpdateDto đã qua allowlist sang EntityData<E> của MikroORM
      dto as unknown as EntityData<E>,
      { tx: ctx?.tx },
    );
  }

  async deleteById(
    id: string,
    ctx?: ServiceContext & DeleteOptions,
  ): Promise<void> {
    const ok = await this.repo.deleteById(id, {
      tx: ctx?.tx,
      hard: ctx?.hard,
    });
    if (!ok) throw AppError.notFound('RECORD_NOT_FOUND');
  }

  async deleteOne(
    where: FilterQuery<E>,
    ctx?: ServiceContext & DeleteOptions,
  ): Promise<void> {
    const ok = await this.repo.deleteOne(where, {
      tx: ctx?.tx,
      hard: ctx?.hard,
    });
    if (!ok) throw AppError.notFound('RECORD_NOT_FOUND');
  }

  bulkDelete(
    ids: string[],
    ctx?: ServiceContext & DeleteOptions,
  ): Promise<BulkResult> {
    return this.repo.deleteMany(this.repo.byIds(ids), {
      tx: ctx?.tx,
      hard: ctx?.hard,
    });
  }

  async restore(id: string, ctx?: ServiceContext): Promise<E> {
    const restored = await this.repo.restore(id, { tx: ctx?.tx });
    if (!restored) throw AppError.notFound('RECORD_NOT_FOUND');
    return restored;
  }
}
