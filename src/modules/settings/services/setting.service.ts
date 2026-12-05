import { Injectable, Logger, type Type } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AppError } from '@/common/errors/app.error';
import {
  BaseRepository,
  InjectRepo,
} from '@/infra/repositories/base.repository';
import {
  SETTING_SCHEMA,
  type SettingKey,
  type SettingValue,
} from '../constants/setting-key.constant';
import { Setting } from '../entities/setting.entity';

@Injectable()
export class SettingService {
  private readonly logger = new Logger(SettingService.name);

  constructor(
    @InjectRepo(Setting) private readonly repo: BaseRepository<Setting>,
  ) {}

  async get<K extends SettingKey>(
    key: K,
  ): Promise<{ key: K; value: SettingValue<K> }> {
    const row = await this.repo.getOne({ key });
    return { key, value: row.value as SettingValue<K> };
  }

  async set<K extends SettingKey>(key: K, value: unknown): Promise<Setting> {
    if (
      !(key in SETTING_SCHEMA) ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      throw AppError.badRequest('error-setting-invalid');
    }

    const ValueClass: Type<object> = SETTING_SCHEMA[key];
    const instance = plainToInstance(ValueClass, value);
    const errors = await validate(instance, {
      whitelist: true,
      stopAtFirstError: true,
    });
    if (errors.length > 0) {
      this.logger.warn(`Setting "${key}" validation failed`);
      throw AppError.badRequest('error-setting-invalid');
    }

    const normalized: Record<string, unknown> = { ...instance };
    const existing = await this.repo.findOne({ key });
    return existing
      ? this.repo.updateById(existing.id, { value: normalized })
      : this.repo.create({ key, value: normalized });
  }
}
