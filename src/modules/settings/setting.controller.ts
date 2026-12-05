import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Put,
} from '@nestjs/common';
import { ApiParam, ApiTags } from '@nestjs/swagger';
import { Auditable } from '@/common/decorators/auditable.decorator';
import { Authorize } from '@/common/decorators/authorize.decorator';
import { Role } from '@/common/constants/role.constant';
import { AuditAction } from '@/modules/audit-logs/audit-log.constant';
import { SettingKey, type SettingValue } from './setting-key.constant';
import { UpdateSettingDto } from './update-setting.dto';
import type { Setting } from './setting.entity';
import { SettingService } from './setting.service';
@ApiTags('settings')
@Controller('settings')
@Authorize(Role.ADMIN)
export class SettingController {
  constructor(private readonly settingService: SettingService) {}

  @Get('key/:key')
  @ApiParam({ name: 'key', enum: SettingKey })
  getByKey(
    @Param('key', new ParseEnumPipe(SettingKey)) key: SettingKey,
  ): Promise<{ key: SettingKey; value: SettingValue<SettingKey> }> {
    return this.settingService.get(key);
  }

  @Put('key/:key/value')
  @ApiParam({ name: 'key', enum: SettingKey })
  @Auditable({
    action: AuditAction.UPDATE,
    description: 'Cập nhật giá trị cấu hình',
  })
  updateByKey(
    @Param('key', new ParseEnumPipe(SettingKey)) key: SettingKey,
    @Body() dto: UpdateSettingDto,
  ): Promise<Setting> {
    return this.settingService.set(key, dto.value);
  }
}
