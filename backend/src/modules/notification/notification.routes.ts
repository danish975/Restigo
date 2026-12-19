import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { authenticate } from '../../core/middleware/auth';
import { NotFoundError } from '../../core/errors';
import { uuid, pageQuery, paginate } from '../../core/utils/validators';

/** In-app notifications for the signed-in user (written by sendUserNotification). */
const router = Router();
router.use(authenticate);

// GET /notifications?unread=true
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.extend({ unread: z.enum(['true', 'false']).optional() }).parse(req.query);
    const userId = req.user!.userId;
    const where = { userId, ...(q.unread === 'true' && { read: false }) };
    const [notifications, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId, read: false } }),
    ]);
    res.json({ success: true, data: { notifications, unreadCount, pagination: paginate(q.page, q.limit, total) } });
  } catch (error) { next(error); }
});

// PATCH /notifications/read-all
router.patch('/read-all', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await prisma.notification.updateMany({ where: { userId: req.user!.userId, read: false }, data: { read: true } });
    res.json({ success: true, data: { modifiedCount: result.count } });
  } catch (error) { next(error); }
});

// PATCH /notifications/:id/read
router.patch('/:notificationId/read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = uuid.parse(req.params.notificationId);
    const result = await prisma.notification.updateMany({ where: { id, userId: req.user!.userId }, data: { read: true } });
    if (result.count === 0) throw new NotFoundError('Notification');
    res.json({ success: true, data: await prisma.notification.findUnique({ where: { id } }) });
  } catch (error) { next(error); }
});

// DELETE /notifications/:id
router.delete('/:notificationId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = uuid.parse(req.params.notificationId);
    const result = await prisma.notification.deleteMany({ where: { id, userId: req.user!.userId } });
    if (result.count === 0) throw new NotFoundError('Notification');
    res.json({ success: true, message: 'Notification deleted' });
  } catch (error) { next(error); }
});

// DELETE /notifications — clear all
router.delete('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await prisma.notification.deleteMany({ where: { userId: req.user!.userId } });
    res.json({ success: true, data: { deletedCount: result.count } });
  } catch (error) { next(error); }
});

export default router;
