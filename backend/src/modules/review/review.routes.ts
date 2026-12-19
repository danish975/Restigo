import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma, Tx } from '../../lib/prisma';
import { authenticate, authorize } from '../../core/middleware/auth';
import { validate } from '../../core/middleware/validate';
import { BadRequestError, NotFoundError, ConflictError } from '../../core/errors';
import { isUniqueViolation } from '../../core/utils/transaction';
import { uuid, pageQuery, paginate } from '../../core/utils/validators';

const router = Router();

const createReviewDto = z.object({
  bookingId: uuid,
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().min(3).max(200),
  comment: z.string().trim().min(10).max(2000),
  images: z.array(z.string().url()).max(5).optional(),
}).strict();

const respondDto = z.object({ message: z.string().trim().min(5).max(1000) }).strict();

type ReviewRow = Awaited<ReturnType<typeof prisma.review.findFirstOrThrow<{ include: { user: { select: { firstName: true; lastName: true; avatarUrl: true } } } }>>>;

const toReviewDTO = (r: ReviewRow) => ({
  id: r.id,
  propertyId: r.propertyId,
  bookingId: r.bookingId,
  rating: r.rating,
  title: r.title,
  comment: r.comment,
  images: r.images,
  response: r.responseMessage ? { message: r.responseMessage, respondedAt: r.respondedAt } : undefined,
  isVerified: r.isVerified,
  helpful: r.helpfulCount,
  userId: { firstName: r.user.firstName, lastName: r.user.lastName, avatar: r.user.avatarUrl },
  createdAt: r.createdAt,
});

const userSelect = { select: { firstName: true, lastName: true, avatarUrl: true } } as const;

/** Recomputes a property's denormalised rating inside the same transaction as the change. */
const refreshRating = async (tx: Tx, propertyId: string) => {
  const stats = await tx.review.aggregate({ where: { propertyId }, _avg: { rating: true }, _count: true });
  await tx.property.update({
    where: { id: propertyId },
    data: { ratingAverage: Math.round((stats._avg.rating ?? 0) * 10) / 10, ratingCount: stats._count },
  });
};

// POST /reviews — only the guest of a completed stay, once per booking
router.post('/', authenticate, validate(createReviewDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as z.infer<typeof createReviewDto>;
    const booking = await prisma.booking.findFirst({ where: { id: input.bookingId, userId: req.user!.userId, status: 'completed' } });
    if (!booking) throw new BadRequestError('You can only review your completed stays');

    const review = await prisma.$transaction(async (tx) => {
      const created = await tx.review.create({
        data: {
          bookingId: booking.id, userId: booking.userId, propertyId: booking.propertyId,
          rating: input.rating, title: input.title, comment: input.comment, images: input.images ?? [],
        },
        include: { user: userSelect },
      });
      await refreshRating(tx, booking.propertyId);
      return created;
    });
    res.status(201).json({ success: true, data: toReviewDTO(review) });
  } catch (error) {
    if (isUniqueViolation(error)) return next(new ConflictError('You have already reviewed this stay'));
    next(error);
  }
});

// GET /reviews/property/:propertyId — public, with rating distribution
router.get('/property/:propertyId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const propertyId = uuid.parse(req.params.propertyId);
    const q = pageQuery.extend({ sort: z.enum(['-createdAt', 'createdAt', '-rating', 'rating', '-helpful']).default('-createdAt') }).parse(req.query);
    const orderBy = {
      '-createdAt': { createdAt: 'desc' as const }, createdAt: { createdAt: 'asc' as const },
      '-rating': { rating: 'desc' as const }, rating: { rating: 'asc' as const }, '-helpful': { helpfulCount: 'desc' as const },
    }[q.sort];

    const [reviews, total, distribution] = await Promise.all([
      prisma.review.findMany({ where: { propertyId }, include: { user: userSelect }, orderBy, skip: (q.page - 1) * q.limit, take: q.limit }),
      prisma.review.count({ where: { propertyId } }),
      prisma.review.groupBy({ by: ['rating'], where: { propertyId }, _count: true, orderBy: { rating: 'desc' } }),
    ]);
    res.json({
      success: true,
      data: {
        reviews: reviews.map(toReviewDTO),
        distribution: distribution.map((d) => ({ _id: d.rating, rating: d.rating, count: d._count })),
        pagination: paginate(q.page, q.limit, total),
      },
    });
  } catch (error) { next(error); }
});

// PATCH /reviews/:reviewId/respond — host of the reviewed property (or admin)
router.patch('/:reviewId/respond', authenticate, authorize('provider', 'admin'), validate(respondDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reviewId = uuid.parse(req.params.reviewId);
    const review = await prisma.review.findFirst({
      where: { id: reviewId, ...(req.user!.role !== 'admin' && { property: { hostId: req.user!.userId } }) },
    });
    if (!review) throw new NotFoundError('Review');
    const updated = await prisma.review.update({
      where: { id: review.id },
      data: { responseMessage: req.body.message, respondedAt: new Date() },
      include: { user: userSelect },
    });
    res.json({ success: true, data: toReviewDTO(updated) });
  } catch (error) { next(error); }
});

// POST /reviews/:reviewId/helpful
router.post('/:reviewId/helpful', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reviewId = uuid.parse(req.params.reviewId);
    const review = await prisma.review.update({ where: { id: reviewId }, data: { helpfulCount: { increment: 1 } } });
    res.json({ success: true, data: { helpful: review.helpfulCount } });
  } catch (error) { next(error); }
});

// DELETE /reviews/:reviewId — author or admin
router.delete('/:reviewId', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reviewId = uuid.parse(req.params.reviewId);
    const review = await prisma.review.findFirst({
      where: { id: reviewId, ...(req.user!.role !== 'admin' && { userId: req.user!.userId }) },
    });
    if (!review) throw new NotFoundError('Review');
    await prisma.$transaction(async (tx) => {
      await tx.review.delete({ where: { id: review.id } });
      await refreshRating(tx, review.propertyId);
    });
    res.json({ success: true, message: 'Review deleted' });
  } catch (error) { next(error); }
});

export default router;
