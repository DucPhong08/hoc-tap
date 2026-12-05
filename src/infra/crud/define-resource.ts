import { BaseEntity, SoftDeletableEntity } from '@/common/entity/base.entity';
import type { ResourceDefinition } from './crud.types';

export function defineResource<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
>(definition: ResourceDefinition<E, C, U>): ResourceDefinition<E, C, U> {
  const isSoftEntity =
    definition.entity.prototype instanceof SoftDeletableEntity;
  if (definition.softDelete && !isSoftEntity) {
    throw new Error(
      `Resource "${definition.path}": softDelete=true requires entity ${definition.entity.name} to extend SoftDeletableEntity`,
    );
  }

  return Object.freeze({
    ...definition,
    softDelete: definition.softDelete ?? isSoftEntity,
  });
}
