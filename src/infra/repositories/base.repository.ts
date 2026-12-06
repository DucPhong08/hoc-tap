import { Inject, type Provider, type Type } from '@nestjs/common';
import { getMikroORMToken } from '@mikro-orm/nestjs';
import type {
  QueryBuilder as SqlQueryBuilder,
  SqlEntityManager,
} from '@mikro-orm/postgresql';
import {
  RequestContext,
  wrap,
  type AnyEntity,
  type EntityClass,
  type EntityData,
  type EntityManager,
  type FilterQuery,
  type FindOneOptions,
  type FindOneOrFailOptions,
  type FindOptions,
  type MikroORM,
  type RequiredEntityData,
} from '@mikro-orm/core';
import {
  SOFT_DELETE_FILTER,
  type BaseEntity,
} from '@/common/entity/base.entity';
import { AppError } from '@/common/errors/app.error';
import { contextOf } from '@/database/entity-registry';
import {
  DEFAULT_LIMIT,
  DEFAULT_MANY_LIMIT,
  DEFAULT_PAGE,
  EXPORT_STREAM_BATCH_SIZE,
  IMPORT_CHUNK_SIZE,
} from '@/infra/base/base.constants';
import type {
  ActionContext,
  BulkResult,
  PageResult,
  QueryOptions,
  ReadMethod,
  RepositoryConfig,
} from '@/infra/base/base.types';

type OneOpts<E extends object> = FindOneOptions<E, never, '*', never>;
type FailOpts<E extends object> = FindOneOrFailOptions<E, never, '*', never>;
type ManyOpts<E extends object> = FindOptions<E, never, '*', never>;

export const getRepoToken = (entity: EntityClass<AnyEntity>): string =>
  `BASE_REPO:${entity.name}`;

export const InjectRepo = (
  entity: EntityClass<AnyEntity>,
): ParameterDecorator => Inject(getRepoToken(entity));

export const provideRepo = <E extends BaseEntity>(
  entity: Type<E>,
  config?: RepositoryConfig,
): Provider => ({
  provide: getRepoToken(entity),
  useFactory: (orm: MikroORM) => new BaseRepository<E>(orm.em, entity, config),
  inject: [getMikroORMToken(contextOf(entity))],
});

export class BaseRepository<E extends BaseEntity> {
  readonly supportsSoftDelete: boolean;

  constructor(
    protected readonly rootEm: EntityManager,
    public readonly entityClass: Type<E>,
    protected readonly config?: RepositoryConfig,
  ) {
    const meta = rootEm.getMetadata().get(entityClass.name);
    this.supportsSoftDelete = 'deletedAt' in meta.properties;
  }

  fork(): EntityManager {
    return this.rootEm.fork({ clear: true });
  }

  protected em(tx?: EntityManager): EntityManager {
    if (tx) return tx;
    return (
      RequestContext.getEntityManager(this.rootEm.name) ?? this.rootEm.fork()
    );
  }

  transactional<T>(
    fn: (tx: EntityManager) => Promise<T>,
    existingTx?: EntityManager,
  ): Promise<T> {
    if (existingTx) return fn(existingTx);
    return this.em().transactional(fn);
  }

  /** Ranh giới chuyển đổi điều kiện trên trường cơ sở (id, deletedAt, khóa tự nhiên) sang FilterQuery<E>. */
  where(cond: Record<string, unknown>): FilterQuery<E> {
    return cond as unknown as FilterQuery<E>;
  }

  /** Ranh giới chuyển đổi payload đã xác thực sang dữ liệu thực thể MikroORM. */
  protected toEntityData(data: object): RequiredEntityData<E> {
    return data as unknown as RequiredEntityData<E>;
  }

  byId(id: string): FilterQuery<E> {
    return this.where({ id });
  }

  byIds(ids: string[]): FilterQuery<E> {
    return this.where({ id: { $in: ids } });
  }

  qb<Alias extends string = string>(
    alias?: Alias,
    tx?: EntityManager,
  ): SqlQueryBuilder<E, Alias> {
    // Ranh giới driver: kiểm tra runtime trước khi thu hẹp sang SqlEntityManager của PostgreSQL
    const em = this.em(tx) as unknown as Partial<SqlEntityManager>;
    if (typeof em.createQueryBuilder !== 'function') {
      throw AppError.badRequest('QUERY_BUILDER_REQUIRES_SQL_DRIVER');
    }
    return em.createQueryBuilder(this.entityClass, alias);
  }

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

  private findOptions<Opts = ManyOpts<E>>(
    method?: ReadMethod,
    opts?: QueryOptions<E>,
    extra?: { offset?: number },
  ): Opts {
    const populate =
      opts?.populate ?? (method ? this.config?.populate?.[method] : undefined);
    const raw: Record<string, unknown> = {
      ...(opts?.select?.length && { fields: [...opts.select] }),
      ...(populate?.length && { populate: [...populate] }),
      ...(opts?.sort && { orderBy: opts.sort }),
      ...(opts?.limit !== undefined && { limit: opts.limit }),
      ...(extra?.offset !== undefined && { offset: extra.offset }),
      ...(opts?.lean && { disableIdentityMap: true }),
      ...(this.supportsSoftDelete &&
        opts?.withDeleted && { filters: { [SOFT_DELETE_FILTER]: false } }),
    };
    // Ranh giới ORM: đóng gói tuỳ chọn đọc động (fields, populate, orderBy, filters) sang FindOptions của MikroORM
    return raw as unknown as Opts;
  }

  findById(id: string, opts?: QueryOptions<E>): Promise<E | null> {
    const opt = this.findOptions<OneOpts<E>>('getById', opts);
    return this.em(opts?.tx).findOne<E, never, '*', never>(
      this.entityClass,
      this.byId(id),
      opt,
    );
  }

  getById(id: string, opts?: QueryOptions<E>): Promise<E> {
    const opt = this.findOptions<FailOpts<E>>('getById', opts);
    return this.em(opts?.tx).findOneOrFail<E, never, '*', never>(
      this.entityClass,
      this.byId(id),
      opt,
    );
  }

  findOne(where: FilterQuery<E>, opts?: QueryOptions<E>): Promise<E | null> {
    const opt = this.findOptions<OneOpts<E>>('getOne', opts);
    return this.em(opts?.tx).findOne<E, never, '*', never>(
      this.entityClass,
      where,
      opt,
    );
  }

  getOne(where: FilterQuery<E>, opts?: QueryOptions<E>): Promise<E> {
    const opt = this.findOptions<FailOpts<E>>('getOne', opts);
    return this.em(opts?.tx).findOneOrFail<E, never, '*', never>(
      this.entityClass,
      where,
      opt,
    );
  }

  getMany(where: FilterQuery<E> = {}, opts?: QueryOptions<E>): Promise<E[]> {
    const limit = opts?.limit ?? DEFAULT_MANY_LIMIT;
    return this.em(opts?.tx).find<E, never, '*', never>(
      this.entityClass,
      where,
      this.findOptions('getMany', { ...opts, limit }),
    );
  }

  async getPage(
    where: FilterQuery<E> = {},
    opts?: QueryOptions<E>,
  ): Promise<PageResult<E>> {
    const page = opts?.page ?? DEFAULT_PAGE;
    const limit = opts?.limit ?? DEFAULT_LIMIT;
    const offset = (page - 1) * limit;
    const sort = opts?.sort ?? { createdAt: 'desc', id: 'asc' };
    const em = this.em(opts?.tx);

    if (opts?.withTotal === false) {
      const rows = await em.find<E, never, '*', never>(
        this.entityClass,
        where,
        this.findOptions(
          'getPage',
          { ...opts, sort, limit: limit + 1 },
          { offset },
        ),
      );
      const hasNext = rows.length > limit;
      return {
        data: hasNext ? rows.slice(0, limit) : rows,
        total: -1,
        page,
        limit,
        totalPages: -1,
        hasNext,
      };
    }

    const [data, total] = await em.findAndCount<E, never, '*', never>(
      this.entityClass,
      where,
      this.findOptions('getPage', { ...opts, sort, limit }, { offset }),
    );
    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNext: page * limit < total,
    };
  }

  count(where: FilterQuery<E> = {}, opts?: QueryOptions<E>): Promise<number> {
    return this.em(opts?.tx).count(
      this.entityClass,
      where,
      this.supportsSoftDelete && opts?.withDeleted
        ? { filters: { [SOFT_DELETE_FILTER]: false } }
        : undefined,
    );
  }

  async exists(
    where: FilterQuery<E>,
    opts?: QueryOptions<E>,
  ): Promise<boolean> {
    return (await this.count(where, opts)) > 0;
  }

  async create(data: object, opts?: ActionContext): Promise<E> {
    const em = this.em(opts?.tx);
    const entity = em.create<E>(this.entityClass, this.toEntityData(data));
    await em.persistAndFlush(entity);
    return entity;
  }

  private toBatchEntities(rows: object[], tx: EntityManager): E[] {
    return rows.map((row) =>
      tx.create<E>(this.entityClass, this.toEntityData(row), {
        managed: false,
        partial: true,
      }),
    );
  }

  async insertMany(rows: object[], opts?: ActionContext): Promise<BulkResult> {
    if (!rows.length) return { count: 0 };
    const chunkSize = opts?.chunkSize ?? IMPORT_CHUNK_SIZE;
    return this.transactional(async (tx) => {
      for (let i = 0; i < rows.length; i += chunkSize) {
        const batch = this.toBatchEntities(rows.slice(i, i + chunkSize), tx);
        await tx.insertMany(this.entityClass, batch);
      }
      return { count: rows.length };
    }, opts?.tx);
  }

  async upsertMany(
    rows: object[],
    conflictFields: (keyof E & string)[],
    opts?: ActionContext,
  ): Promise<BulkResult> {
    if (!rows.length) return { count: 0 };
    const chunkSize = opts?.chunkSize ?? IMPORT_CHUNK_SIZE;
    return this.transactional(async (tx) => {
      for (let i = 0; i < rows.length; i += chunkSize) {
        const batch = this.toBatchEntities(rows.slice(i, i + chunkSize), tx);
        await tx.upsertMany(this.entityClass, batch, {
          batchSize: chunkSize,
          onConflictFields: conflictFields,
          onConflictAction: 'merge',
          onConflictExcludeFields: ['id', 'createdAt'] as never[],
        });
      }
      return { count: rows.length };
    }, opts?.tx);
  }

  async updateOne(
    where: FilterQuery<E>,
    data: object,
    opts?: ActionContext,
  ): Promise<E> {
    if (Object.keys(where as object).length === 0) {
      throw AppError.badRequest('EMPTY_FILTER_FORBIDDEN');
    }
    const em = this.em(opts?.tx);
    const entity = await em.findOneOrFail<E, never, '*', never>(
      this.entityClass,
      where,
    );
    wrap(entity).assign(this.toEntityData(data) as never, {
      onlyProperties: true,
    });
    await em.flush();
    return entity;
  }

  updateById(id: string, data: object, opts?: ActionContext): Promise<E> {
    return this.updateOne(this.byId(id), data, opts);
  }

  async updateMany(
    where: FilterQuery<E>,
    data: object,
    opts?: ActionContext,
  ): Promise<BulkResult> {
    const count = await this.em(opts?.tx).nativeUpdate(
      this.entityClass,
      where,
      this.toEntityData({ ...data, updatedAt: new Date() }) as EntityData<E>,
    );
    return { count };
  }

  async deleteMany(
    where: FilterQuery<E>,
    opts?: ActionContext,
  ): Promise<BulkResult> {
    const em = this.em(opts?.tx);
    if (this.supportsSoftDelete && !opts?.hard) {
      const now = new Date();
      const count = await em.nativeUpdate(
        this.entityClass,
        where,
        this.toEntityData({ deletedAt: now, updatedAt: now }) as EntityData<E>,
      );
      return { count };
    }
    const count = await em.nativeDelete(this.entityClass, where);
    return { count };
  }

  async deleteOne(where: FilterQuery<E>, opts?: ActionContext): Promise<void> {
    if (Object.keys(where as object).length === 0) {
      throw AppError.badRequest('EMPTY_FILTER_FORBIDDEN');
    }
    const { count } = await this.deleteMany(where, opts);
    if (count === 0) throw AppError.notFound('RECORD_NOT_FOUND');
  }

  deleteById(id: string, opts?: ActionContext): Promise<void> {
    return this.deleteOne(this.byId(id), opts);
  }

  async restore(id: string, opts?: ActionContext): Promise<E> {
    if (!this.supportsSoftDelete) throw AppError.notFound('RECORD_NOT_FOUND');
    const em = this.em(opts?.tx);
    const count = await em.nativeUpdate(
      this.entityClass,
      this.where({ id, deletedAt: { $ne: null } }),
      this.toEntityData({
        deletedAt: null,
        updatedAt: new Date(),
      }) as EntityData<E>,
      { filters: { [SOFT_DELETE_FILTER]: false } },
    );
    if (count === 0) throw AppError.notFound('RECORD_NOT_FOUND');
    return this.getById(id, opts);
  }

  async *streamKeyset(
    where: FilterQuery<E> = {},
    opts?: Omit<QueryOptions<E>, 'sort' | 'limit'> & { batchSize?: number },
  ): AsyncGenerator<E[], void, unknown> {
    const batchSize = opts?.batchSize ?? EXPORT_STREAM_BATCH_SIZE;
    const em = opts?.tx ?? this.fork();
    let cursorId: string | undefined;

    while (true) {
      const batchWhere = cursorId
        ? this.where({ $and: [where, { id: { $gt: cursorId } }] })
        : where;
      const batch = await em.find<E, never, '*', never>(
        this.entityClass,
        batchWhere,
        this.findOptions(undefined, {
          ...opts,
          sort: { id: 'asc' },
          limit: batchSize,
          lean: true,
        }),
      );
      if (!batch.length) break;
      yield batch;
      const last = batch[batch.length - 1];
      if (!last || batch.length < batchSize) break;
      cursorId = last.id;
    }
  }
}
