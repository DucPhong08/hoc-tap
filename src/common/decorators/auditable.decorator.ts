import { SetMetadata } from '@nestjs/common';
import type { AuditAction } from '@/modules/audit-logs/enums/audit-action.enum';
import {
  AUDIT_LOG_KEY,
  AUDIT_LOG_METADATA,
  type AuditLogProps,
} from '@/modules/audit-logs/constants/audit-log.constant';

export { AUDIT_LOG_KEY, AUDIT_LOG_METADATA };
export type { AuditLogProps };

export interface AuditableOptions extends Omit<AuditLogProps, 'action'> {
  action?: AuditAction | string;
}

export const Auditable = (
  options: AuditableOptions = {},
): MethodDecorator & ClassDecorator => SetMetadata(AUDIT_LOG_KEY, options);
