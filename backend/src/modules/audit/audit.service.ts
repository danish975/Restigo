import { prisma, Prisma } from '../../lib/prisma';
import { logger } from '../../core/utils/logger';

/** Append-only record of sensitive actions (plan §5.1 audit_logs, §11.3). */
export interface AuditActor {
  userId?: string;
  role?: string;
}

/**
 * Records an audit entry. Never throws: a failed audit write is logged but must not fail the
 * business action that already happened.
 */
export const audit = async (
  actor: AuditActor | null,
  action: string,
  resourceType: string,
  resourceId: string,
  details: Record<string, unknown> = {}
): Promise<void> => {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: actor?.userId,
        actorRole: actor?.role ?? 'system',
        action,
        resourceType,
        resourceId,
        details: JSON.parse(JSON.stringify(details)) as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    logger.error({ err: error, action, resourceType, resourceId }, 'Failed to write audit log');
  }
};
