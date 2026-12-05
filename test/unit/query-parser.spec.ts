import { Entity, Property } from '@mikro-orm/core';
import { Role } from '@/common/constants/role.constant';
import { BaseEntity, SoftDeletableEntity } from '@/common/entity/base.entity';
import { AppError } from '@/common/errors/app.error';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import { parseQuery } from '@/infra/base/query-parser';
import { defineResource } from '@/infra/base/resource';

@Entity()
class PlainTag extends BaseEntity {
  @Property()
  name!: string;
}

@Entity()
class SoftUser extends SoftDeletableEntity {
  @Property()
  email!: string;

  @Property()
  firstName!: string;

  @Property()
  role: Role = Role.USER;

  @Property()
  isActive = true;

  @Property({ nullable: true })
  age?: number;

  @Property({ hidden: true })
  password?: string;
}

class CreateTagDto {
  name!: string;
}

class CreateSoftUserDto {
  email!: string;
  firstName!: string;
}

describe('defineResource & parseQuery (Pure Unit Specs)', () => {
  const normalUser: IAuthUser = {
    id: 'u-1',
    email: 'user@example.com',
    role: Role.USER,
    sessionId: 's-1',
  };
  const adminUser: IAuthUser = {
    id: 'a-1',
    email: 'admin@example.com',
    role: Role.ADMIN,
    sessionId: 's-2',
  };

  const userRes = defineResource({
    entity: SoftUser,
    path: 'soft-users',
    dto: { create: CreateSoftUserDto, update: CreateSoftUserDto },
    softDelete: true,
    access: {
      read: [Role.USER, Role.ADMIN],
      write: [Role.ADMIN],
      restore: [Role.ADMIN],
    },
    query: {
      filterable: ['email', 'role', 'isActive', 'age'],
      sortable: ['createdAt', 'email'],
      searchable: ['email', 'firstName'],
      defaultSort: { createdAt: 'desc' },
      maxLimit: 50,
    },
  });

  it('poka-yoke D7: ném lỗi ngay khi bật softDelete: true trên entity không kế thừa SoftDeletableEntity', () => {
    expect(() =>
      defineResource({
        entity: PlainTag,
        path: 'plain-tags',
        dto: { create: CreateTagDto, update: CreateTagDto },
        softDelete: true,
      }),
    ).toThrow(/SoftDeletableEntity/);
  });

  it('parse đúng cả cú pháp phẳng Express 5 (eq, in, between, null) lẫn sort + q + withTotal=false', () => {
    const parsed = parseQuery(
      {
        page: '2',
        limit: '25',
        sort: '-createdAt,email',
        'filter[role]': 'admin',
        'filter[isActive]': 'true',
        'filter[email][in]': 'a@x.com,b@x.com',
        'filter[age][between]': '18,60',
        'filter[age][null]': 'false',
        q: '100%_nguyen',
        withTotal: 'false',
      },
      userRes,
      adminUser,
    );

    expect(parsed.page).toBe(2);
    expect(parsed.limit).toBe(25);
    expect(parsed.withTotal).toBe(false);
    expect(parsed.sort).toEqual({
      createdAt: 'desc',
      email: 'asc',
      id: 'asc',
    });
    expect(parsed.where).toEqual({
      $and: [
        { role: 'admin' },
        { isActive: true },
        { email: { $in: ['a@x.com', 'b@x.com'] } },
        { age: { $gte: 18, $lte: 60 } },
        { age: { $ne: null } },
        {
          $or: [
            { email: { $ilike: '%100\\%\\_nguyen%' } },
            { firstName: { $ilike: '%100\\%\\_nguyen%' } },
          ],
        },
      ],
    });
  });

  it('chặn trường lọc ngoài allowlist (filter[password], filter[deletedAt]) với 400 QUERY_FIELD_NOT_ALLOWED kèm tên trường', () => {
    for (const badKey of ['filter[password]', 'filter[deletedAt]']) {
      try {
        parseQuery({ [badKey]: 'x' }, userRes, adminUser);
        throw new Error('Expected AppError');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        const appErr = err as AppError;
        expect(appErr.status).toBe(400);
        expect(appErr.code).toBe('QUERY_FIELD_NOT_ALLOWED');
        expect(appErr.details?.[0]?.field).toBe(
          badKey.slice('filter['.length, -1),
        );
      }
    }
  });

  const expectAppError = (
    fn: () => unknown,
    status: number,
    code: string,
  ): void => {
    try {
      fn();
      throw new Error('Expected AppError');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({ status, code });
    }
  };

  it('chặn toán tử lạ / NoSQL injection ($where, $regex) với 400 QUERY_OPERATOR_NOT_ALLOWED', () => {
    expectAppError(
      () => parseQuery({ 'filter[$where]': '1==1' }, userRes, adminUser),
      400,
      'QUERY_OPERATOR_NOT_ALLOWED',
    );

    expectAppError(
      () => parseQuery({ 'filter[email][$regex]': '.*' }, userRes, adminUser),
      400,
      'QUERY_OPERATOR_NOT_ALLOWED',
    );
  });

  it('chặn trường sort ngoài allowlist với 400 QUERY_SORT_NOT_ALLOWED và chặn limit vượt maxLimit', () => {
    expectAppError(
      () => parseQuery({ sort: '-password' }, userRes, adminUser),
      400,
      'QUERY_SORT_NOT_ALLOWED',
    );

    expectAppError(
      () => parseQuery({ limit: '51' }, userRes, adminUser),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('sửa E18: Role.USER gửi softDelete=true hoặc withDeleted=true bị bỏ qua (withDeleted=false); Role.ADMIN có quyền restore mới được bật', () => {
    const asUser = parseQuery({ softDelete: 'true' }, userRes, normalUser);
    expect(asUser.withDeleted).toBe(false);

    const asAdmin = parseQuery({ withDeleted: 'true' }, userRes, adminUser);
    expect(asAdmin.withDeleted).toBe(true);
  });

  it('hỗ trợ cả cú pháp ?condition={"role":"admin"} của QLĐT qua cùng một bộ lọc allowlist', () => {
    const parsed = parseQuery(
      { condition: JSON.stringify({ role: 'admin', age: { gte: 20 } }) },
      userRes,
      adminUser,
    );
    expect(parsed.where).toEqual({
      $and: [{ role: 'admin' }, { age: { $gte: 20 } }],
    });

    expectAppError(
      () =>
        parseQuery(
          { condition: JSON.stringify({ password: 'leak' }) },
          userRes,
          adminUser,
        ),
      400,
      'QUERY_FIELD_NOT_ALLOWED',
    );
  });
});
