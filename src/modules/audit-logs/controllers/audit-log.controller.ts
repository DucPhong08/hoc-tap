import {
  Controller,
  Delete,
  HttpStatus,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { Authorize } from '@/common/decorators/authorize.decorator';
import { Role } from '@/common/constants/role.constant';
import { BaseController } from '@/infra/base/base.controller';
import { AuditLogResource } from '../audit-log.resource';
import { AuditLogService } from '../services/audit-log.service';

@Controller(AuditLogResource.path)
export class AuditLogController extends BaseController(AuditLogResource) {
  constructor(private readonly auditLogService: AuditLogService) {
    super(auditLogService);
  }

  @Delete('cleanup')
  @Authorize(Role.ADMIN)
  @ApiQuery({ name: 'days', required: true, type: Number })
  async cleanup(
    @Query(
      'days',
      new ParseIntPipe({ errorHttpStatusCode: HttpStatus.BAD_REQUEST }),
    )
    days: number,
  ): Promise<{ deleted: number }> {
    const deleted = await this.auditLogService.cleanup(days);
    return { deleted };
  }
}
