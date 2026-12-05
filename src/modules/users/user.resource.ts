import * as bcrypt from 'bcrypt';
import { Role } from '@/common/constants/role.constant';
import { num } from '@/config/env';
import { defineExchangeResource } from '@/infra/exchange/exchange.types';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserConditionDto } from './dto/user-condition.dto';
import { User } from './entities/user.entity';

async function hashImportedUsers(
  rows: CreateUserDto[],
): Promise<Partial<User>[]> {
  const rounds = num('BCRYPT_ROUNDS') ?? 10;
  const out: Partial<User>[] = [];
  const batchSize = 32;
  for (let i = 0; i < rows.length; i += batchSize) {
    const hashed = await Promise.all(
      rows.slice(i, i + batchSize).map(async (row) => ({
        ...row,
        password: await bcrypt.hash(row.password, rounds),
      })),
    );
    out.push(...hashed);
  }
  return out;
}

export const UserResource = defineExchangeResource({
  entity: User,
  path: 'users',
  dto: {
    create: CreateUserDto,
    update: UpdateUserDto,
    condition: UserConditionDto,
  },
  routes: {
    except: ['getOne', 'updateOne', 'deleteOne'],
  },
  query: {
    filterable: ['email', 'role', 'isActive', 'provider', 'createdAt'],
    sortable: ['createdAt', 'email', 'firstName', 'lastName'],
    searchable: ['email', 'firstName', 'lastName'],
  },
  columns: {
    email: {
      label: 'Email',
      type: 'email',
      required: true,
      key: true,
      example: 'nguyenvana@example.com',
      width: 28,
    },
    firstName: {
      label: 'Tên',
      type: 'string',
      required: true,
      example: 'An',
      width: 18,
    },
    lastName: {
      label: 'Họ và đệm',
      type: 'string',
      required: true,
      example: 'Nguyễn Văn',
      width: 22,
    },
    password: {
      label: 'Mật khẩu',
      type: 'string',
      required: true,
      sensitive: true,
      export: false,
      width: 20,
    },
    avatar: {
      label: 'Ảnh đại diện',
      type: 'string',
      width: 30,
    },
    role: {
      label: 'Vai trò',
      type: 'enum',
      import: false,
      enumLabels: {
        [Role.ADMIN]: 'Quản trị viên',
        [Role.USER]: 'Người dùng',
      },
      width: 16,
    },
    isActive: {
      label: 'Kích hoạt',
      type: 'boolean',
      import: false,
      width: 14,
    },
    createdAt: {
      label: 'Ngày tạo',
      type: 'date',
      import: false,
      format: 'dd/MM/yyyy HH:mm',
      width: 20,
    },
  },
  import: {
    enabled: true,
    beforeSave: hashImportedUsers,
  },
  export: {
    enabled: true,
    fileName: 'danh-sach-nguoi-dung.xlsx',
  },
});
