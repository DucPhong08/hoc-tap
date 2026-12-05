import type { FilterQuery } from '@mikro-orm/core';
import type { BaseEntity } from '@/common/entity/base.entity';
import type { BaseRepository } from './base.repository';
import type {
  ActionContext,
  BulkResult,
  PageResult,
  QueryOptions,
} from './crud.types';

export abstract class CrudService<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
> {
  constructor(public readonly repo: BaseRepository<E>) {}

  getPage(
    where: FilterQuery<E> = {},
    opts?: QueryOptions<E>,
  ): Promise<PageResult<E>> {
    return this.repo.getPage(where, opts);
  }

  getMany(where: FilterQuery<E> = {}, opts?: QueryOptions<E>): Promise<E[]> {
    return this.repo.getMany(where, opts);
  }

  findOne(where: FilterQuery<E>, opts?: QueryOptions<E>): Promise<E | null> {
    return this.repo.findOne(where, opts);
  }

  getOne(where: FilterQuery<E>, opts?: QueryOptions<E>): Promise<E> {
    return this.repo.getOne(where, opts);
  }

  getById(id: string, opts?: QueryOptions<E>): Promise<E> {
    return this.repo.getById(id, opts);
  }

  create(dto: C, ctx?: ActionContext): Promise<E> {
    return this.repo.create(dto, ctx);
  }

  updateById(id: string, dto: U, ctx?: ActionContext): Promise<E> {
    return this.repo.updateById(id, dto, ctx);
  }

  updateOne(where: FilterQuery<E>, dto: U, ctx?: ActionContext): Promise<E> {
    return this.repo.updateOne(where, dto, ctx);
  }

  updateMany(
    where: FilterQuery<E>,
    dto: U,
    ctx?: ActionContext,
  ): Promise<BulkResult> {
    return this.repo.updateMany(where, dto, ctx);
  }

  deleteById(id: string, ctx?: ActionContext): Promise<void> {
    return this.repo.deleteById(id, ctx);
  }

  deleteOne(where: FilterQuery<E>, ctx?: ActionContext): Promise<void> {
    return this.repo.deleteOne(where, ctx);
  }

  deleteMany(where: FilterQuery<E>, ctx?: ActionContext): Promise<BulkResult> {
    return this.repo.deleteMany(where, ctx);
  }

  restore(id: string, ctx?: ActionContext): Promise<E> {
    return this.repo.restore(id, ctx);
  }
}
