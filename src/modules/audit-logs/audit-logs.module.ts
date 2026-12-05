import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { BullModule } from '@nestjs/bull';
import { QueueName } from '@/common/constants/queue.constant';
import { provideRepo } from '@/infra/repositories/base.repository';
import { AuditLogController } from './audit-log.controller';
import { AuditLog } from './audit-log.entity';
import { AuditInterceptor } from './audit.interceptor';
import { AuditLogProcessor } from './audit-log.processor';
import { AuditLogQueueService } from './audit-log-queue.service';
import { AuditLogService } from './audit-log.service';

const hasRedis = Boolean(process.env.REDIS_HOST);

@Global()
@Module({
  imports: [
    ...(hasRedis
      ? [BullModule.registerQueue({ name: QueueName.AUDIT_LOG })]
      : []),
  ],
  controllers: [AuditLogController],
  providers: [
    provideRepo(AuditLog),
    AuditLogService,
    AuditLogQueueService,
    ...(hasRedis ? [AuditLogProcessor] : []),
    AuditInterceptor,
    { provide: APP_INTERCEPTOR, useExisting: AuditInterceptor },
  ],
  exports: [
    AuditInterceptor,
    AuditLogQueueService,
    AuditLogService,
    ...(hasRedis ? [BullModule] : []),
  ],
})
export class AuditLogsModule {}
