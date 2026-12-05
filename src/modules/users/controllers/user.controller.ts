import { Body, Controller, Patch } from '@nestjs/common';
import { Authorize } from '@/common/decorators/authorize.decorator';
import { ReqUser } from '@/common/decorators/request-user.decorator';
import { Role } from '@/common/constants/role.constant';
import { CrudController } from '@/infra/crud';
import { UpdateProfileDto } from '../dto/update-user.dto';
import { User } from '../entities/user.entity';
import { UserService } from '../services/user.service';
import { UserResource } from '../user.resource';

@Controller(UserResource.path)
export class UserController extends CrudController(UserResource) {
  constructor(private readonly userService: UserService) {
    super(userService);
  }

  @Patch('profile')
  @Authorize(Role.USER, Role.ADMIN)
  updateProfile(
    @ReqUser('id') userId: string,
    @Body() dto: UpdateProfileDto,
  ): Promise<User> {
    return this.userService.updateProfile(userId, dto);
  }
}
