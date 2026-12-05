import { Module } from '@nestjs/common';
import { provideRepo } from '@/infra/repositories/base.repository';
import { SettingController } from './controllers/setting.controller';
import { Setting } from './entities/setting.entity';
import { SettingService } from './services/setting.service';

@Module({
  controllers: [SettingController],
  providers: [provideRepo(Setting), SettingService],
  exports: [SettingService],
})
export class SettingsModule {}
