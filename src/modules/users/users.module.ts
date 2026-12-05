import { Module } from '@nestjs/common';
import { provideRepo } from '@/infra/repositories/base.repository';
import { UserController } from './controllers/user.controller';
import { User } from './entities/user.entity';
import { UserService } from './services/user.service';

const userRepo = provideRepo(User);

@Module({
  controllers: [UserController],
  providers: [userRepo, UserService],
  exports: [userRepo, UserService],
})
export class UsersModule {}
