import { Module } from '@nestjs/common';
import { provideRepo } from '@/infra/repositories/base.repository';
import { UserController } from './user.controller';
import { User } from './user.entity';
import { UserService } from './user.service';

const userRepo = provideRepo(User);

@Module({
  controllers: [UserController],
  providers: [userRepo, UserService],
  exports: [userRepo, UserService],
})
export class UsersModule {}
