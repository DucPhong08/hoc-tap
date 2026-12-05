import { Injectable, Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AppError } from '@/common/errors/app.error';
import {
  BaseRepository,
  InjectRepo,
} from '@/infra/repositories/base.repository';
import {
  MAP_SETTING_ENTITY,
  type SettingValue,
} from '../constants/setting-key.constant';
import { Setting } from '../entities/setting.entity';
import { SettingKey } from '../enums/setting-key.enum';

@Injectable()
export class SettingService {
  private readonly logger = new Logger(SettingService.name);

  constructor(
    @InjectRepo(Setting) private readonly repo: BaseRepository<Setting>,
  ) {}

  async get<T extends SettingKey>(
    key: T,
  ): Promise<{ key: T; value: SettingValue<T> }> {
    const row = await this.repo.findOne({ key });
    if (!row) throw AppError.notFound('RECORD_NOT_FOUND');
    return { key, value: row.value as SettingValue<T> };
  }

  async set<T extends SettingKey>(key: T, value: unknown): Promise<Setting> {
    if (
      !Object.values(SettingKey).includes(key) ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      throw AppError.badRequest('error-setting-invalid');
    }

    let normalized = value as Record<string, unknown>;
    const ValueClass = MAP_SETTING_ENTITY[key];
    if (ValueClass) {
      const instance = plainToInstance(ValueClass, value);
      const errors = await validate(instance as object, {
        whitelist: true,
        stopAtFirstError: true,
      });
      if (errors.length > 0) {
        this.logger.warn(`Setting "${key}" validation failed`);
        throw AppError.badRequest('error-setting-invalid');
      }
      normalized = instance as Record<string, unknown>;
    }

    const existing = await this.repo.findOne({ key });
    return existing
      ? this.repo.updateById(existing.id, { value: normalized })
      : this.repo.create({ key, value: normalized });
  }
}
