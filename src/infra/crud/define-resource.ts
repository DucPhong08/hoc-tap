import {
  SoftDeletableEntity,
  type BaseEntity,
} from '@/common/entity/base.entity';
import type { ResourceDefinition } from './crud.types';

export function defineResource<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
  Q extends object = Record<string, unknown>,
>(config: ResourceDefinition<E, C, U, Q>): ResourceDefinition<E, C, U, Q> {
  const inheritsSoftDelete =
    config.entity.prototype instanceof SoftDeletableEntity;

  if (config.softDelete && !inheritsSoftDelete) {
    throw new Error(
      `Resource "${config.path}" (${config.entity.name}) cấu hình softDelete: true nhưng Entity không kế thừa SoftDeletableEntity.`,
    );
  }

  return {
    ...config,
    softDelete: config.softDelete ?? inheritsSoftDelete,
  };
}
