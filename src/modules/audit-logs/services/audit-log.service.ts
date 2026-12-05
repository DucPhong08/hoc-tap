import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppError } from '@/common/errors/app.error';
import { BaseService } from '@/infra/base/base.service';
import type { BulkResult } from '@/infra/base/base.types';
import {
  BaseRepository,
  InjectRepo,
} from '@/infra/repositories/base.repository';
import type { LogActionData } from '../constants/audit-log.constant';
import { AuditLog } from '../entities/audit-log.entity';

const DEFAULT_RETENTION_DAYS = 90;

@Injectable()
export class AuditLogService extends BaseService<AuditLog> {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(@InjectRepo(AuditLog) repo: BaseRepository<AuditLog>) {
    super(repo);
  }

  log(data: LogActionData): Promise<AuditLog> {
    return this.repo.create(data, { tx: this.repo.fork() });
  }

  logMany(rows: LogActionData[]): Promise<BulkResult> {
    if (!rows.length) return Promise.resolve({ count: 0 });
    return this.repo.insertMany(rows, { tx: this.repo.fork() });
  }

  async cleanup(days: number): Promise<number> {
    if (!Number.isInteger(days) || days < 1) {
      throw AppError.badRequest('VALIDATION_ERROR', [
        {
          field: 'days',
          code: 'INVALID_RANGE',
          message: 'days >= 1',
        },
      ]);
    }

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const { count } = await this.repo.deleteMany(
      { createdAt: { $lt: cutoff } },
      { hard: true, tx: this.repo.fork() },
    );
    this.logger.log(
      `Audit log cleanup (${days}d retention) removed ${count} records`,
    );
    return count;
  }

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async dailyCleanup(): Promise<void> {
    try {
      await this.cleanup(DEFAULT_RETENTION_DAYS);
    } catch (err) {
      this.logger.error(
        'Scheduled audit log cleanup failed',
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
