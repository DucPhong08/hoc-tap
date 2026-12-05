import { Inject, type Provider, type Type } from '@nestjs/common';
import { getMikroORMToken } from '@mikro-orm/nestjs';
import type {
  QueryBuilder as SqlQueryBuilder,
  SqlEntityManager,
} from '@mikro-orm/postgresql';
import {
  EntityManager,
  MikroORM,
  RequestContext,
  wrap,
  type AnyEntity,
  type EntityClass,
  type EntityData,
  type FilterQuery,
  type FindOptions,
  type RequiredEntityData,
} from '@mikro-orm/core';
import {
  BaseEntity,
  SOFT_DELETE_FILTER,
  type SoftDeletableEntity,
} from '@/common/entity/base.entity';
import { AppError } from '@/common/errors/app.error';
import { contextOf } from '@/database/entity-registry';
import {
  DEFAULT_LIMIT,
  DEFAULT_MANY_LIMIT,
  DEFAULT_PAGE,
  EXPORT_STREAM_BATCH_SIZE,
  IMPORT_CHUNK_SIZE,
} from './crud.constants';
import type {
  BulkResult,
  DeleteOptions,
  PageOptions,
  PageResult,
  ReadOptions,
  WriteOptions,
} from './crud.types';

export const getRepoToken = (entity: EntityClass<AnyEntity>): string =>
  `BaseRepository:${entity.name}`;

export const InjectRepo = (
  entity: EntityClass<AnyEntity>,
): ParameterDecorator => Inject(getRepoToken(entity));

export const provideRepo = <E extends BaseEntity>(
  entity: Type<E>,
): Provider => ({
  provide: getRepoToken(entity),
  useFactory: (orm: MikroORM) => new BaseRepository<E>(orm.em, entity),
  inject: [getMikroORMToken(contextOf(entity))],
});

export class BaseRepository<E extends BaseEntity> {
  public readonly supportsSoftDelete: boolean;

  constructor(
    protected readonly rootEm: EntityManager,
    public readonly entityClass: Type<E>,
  ) {
    const meta = rootEm.getMetadata().get(entityClass.name);
    this.supportsSoftDelete = 'deletedAt' in meta.properties;
  }

  fork(): EntityManager {
    return this.rootEm.fork({ clear: true });
  }

  getEm(tx?: EntityManager): EntityManager {
    if (tx) return tx;
    return (
      RequestContext.getEntityManager(this.rootEm.name) ?? this.rootEm.fork()
    );
  }

  protected em(tx?: EntityManager): EntityManager {
    return this.getEm(tx);
  }

  transactional<T>(
    fn: (tx: EntityManager) => Promise<T>,
    existingTx?: EntityManager,
  ): Promise<T> {
    if (existingTx) return fn(existingTx);
    return this.em().transactional(fn);
  }

  /** Tạo SQL QueryBuilder gắn sẵn vào transaction / RequestContext hiện tại. */
  qb<Alias extends string = string>(
    alias?: Alias,
    tx?: EntityManager,
  ): SqlQueryBuilder<E, Alias> {
    // Ranh giới ORM: thu hẹp EntityManager sang SqlEntityManager khi context chạy trên PostgreSQL
    const em = this.em(tx) as unknown as Partial<SqlEntityManager>;
    if (typeof em.createQueryBuilder !== 'function') {
      throw AppError.badRequest('QUERY_BUILDER_REQUIRES_SQL_DRIVER');
    }
    return em.createQueryBuilder(this.entityClass, alias);
  }

  /** Thực thi câu SQL tham số hoá (`?`), tự động tham gia cùng transaction `tx` nếu có. */
  raw<R = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
    tx?: EntityManager,
  ): Promise<R[]> {
    const em = this.em(tx);
    return em
      .getConnection()
      .execute<R[]>(sql, [...params], 'all', em.getTransactionContext());
  }

  byIds(ids: string[]): FilterQuery<E> {
    // Ranh giới ORM: ánh xạ điều kiện $in trên khóa chính id của BaseEntity sang FilterQuery<E>
    return { id: { $in: ids } } as unknown as FilterQuery<E>;
  }

  byId(id: string): FilterQuery<E> {
    // Ranh giới ORM: ánh xạ khóa chính id của BaseEntity sang FilterQuery<E>
    return { id } as unknown as FilterQuery<E>;
  }

  private buildFindOptions(opts?: ReadOptions<E>): FindOptions<E> {
    const findOpts: FindOptions<E> = {};
    if (opts?.select?.length) {
      // Ranh giới ORM: ánh xạ danh sách cột keyof E sang AutoPath của MikroORM
      findOpts.fields = [...opts.select] as unknown as FindOptions<E>['fields'];
    }
    if (opts?.populate) {
      // Ranh giới ORM: chuyển cấu hình populate động sang PopulateHint của MikroORM
      findOpts.populate =
        opts.populate as unknown as FindOptions<E>['populate'];
    }
    if (opts?.sort) {
      findOpts.orderBy = opts.sort as FindOptions<E>['orderBy'];
    }
    if (opts?.limit !== undefined) {
      findOpts.limit = opts.limit;
    }
    if (opts?.lean) {
      findOpts.disableIdentityMap = true;
    }
    if (this.supportsSoftDelete && opts?.withDeleted) {
      findOpts.filters = { [SOFT_DELETE_FILTER]: false };
    }
    return findOpts;
  }

  async findById(id: string, opts?: ReadOptions<E>): Promise<E | null> {
    // Ranh giới ORM: thu hẹp kiểu Loaded<E> của MikroORM về thực thể E
    return this.em(opts?.tx).findOne<E, never, '*', never>(
      this.entityClass,
      this.byId(id),
      this.buildFindOptions(opts),
    ) as Promise<E | null>;
  }

  async getById(id: string, opts?: ReadOptions<E>): Promise<E> {
    const entity = await this.findById(id, opts);
    if (!entity) throw AppError.notFound('RECORD_NOT_FOUND');
    return entity;
  }

  async findOne(
    where: FilterQuery<E>,
    opts?: ReadOptions<E>,
  ): Promise<E | null> {
    // Ranh giới ORM: thu hẹp kiểu Loaded<E> của MikroORM về thực thể E
    return this.em(opts?.tx).findOne<E, never, '*', never>(
      this.entityClass,
      where,
      this.buildFindOptions(opts),
    ) as Promise<E | null>;
  }

  async list(where: FilterQuery<E> = {}, opts?: ReadOptions<E>): Promise<E[]> {
    const limit = opts?.limit ?? DEFAULT_MANY_LIMIT;
    // Ranh giới ORM: thu hẹp mảng Loaded<E>[] của MikroORM về E[]
    return this.em(opts?.tx).find<E, never, '*', never>(
      this.entityClass,
      where,
      this.buildFindOptions({ ...opts, limit }),
    ) as Promise<E[]>;
  }

  async paginate(
    where: FilterQuery<E> = {},
    opts?: PageOptions<E>,
  ): Promise<PageResult<E>> {
    const page = opts?.page ?? DEFAULT_PAGE;
    const limit = opts?.limit ?? DEFAULT_LIMIT;
    const offset = (page - 1) * limit;
    const em = this.em(opts?.tx);
    const baseOpts = this.buildFindOptions({
      ...opts,
      sort: opts?.sort ?? { createdAt: 'desc', id: 'asc' },
    });

    if (opts?.withTotal === false) {
      const rows = (await em.find<E, never, '*', never>(
        this.entityClass,
        where,
        {
          ...baseOpts,
          limit: limit + 1,
          offset,
        },
      )) as E[];
      const hasNext = rows.length > limit;
      const data = hasNext ? rows.slice(0, limit) : rows;
      return {
        data,
        total: -1,
        page,
        limit,
        totalPages: -1,
        hasNext,
      };
    }

    const [rawData, total] = await em.findAndCount<E, never, '*', never>(
      this.entityClass,
      where,
      {
        ...baseOpts,
        limit,
        offset,
      },
    );
    const data = rawData as E[];

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNext: page * limit < total,
    };
  }

  async count(
    where: FilterQuery<E> = {},
    opts?: ReadOptions<E>,
  ): Promise<number> {
    return this.em(opts?.tx).count(
      this.entityClass,
      where,
      this.supportsSoftDelete && opts?.withDeleted
        ? { filters: { [SOFT_DELETE_FILTER]: false } }
        : undefined,
    );
  }

  async exists(where: FilterQuery<E>, opts?: ReadOptions<E>): Promise<boolean> {
    return (await this.count(where, opts)) > 0;
  }

  async create(data: RequiredEntityData<E>, opts?: WriteOptions): Promise<E> {
    const em = this.em(opts?.tx);
    const entity = em.create<E>(this.entityClass, data);
    await em.persistAndFlush(entity);
    return entity;
  }

  async insertMany(
    rows: RequiredEntityData<E>[],
    opts?: WriteOptions & { chunkSize?: number },
  ): Promise<BulkResult> {
    if (!rows.length) return { count: 0 };
    const chunkSize = opts?.chunkSize ?? IMPORT_CHUNK_SIZE;

    return this.transactional(async (tx) => {
      for (let i = 0; i < rows.length; i += chunkSize) {
        const entities = rows.slice(i, i + chunkSize).map((row) =>
          tx.create<E>(this.entityClass, row, {
            managed: false,
            partial: true,
          }),
        );
        await tx.insertMany(this.entityClass, entities);
      }
      return { count: rows.length };
    }, opts?.tx);
  }

  async upsertMany(
    rows: EntityData<E>[],
    conflictFields: (keyof E & string)[],
    opts?: WriteOptions & { chunkSize?: number },
  ): Promise<BulkResult> {
    if (!rows.length) return { count: 0 };
    const chunkSize = opts?.chunkSize ?? IMPORT_CHUNK_SIZE;

    return this.transactional(async (tx) => {
      for (let i = 0; i < rows.length; i += chunkSize) {
        const entities = rows.slice(i, i + chunkSize).map((row) =>
          tx.create<E>(this.entityClass, row as RequiredEntityData<E>, {
            managed: false,
            partial: true,
          }),
        );
        await tx.upsertMany(this.entityClass, entities, {
          batchSize: chunkSize,
          onConflictFields: conflictFields,
          onConflictAction: 'merge',
          // Ranh giới ORM: giữ nguyên khóa chính id và mốc createdAt của bản ghi gốc khi merge theo natural key
          onConflictExcludeFields: ['id', 'createdAt'] as unknown as never[],
        });
      }
      return { count: rows.length };
    }, opts?.tx);
  }

  async updateOne(
    where: FilterQuery<E>,
    data: EntityData<E>,
    opts?: WriteOptions,
  ): Promise<E | null> {
    const em = this.em(opts?.tx);
    const entity = (await em.findOne<E, never, '*', never>(
      this.entityClass,
      where,
    )) as E | null;
    if (!entity) return null;

    // Ranh giới ORM: gán các trường cập nhật đã qua allowlist DTO vào wrapped entity của MikroORM
    wrap(entity).assign(
      data as unknown as Parameters<ReturnType<typeof wrap<E>>['assign']>[0],
      { onlyProperties: true },
    );
    await em.flush();
    return entity;
  }

  async updateById(
    id: string,
    data: EntityData<E>,
    opts?: WriteOptions,
  ): Promise<E | null> {
    return this.updateOne(this.byId(id), data, opts);
  }

  async updateMany(
    where: FilterQuery<E>,
    data: EntityData<E>,
    opts?: WriteOptions,
  ): Promise<BulkResult> {
    const count = await this.em(opts?.tx).nativeUpdate(
      this.entityClass,
      where,
      {
        ...data,
        updatedAt: new Date(),
      } as EntityData<E>,
    );
    return { count };
  }

  async deleteMany(
    where: FilterQuery<E>,
    opts?: DeleteOptions,
  ): Promise<BulkResult> {
    const em = this.em(opts?.tx);
    if (this.supportsSoftDelete && !opts?.hard) {
      const now = new Date();
      const count = await em.nativeUpdate(
        this.entityClass,
        where,
        // Ranh giới ORM: cập nhật deletedAt nguyên tử cho thực thể kế thừa SoftDeletableEntity
        {
          deletedAt: now,
          updatedAt: now,
        } as unknown as EntityData<E>,
      );
      return { count };
    }

    const count = await em.nativeDelete(this.entityClass, where);
    return { count };
  }

  async deleteOne(
    where: FilterQuery<E>,
    opts?: DeleteOptions,
  ): Promise<boolean> {
    const { count } = await this.deleteMany(where, opts);
    return count > 0;
  }

  async deleteById(id: string, opts?: DeleteOptions): Promise<boolean> {
    return this.deleteOne(this.byId(id), opts);
  }

  async restore(id: string, opts?: WriteOptions): Promise<E | null> {
    if (!this.supportsSoftDelete) return null;
    const em = this.em(opts?.tx);
    const count = await em.nativeUpdate(
      this.entityClass,
      // Ranh giới ORM: lọc bản ghi đã xoá mềm (deletedAt != null) trên generic E
      { id, deletedAt: { $ne: null } } as unknown as FilterQuery<E>,
      // Ranh giới ORM: đặt lại deletedAt = null trên thực thể SoftDeletableEntity
      {
        deletedAt: null,
        updatedAt: new Date(),
      } as unknown as EntityData<E>,
      { filters: { [SOFT_DELETE_FILTER]: false } },
    );
    if (count === 0) return null;
    return em.findOne(this.entityClass, this.byId(id)) as Promise<E | null>;
  }

  async *streamKeyset(
    where: FilterQuery<E> = {},
    opts?: Omit<ReadOptions<E>, 'sort' | 'limit'> & { batchSize?: number },
  ): AsyncGenerator<E[], void, unknown> {
    const batchSize = opts?.batchSize ?? EXPORT_STREAM_BATCH_SIZE;
    const em = opts?.tx ?? this.fork();
    let cursorId: string | undefined;

    while (true) {
      const batchWhere = cursorId
        ? // Ranh giới ORM: điều kiện phân trang keyset id > cursorId trên generic E
          ({
            $and: [where, { id: { $gt: cursorId } }],
          } as unknown as FilterQuery<E>)
        : where;
      const batch = (await em.find<E, never, '*', never>(
        this.entityClass,
        batchWhere,
        this.buildFindOptions({
          ...opts,
          sort: { id: 'asc' },
          limit: batchSize,
          lean: true,
        }),
      )) as E[];
      if (!batch.length) break;
      yield batch;
      const last = batch[batch.length - 1];
      if (!last || batch.length < batchSize) break;
      cursorId = last.id;
    }
  }
}

export type SoftDeleteEntityConstraint = SoftDeletableEntity;
