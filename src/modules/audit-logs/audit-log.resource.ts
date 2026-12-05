import { defineResource } from '@/infra/base/resource';
import { AuditLogConditionDto } from './dto/audit-log-condition.dto';
import { AuditLog } from './entities/audit-log.entity';

export const AuditLogResource = defineResource({
  entity: AuditLog,
  path: 'audit-logs',
  dto: {
    condition: AuditLogConditionDto,
  },
  routes: {
    only: ['getPage', 'getMany', 'getById'],
  },
  query: {
    filterable: [
      'uId',
      'uEmail',
      'action',
      'entityType',
      'entityId',
      'method',
      'requestType',
      'createdAt',
    ],
    sortable: ['createdAt', 'action'],
    searchable: ['uEmail', 'description', 'endpoint', 'entityId'],
  },
});
