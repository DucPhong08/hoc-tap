import { Module } from '@nestjs/common';
import { provideRepo } from '@/infra/repositories/base.repository';
import { SettingController } from './setting.controller';
import { Setting } from './setting.entity';
import { SettingService } from './setting.service';

@Module({
  controllers: [SettingController],
  providers: [provideRepo(Setting), SettingService],
  exports: [SettingService],
})
export class SettingsModule {}
