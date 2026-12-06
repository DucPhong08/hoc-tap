import type { Type } from '@nestjs/common';
import type { EntityManager, FilterQuery } from '@mikro-orm/core';
import type { Role } from '@/common/constants/role.constant';
import type { BaseEntity } from '@/common/entity/base.entity';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';

export type RouteName =
  | 'getPage'
  | 'getMany'
  | 'getOne'
  | 'getById'
  | 'create'
  | 'updateById'
  | 'updateOne'
  | 'updateMany'
  | 'deleteById'
  | 'deleteOne'
  | 'deleteMany'
  | 'restore';

export type ReadMethod = 'getById' | 'getOne' | 'getMany' | 'getPage';
export type SortOrder = 'asc' | 'desc';

export interface RepositoryConfig {
  populate?: Partial<Record<ReadMethod, readonly string[]>>;
}

export interface AccessPolicy {
  read?: 'public' | Role[];
  write?: Role[];
  restore?: Role[];
  import?: Role[];
  export?: Role[];
}

export interface QueryPolicy<E extends BaseEntity> {
  filterable?: readonly (keyof E & string)[];
  sortable?: readonly (keyof E & string)[];
  searchable?: readonly (keyof E & string)[];
  defaultSort?: Partial<Record<keyof E & string, SortOrder>>;
  defaultLimit?: number;
  maxLimit?: number;
}

export interface ResourceDefinition<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
  Q extends object = Record<string, unknown>,
> {
  entity: Type<E>;
  path: string;
  dto?: {
    create?: Type<C>;
    update?: Type<U>;
    condition?: Type<Q>;
  };
  softDelete?: boolean;
  routes?: {
    only?: readonly RouteName[];
    except?: readonly RouteName[];
  };
  access?: AccessPolicy;
  query?: QueryPolicy<E>;
  scope?: (user?: IAuthUser) => FilterQuery<E>;
}

export interface ActionContext {
  user?: IAuthUser;
  tx?: EntityManager;
  hard?: boolean;
  chunkSize?: number;
}

export interface QueryOptions<E extends BaseEntity> {
  select?: readonly (keyof E & string)[];
  populate?: readonly string[];
  sort?: Record<string, SortOrder>;
  page?: number;
  limit?: number;
  withTotal?: boolean;
  withDeleted?: boolean;
  lean?: boolean;
  tx?: EntityManager;
}

export interface ParsedQuery<E extends BaseEntity> {
  where: FilterQuery<E>;
  sort: Record<string, SortOrder>;
  page: number;
  limit: number;
  withTotal: boolean;
  withDeleted: boolean;
}

export interface PageResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext: boolean;
}

export interface BulkResult {
  count: number;
}
