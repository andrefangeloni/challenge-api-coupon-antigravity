import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CouponService } from '../services/couponService';

const createCouponSchema = z.object({
  code: z.string().trim().min(1),
  type: z.enum(['percentage', 'fixed']),
  value: z.number().positive(),
  expiresAt: z.string().datetime().nullable().optional(),
  maxUses: z.number().int().positive().nullable().optional(),
  maxUsesPerUser: z.number().int().positive().nullable().optional(),
});

const redeemCouponsSchema = z.object({
  userId: z.string().trim().min(1),
  orderTotal: z.number().nonnegative(),
  codes: z.array(z.string().trim().min(1)).min(1),
  orderId: z.string().trim().min(1).optional(),
});

const redeemSingleCouponSchema = z.object({
  userId: z.string().trim().min(1),
  orderTotal: z.number().nonnegative(),
  orderId: z.string().trim().min(1).optional(),
});

export function registerCouponRoutes(app: FastifyInstance, couponService: CouponService): void {
  app.get('/health', async () => {
    return { status: 'ok' };
  });

  app.post('/coupons', async (request, reply) => {
    const body = createCouponSchema.parse(request.body);
    const coupon = couponService.createCoupon(body);
    return reply.status(201).send(coupon);
  });

  app.get('/coupons', async () => {
    return couponService.listCoupons();
  });

  app.get<{ Params: { code: string } }>('/coupons/:code', async (request) => {
    return couponService.getCouponByCode(request.params.code);
  });

  app.post('/coupons/redeem', async (request, reply) => {
    const body = redeemCouponsSchema.parse(request.body);
    const result = couponService.redeemCoupons(body);
    return reply.status(200).send(result);
  });

  app.post<{ Params: { code: string } }>('/coupons/:code/redeem', async (request, reply) => {
    const body = redeemSingleCouponSchema.parse(request.body);
    const result = couponService.redeemCoupons({
      userId: body.userId,
      orderTotal: body.orderTotal,
      orderId: body.orderId,
      codes: [request.params.code],
    });
    return reply.status(200).send(result);
  });
}
