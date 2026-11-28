import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  ConflictError,
  NotFoundError,
  UnprocessableError,
  ValidationError,
} from '../domain/errors';
import type {
  AppliedCouponBreakdown,
  Coupon,
  CouponType,
  CreateCouponInput,
  RedeemCouponsInput,
  RedemptionResult,
} from '../domain/types';

interface CouponRow {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  expires_at: string | null;
  max_uses: number | null;
  max_uses_per_user: number | null;
  used_count: number;
  created_at: string;
}

function mapCouponRow(row: CouponRow): Coupon {
  return {
    id: row.id,
    code: row.code,
    type: row.type,
    value: row.value,
    expiresAt: row.expires_at,
    maxUses: row.max_uses,
    maxUsesPerUser: row.max_uses_per_user,
    usedCount: row.used_count,
    createdAt: row.created_at,
  };
}

export function normalizeCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function fromCents(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

export class CouponService {
  constructor(private readonly db: Database.Database) {}

  createCoupon(input: CreateCouponInput): Coupon {
    const code = normalizeCouponCode(input.code);
    if (!code) {
      throw new ValidationError('INVALID_COUPON_CODE', 'Coupon code cannot be empty.');
    }

    if (input.value <= 0 || !Number.isFinite(input.value)) {
      throw new ValidationError('INVALID_COUPON_VALUE', 'Coupon value must be greater than zero.');
    }

    if (input.type === 'percentage' && input.value > 100) {
      throw new ValidationError(
        'INVALID_PERCENTAGE_VALUE',
        'Percentage coupon value cannot exceed 100.',
      );
    }

    let normalizedExpiresAt: string | null = null;
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      const parsed = Date.parse(input.expiresAt);
      if (Number.isNaN(parsed)) {
        throw new ValidationError('INVALID_EXPIRATION_DATE', 'expiresAt must be a valid ISO date.');
      }
      normalizedExpiresAt = new Date(parsed).toISOString();
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    try {
      this.db
        .prepare(
          `INSERT INTO coupons (
            id, code, type, value, expires_at, max_uses, max_uses_per_user, used_count, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(
          id,
          code,
          input.type,
          input.value,
          normalizedExpiresAt,
          input.maxUses ?? null,
          input.maxUsesPerUser ?? null,
          createdAt,
        );
    } catch (error: unknown) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE'
      ) {
        throw new ConflictError('COUPON_ALREADY_EXISTS', `Coupon "${code}" already exists.`);
      }
      throw error;
    }

    return this.getCouponByCode(code);
  }

  getCouponByCode(rawCode: string): Coupon {
    const code = normalizeCouponCode(rawCode);
    const row = this.db
      .prepare('SELECT * FROM coupons WHERE code = ?')
      .get(code) as CouponRow | undefined;

    if (!row) {
      throw new NotFoundError('COUPON_NOT_FOUND', `Coupon "${code}" was not found.`);
    }

    return mapCouponRow(row);
  }

  listCoupons(): Coupon[] {
    const rows = this.db
      .prepare('SELECT * FROM coupons ORDER BY created_at DESC')
      .all() as CouponRow[];
    return rows.map(mapCouponRow);
  }

  redeemCoupons(input: RedeemCouponsInput): RedemptionResult {
    const userId = input.userId.trim();
    if (!userId) {
      throw new ValidationError('INVALID_USER_ID', 'userId cannot be empty.');
    }

    if (!Number.isFinite(input.orderTotal) || input.orderTotal < 0) {
      throw new ValidationError(
        'INVALID_ORDER_TOTAL',
        'orderTotal must be a non-negative finite number.',
      );
    }

    if (input.codes.length === 0) {
      throw new ValidationError('EMPTY_COUPON_LIST', 'At least one coupon code is required.');
    }

    const normalizedCodes = input.codes.map(normalizeCouponCode);
    if (normalizedCodes.some((c) => !c)) {
      throw new ValidationError('INVALID_COUPON_CODE', 'Coupon codes cannot be empty.');
    }

    if (new Set(normalizedCodes).size !== normalizedCodes.length) {
      throw new ValidationError(
        'DUPLICATE_COUPON_IN_REQUEST',
        'Duplicate coupon codes are not allowed in a single redemption.',
      );
    }

    const orderId = input.orderId?.trim() || null;
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const executeRedemption = this.db.transaction((): RedemptionResult => {
      const selectCouponStmt = this.db.prepare('SELECT * FROM coupons WHERE code = ?');
      const coupons: Coupon[] = [];

      for (const code of normalizedCodes) {
        const row = selectCouponStmt.get(code) as CouponRow | undefined;
        if (!row) {
          throw new NotFoundError('COUPON_NOT_FOUND', `Coupon "${code}" was not found.`);
        }
        coupons.push(mapCouponRow(row));
      }

      // Check percentage combination rule within this request.
      const percentageCoupons = coupons.filter((c) => c.type === 'percentage');
      if (percentageCoupons.length > 1) {
        throw new ConflictError(
          'PERCENTAGE_COUPON_COMBINATION_NOT_ALLOWED',
          'Percentage coupons cannot be combined with another percentage coupon.',
        );
      }

      // Check existing redemptions for the same orderId, if provided.
      if (orderId) {
        const existingOrderCoupons = this.db
          .prepare(
            `SELECT c.id, c.code, c.type
             FROM redemptions r
             JOIN coupons c ON c.id = r.coupon_id
             WHERE r.order_id = ?`,
          )
          .all(orderId) as Array<{ id: string; code: string; type: CouponType }>;

        for (const coupon of coupons) {
          if (existingOrderCoupons.some((existing) => existing.id === coupon.id)) {
            throw new ConflictError(
              'COUPON_ALREADY_APPLIED_TO_ORDER',
              `Coupon "${coupon.code}" has already been applied to order "${orderId}".`,
            );
          }
        }

        const orderAlreadyHasPercentage = existingOrderCoupons.some(
          (existing) => existing.type === 'percentage',
        );
        if (orderAlreadyHasPercentage && percentageCoupons.length > 0) {
          throw new ConflictError(
            'PERCENTAGE_COUPON_COMBINATION_NOT_ALLOWED',
            `Order "${orderId}" already has a percentage coupon applied.`,
          );
        }
      }

      const countUserRedemptionsStmt = this.db.prepare(
        'SELECT COUNT(*) as count FROM redemptions WHERE coupon_id = ? AND user_id = ?',
      );

      for (const coupon of coupons) {
        if (coupon.expiresAt !== null && nowMs >= Date.parse(coupon.expiresAt)) {
          throw new UnprocessableError(
            'COUPON_EXPIRED',
            `Coupon "${coupon.code}" has expired.`,
          );
        }

        if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
          throw new ConflictError(
            'COUPON_USAGE_LIMIT_REACHED',
            `Coupon "${coupon.code}" has reached its total usage limit.`,
          );
        }

        if (coupon.maxUsesPerUser !== null) {
          const { count } = countUserRedemptionsStmt.get(coupon.id, userId) as {
            count: number;
          };
          if (count >= coupon.maxUsesPerUser) {
            throw new ConflictError(
              'USER_USAGE_LIMIT_REACHED',
              `User "${userId}" has reached the usage limit for coupon "${coupon.code}".`,
            );
          }
        }
      }

      const orderTotalCents = toCents(input.orderTotal);
      let remainingTotalCents = orderTotalCents;
      const appliedCoupons: AppliedCouponBreakdown[] = [];

      const incrementUsageStmt = this.db.prepare(
        `UPDATE coupons
         SET used_count = used_count + 1
         WHERE id = ? AND (max_uses IS NULL OR used_count < max_uses)`,
      );

      const insertRedemptionStmt = this.db.prepare(
        `INSERT INTO redemptions (
          id, coupon_id, user_id, order_id, order_total_cents, discount_cents, final_total_cents, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const coupon of coupons) {
        const rawDiscountCents =
          coupon.type === 'percentage'
            ? Math.round((orderTotalCents * coupon.value) / 100)
            : toCents(coupon.value);

        const appliedDiscountCents = Math.min(remainingTotalCents, rawDiscountCents);
        remainingTotalCents -= appliedDiscountCents;

        const updateResult = incrementUsageStmt.run(coupon.id);
        if (updateResult.changes !== 1) {
          throw new ConflictError(
            'COUPON_USAGE_LIMIT_REACHED',
            `Coupon "${coupon.code}" has reached its total usage limit.`,
          );
        }

        insertRedemptionStmt.run(
          crypto.randomUUID(),
          coupon.id,
          userId,
          orderId,
          orderTotalCents,
          appliedDiscountCents,
          remainingTotalCents,
          nowIso,
        );

        appliedCoupons.push({
          code: coupon.code,
          type: coupon.type,
          value: coupon.value,
          discountAmount: fromCents(appliedDiscountCents),
        });
      }

      const totalDiscountCents = orderTotalCents - remainingTotalCents;

      return {
        orderId,
        userId,
        orderTotal: fromCents(orderTotalCents),
        discountAmount: fromCents(totalDiscountCents),
        finalTotal: fromCents(remainingTotalCents),
        appliedCoupons,
        redeemedAt: nowIso,
      };
    });

    return executeRedemption.immediate();
  }
}
