export type CouponType = 'percentage' | 'fixed';

export interface Coupon {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  expiresAt: string | null;
  maxUses: number | null;
  maxUsesPerUser: number | null;
  usedCount: number;
  createdAt: string;
}

export interface CreateCouponInput {
  code: string;
  type: CouponType;
  value: number;
  expiresAt?: string | null;
  maxUses?: number | null;
  maxUsesPerUser?: number | null;
}

export interface RedeemCouponsInput {
  userId: string;
  orderTotal: number;
  codes: string[];
  orderId?: string;
  now?: Date;
}

export interface AppliedCouponBreakdown {
  code: string;
  type: CouponType;
  value: number;
  discountAmount: number;
}

export interface RedemptionResult {
  orderId: string | null;
  userId: string;
  orderTotal: number;
  discountAmount: number;
  finalTotal: number;
  appliedCoupons: AppliedCouponBreakdown[];
  redeemedAt: string;
}
