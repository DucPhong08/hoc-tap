import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import type { AuthConfig } from '@/config/configuration';
import {
  BaseRepository,
  CrudService,
  InjectRepo,
  type ServiceContext,
} from '@/infra/crud';
import type { CreateUserDto } from '../dto/create-user.dto';
import type { UpdateProfileDto, UpdateUserDto } from '../dto/update-user.dto';
import { User } from '../entities/user.entity';

@Injectable()
export class UserService extends CrudService<
  User,
  CreateUserDto,
  UpdateUserDto
> {
  constructor(
    @InjectRepo(User) repo: BaseRepository<User>,
    private readonly config: ConfigService,
  ) {
    super(repo);
  }

  private hash(raw: string): Promise<string> {
    const rounds = this.config.get<AuthConfig>('auth')?.bcryptRounds ?? 10;
    return bcrypt.hash(raw, rounds);
  }

  override async create(
    dto: CreateUserDto,
    ctx?: ServiceContext,
  ): Promise<User> {
    const password = await this.hash(dto.password);
    return super.create({ ...dto, password }, ctx);
  }

  override async updateById(
    id: string,
    dto: UpdateUserDto,
    ctx?: ServiceContext,
  ): Promise<User> {
    const next = dto.password
      ? { ...dto, password: await this.hash(dto.password) }
      : dto;
    return super.updateById(id, next, ctx);
  }

  updateProfile(userId: string, dto: UpdateProfileDto): Promise<User> {
    return this.updateById(userId, dto);
  }

  override async beforeImportSave(
    rows: CreateUserDto[],
  ): Promise<Partial<User>[]> {
    const out: Partial<User>[] = [];
    const batchSize = 32;
    for (let i = 0; i < rows.length; i += batchSize) {
      const slice = rows.slice(i, i + batchSize);
      const hashed = await Promise.all(
        slice.map(async (row) => ({
          ...row,
          password: await this.hash(row.password),
        })),
      );
      out.push(...hashed);
    }
    return out;
  }
}
