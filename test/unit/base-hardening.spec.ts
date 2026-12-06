import { Entity, Property } from '@mikro-orm/core';
import { ConfigService } from '@nestjs/config';
import { Role } from '@/common/constants/role.constant';
import { BaseEntity } from '@/common/entity/base.entity';
import type { AppError } from '@/common/errors/app.error';
import type { IAuthUser } from '@/common/interfaces/auth-user.interface';
import { createValidationPipe } from '@/common/pipes/app-validation.pipe';
import { PartialDto, PickDto } from '@/infra/base/dto-mapper';
import { parseQuery } from '@/infra/base/query-parser';
import { defineResource } from '@/infra/base/resource';
import { RedisCacheService } from '@/infra/cache/redis-cache.service';

@Entity()
class SampleCourse extends BaseEntity {
  @Property({ length: 12 })
  code!: string;

  @Property()
  credits!: number;

  @Property({ nullable: true, length: 100 })
  note?: string | null;

  @Property()
  ownerId!: string;

  @Property()
  internalSecret!: string;
}

class CreateCourseDto extends PickDto(SampleCourse, [
  'code',
  'credits',
  'note',
] as const) {}

class UpdateCourseDto extends PartialDto(CreateCourseDto) {}

describe('Base Hardening — PickDto/PartialDto, Row Scope & Single-Flight Cache', () => {
  const pipe = createValidationPipe();

  it('PickDto tự suy luận validate từ MikroORM @Property (Entity 0 class-validator) và chặn Mass Assignment', async () => {
    const valid: unknown = await pipe.transform(
      { code: 'IT101', credits: 3 },
      { type: 'body', metatype: CreateCourseDto },
    );
    expect(valid).toMatchObject({ code: 'IT101', credits: 3 });

    // Vượt quá length: 12 trên @Property -> 400 maxLength
    await expect(
      pipe.transform(
        { code: 'TOO_LONG_COURSE_CODE_999', credits: 3 },
        { type: 'body', metatype: CreateCourseDto },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    // Cột ngoài danh sách PickDto (internalSecret) -> 400 FIELD_NOT_ALLOWED
    try {
      await pipe.transform(
        { code: 'IT101', credits: 3, internalSecret: 'hacked' },
        { type: 'body', metatype: CreateCourseDto },
      );
      throw new Error('Expected AppError');
    } catch (err) {
      const appErr = err as AppError;
      expect(appErr.status).toBe(400);
      expect(appErr.details?.[0]?.code).toBe('FIELD_NOT_ALLOWED');
    }
  });

  it('PartialDto từ chối null trên cột NOT NULL (code: null -> 400) nhưng cho phép null trên cột nullable: true (note: null -> OK)', async () => {
    await expect(
      pipe.transform(
        { code: null },
        { type: 'body', metatype: UpdateCourseDto },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });

    const clearedNote: unknown = await pipe.transform(
      { note: null },
      { type: 'body', metatype: UpdateCourseDto },
    );
    expect(clearedNote).toMatchObject({ note: null });
  });

  it('resource.scope tự động gắn điều kiện phân quyền theo dòng (Row-level Scope) cho USER và mở toàn quyền cho ADMIN', () => {
    const scopedRes = defineResource({
      entity: SampleCourse,
      path: 'courses',
      query: { filterable: ['code'] },
      scope: (user) =>
        user?.role === Role.ADMIN ? {} : { ownerId: user?.id ?? 'anonymous' },
    });

    const normalUser: IAuthUser = {
      id: 'lecturer-42',
      email: 'gv@qldt.edu.vn',
      role: Role.USER,
      sessionId: 's-1',
    };
    const adminUser: IAuthUser = {
      id: 'admin-1',
      email: 'admin@qldt.edu.vn',
      role: Role.ADMIN,
      sessionId: 's-2',
    };

    const userParsed = parseQuery(
      { 'filter[code]': 'IT101' },
      scopedRes,
      normalUser,
    );
    expect(userParsed.where).toEqual({
      $and: [{ code: 'IT101' }, { ownerId: 'lecturer-42' }],
    });

    const adminParsed = parseQuery(
      { 'filter[code]': 'IT101' },
      scopedRes,
      adminUser,
    );
    expect(adminParsed.where).toEqual({ code: 'IT101' });
  });

  it('RedisCacheService.remember gộp 20 request đồng thời (Single-Flight) thành đúng 1 lần gọi loader', async () => {
    const mockConfig = {
      getOrThrow: () => ({ ttl: 60, prefix: 'test' }),
    } as unknown as ConfigService;
    const cache = new RedisCacheService(mockConfig);

    let loaderCalls = 0;
    const loader = async () => {
      loaderCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return { siteName: 'QLĐT' };
    };

    const results = await Promise.all(
      Array.from({ length: 20 }, () => cache.remember('general', loader)),
    );

    expect(loaderCalls).toBe(1);
    expect(results).toHaveLength(20);
    expect(results[0]).toEqual({ siteName: 'QLĐT' });
  });
});
