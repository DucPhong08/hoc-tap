import { randomUUID } from 'node:crypto';
import {
  Entity,
  Filter,
  type Opt,
  PrimaryKey,
  Property,
} from '@mikro-orm/core';

export const SOFT_DELETE_FILTER = 'softDelete';

@Entity({ abstract: true })
export abstract class BaseEntity {
  static readonly softDelete: boolean = false;

  @PrimaryKey({ type: 'string' })
  id: Opt<string> = randomUUID();

  @Property({ type: 'timestamptz' })
  createdAt: Opt<Date> = new Date();

  @Property({ type: 'timestamptz', onUpdate: () => new Date() })
  updatedAt: Opt<Date> = new Date();
}

@Entity({ abstract: true })
@Filter({
  name: SOFT_DELETE_FILTER,
  cond: { deletedAt: null },
  default: true,
})
export abstract class SoftDeletableEntity extends BaseEntity {
  static override readonly softDelete = true;

  @Property({ type: 'timestamptz', nullable: true, default: null })
  deletedAt: Opt<Date> | null = null;
}
