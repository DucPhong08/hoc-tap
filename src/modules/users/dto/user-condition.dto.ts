import type { Role } from '@/common/constants/role.constant';

export class UserConditionDto {
  email?: string;
  role?: Role;
  isActive?: boolean;
  provider?: string;
  createdAt?: Date;
}
