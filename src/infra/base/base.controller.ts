import { Body, Param, Query, type Type } from '@nestjs/common';
import { ApiExtraModels, ApiTags } from '@nestjs/swagger';
import { Type as TransformType } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsObject,
  IsString,
  ValidateNested,
} from 'class-validator';
import { ReqUser } from '@/common/decorators/request-user.decorator';
import type { DeleteManyByIdsDto } from '@/common/dto/delete-many-by-ids.dto';
import type { BaseEntity } from '@/common/entity/base.entity';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import type { BaseService } from './base.service';
import type { BulkResult, PageResult, ResourceDefinition } from './base.types';
import { parseQuery } from './query-parser';
import { wireBaseRoutes } from './route-metadata';

type RawQuery = Record<string, unknown>;

class EmptyDto {}

function createBulkUpdateDto<U extends object>(
  UpdateDto: Type<U>,
  entityName: string,
): Type<{ ids: string[]; data: U }> {
  class BulkUpdateDto {
    @IsArray()
    @IsString({ each: true })
    @ArrayMinSize(1)
    ids!: string[];

    @IsObject()
    @ValidateNested()
    @TransformType(() => UpdateDto)
    data!: U;
  }
  Object.defineProperty(BulkUpdateDto, 'name', {
    value: `BulkUpdate${entityName}Dto`,
  });
  return BulkUpdateDto;
}

function attachControllerParams(proto: object): void {
  const user0 = ReqUser();
  const query1 = Query();
  const query2 = Query();
  const id1 = Param('id');
  const body1 = Body();
  const body2 = Body();

  for (const name of ['getPage', 'getMany', 'getOne', 'deleteOne']) {
    user0(proto, name, 0);
    query1(proto, name, 1);
  }
  for (const name of ['create', 'updateMany', 'deleteMany']) {
    user0(proto, name, 0);
    body1(proto, name, 1);
  }
  for (const name of ['restore', 'deleteById']) {
    user0(proto, name, 0);
    id1(proto, name, 1);
  }
  user0(proto, 'updateOne', 0);
  query1(proto, 'updateOne', 1);
  body2(proto, 'updateOne', 2);

  user0(proto, 'getById', 0);
  id1(proto, 'getById', 1);
  query2(proto, 'getById', 2);

  user0(proto, 'updateById', 0);
  id1(proto, 'updateById', 1);
  body2(proto, 'updateById', 2);
}

function createScopeHelpers<
  E extends BaseEntity,
  C extends object,
  U extends object,
  CD extends object,
>(resource: ResourceDefinition<E, C, U, CD>) {
  const q = (raw: RawQuery, u?: IAuthUser) => parseQuery(raw, resource, u);
  const scopeOf = (u?: IAuthUser): RawQuery | null => {
    if (!resource.scope) return null;
    const clause = resource.scope(u) as RawQuery;
    return Object.keys(clause).length > 0 ? clause : null;
  };
  const byIds = (svc: BaseService<E, C, U>, ids: string[], u?: IAuthUser) => {
    const s = scopeOf(u);
    return s
      ? svc.repo.where({ $and: [{ id: { $in: ids } }, s] })
      : svc.repo.byIds(ids);
  };
  const getId = (
    svc: BaseService<E, C, U>,
    id: string,
    raw: RawQuery,
    u?: IAuthUser,
  ) => {
    const opts = { withDeleted: q(raw, u).withDeleted };
    const s = scopeOf(u);
    return s
      ? svc.getOne(svc.repo.where({ $and: [{ id }, s] }), opts)
      : svc.getById(id, opts);
  };
  const updateId = (
    svc: BaseService<E, C, U>,
    id: string,
    body: U,
    user: IAuthUser,
  ) => {
    const s = scopeOf(user);
    return s
      ? svc.updateOne(svc.repo.where({ $and: [{ id }, s] }), body, { user })
      : svc.updateById(id, body, { user });
  };
  const deleteId = (svc: BaseService<E, C, U>, id: string, user: IAuthUser) => {
    const s = scopeOf(user);
    return s
      ? svc.deleteOne(svc.repo.where({ $and: [{ id }, s] }), { user })
      : svc.deleteById(id, { user });
  };
  return { q, byIds, getId, updateId, deleteId };
}

export function BaseController<
  E extends BaseEntity,
  C extends object = Partial<E>,
  U extends object = Partial<E>,
  CD extends object = Partial<E>,
>(
  resource: ResourceDefinition<E, C, U, CD>,
): Type<{ readonly service: BaseService<E, C, U> }> {
  const CreateDto = (resource.dto?.create ?? EmptyDto) as Type<C>;
  const UpdateDto = (resource.dto?.update ?? EmptyDto) as Type<U>;
  const ConditionDto = (resource.dto?.condition ?? EmptyDto) as Type<CD>;
  const hasConditionDto = Boolean(resource.dto?.condition);
  const BulkUpdateDto = createBulkUpdateDto(UpdateDto, resource.entity.name);
  const h = createScopeHelpers(resource);

  @ApiTags(resource.path)
  @ApiExtraModels(resource.entity, ...(hasConditionDto ? [ConditionDto] : []))
  class BaseControllerHost {
    constructor(public readonly service: BaseService<E, C, U>) {}

    getPage(u: IAuthUser | undefined, raw: RawQuery): Promise<PageResult<E>> {
      const parsed = h.q(raw, u);
      return this.service.getPage(parsed.where, parsed);
    }
    getMany(u: IAuthUser | undefined, raw: RawQuery): Promise<E[]> {
      const parsed = h.q(raw, u);
      return this.service.getMany(parsed.where, parsed);
    }
    getOne(u: IAuthUser | undefined, raw: RawQuery): Promise<E> {
      const parsed = h.q(raw, u);
      return this.service.getOne(parsed.where, {
        withDeleted: parsed.withDeleted,
      });
    }
    create(user: IAuthUser, body: C): Promise<E> {
      return this.service.create(body, { user });
    }
    updateOne(user: IAuthUser, raw: RawQuery, body: U): Promise<E> {
      return this.service.updateOne(h.q(raw, user).where, body, { user });
    }
    updateMany(
      u: IAuthUser,
      b: { ids: string[]; data: U },
    ): Promise<BulkResult> {
      return this.service.updateMany(h.byIds(this.service, b.ids, u), b.data, {
        user: u,
      });
    }
    deleteOne(user: IAuthUser, raw: RawQuery): Promise<void> {
      return this.service.deleteOne(h.q(raw, user).where, { user });
    }
    deleteMany(u: IAuthUser, b: DeleteManyByIdsDto): Promise<BulkResult> {
      return this.service.deleteMany(h.byIds(this.service, b.ids, u), {
        user: u,
      });
    }
    restore(user: IAuthUser, id: string): Promise<E> {
      return this.service.restore(id, { user });
    }
    getById(u: IAuthUser | undefined, id: string, raw: RawQuery): Promise<E> {
      return h.getId(this.service, id, raw, u);
    }
    updateById(user: IAuthUser, id: string, body: U): Promise<E> {
      return h.updateId(this.service, id, body, user);
    }
    deleteById(user: IAuthUser, id: string): Promise<void> {
      return h.deleteId(this.service, id, user);
    }
  }

  Object.defineProperty(BaseControllerHost, 'name', {
    value: `${resource.entity.name}BaseController`,
  });
  attachControllerParams(BaseControllerHost.prototype);
  wireBaseRoutes(BaseControllerHost.prototype, resource, {
    entity: resource.entity,
    CreateDto,
    UpdateDto,
    BulkUpdateDto,
    ConditionDto: hasConditionDto ? ConditionDto : undefined,
  });
  return BaseControllerHost;
}
