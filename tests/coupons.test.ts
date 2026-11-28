import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createDatabase } from '../src/db/database';
import { CouponService } from '../src/services/couponService';

function futureIso(offsetMs = 60 * 60 * 1000): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function pastIso(offsetMs = 60 * 60 * 1000): string {
  return new Date(Date.now() - offsetMs).toISOString();
}

describe('Coupon REST API', () => {
  let tmpDir: string;
  let dbPath: string;
  let app: FastifyInstance;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coupon-api-test-'));
    dbPath = path.join(tmpDir, 'test.db');
    app = buildApp({ dbPath });
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates, lists, and fetches coupons with normalized codes', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: {
        code: '  save15  ',
        type: 'percentage',
        value: 15,
        expiresAt: futureIso(),
        maxUses: 100,
        maxUsesPerUser: 2,
      },
    });

    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.code).toBe('SAVE15');
    expect(created.usedCount).toBe(0);

    const getRes = await app.inject({ method: 'GET', url: '/coupons/save15' });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().id).toBe(created.id);

    const listRes = await app.inject({ method: 'GET', url: '/coupons' });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json()).toHaveLength(1);
  });

  it('rejects duplicate coupon codes and invalid percentage values', async () => {
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'DUP10', type: 'fixed', value: 10 },
    });

    const dupRes = await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'dup10', type: 'fixed', value: 20 },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe('COUPON_ALREADY_EXISTS');

    const invalidPct = await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'TOO_HIGH', type: 'percentage', value: 120 },
    });
    expect(invalidPct.statusCode).toBe(400);
    expect(invalidPct.json().error.code).toBe('INVALID_PERCENTAGE_VALUE');
  });

  it('rejects expired coupons without incrementing usedCount', async () => {
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: {
        code: 'EXPIRED20',
        type: 'percentage',
        value: 20,
        expiresAt: pastIso(),
      },
    });

    const redeemRes = await app.inject({
      method: 'POST',
      url: '/coupons/EXPIRED20/redeem',
      payload: { userId: 'user-1', orderTotal: 100 },
    });

    expect(redeemRes.statusCode).toBe(422);
    expect(redeemRes.json().error.code).toBe('COUPON_EXPIRED');

    const couponRes = await app.inject({ method: 'GET', url: '/coupons/EXPIRED20' });
    expect(couponRes.json().usedCount).toBe(0);
  });

  it('enforces total usage limit and per-user usage limit', async () => {
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: {
        code: 'LIMITED',
        type: 'fixed',
        value: 10,
        maxUses: 2,
        maxUsesPerUser: 1,
      },
    });

    const first = await app.inject({
      method: 'POST',
      url: '/coupons/LIMITED/redeem',
      payload: { userId: 'user-1', orderTotal: 50 },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().finalTotal).toBe(40);

    // Same user exceeds maxUsesPerUser = 1
    const sameUserSecond = await app.inject({
      method: 'POST',
      url: '/coupons/LIMITED/redeem',
      payload: { userId: 'user-1', orderTotal: 50 },
    });
    expect(sameUserSecond.statusCode).toBe(409);
    expect(sameUserSecond.json().error.code).toBe('USER_USAGE_LIMIT_REACHED');

    // Different user takes the 2nd (and last) total use
    const otherUser = await app.inject({
      method: 'POST',
      url: '/coupons/LIMITED/redeem',
      payload: { userId: 'user-2', orderTotal: 50 },
    });
    expect(otherUser.statusCode).toBe(200);

    // Third user exceeds total maxUses = 2
    const thirdUser = await app.inject({
      method: 'POST',
      url: '/coupons/LIMITED/redeem',
      payload: { userId: 'user-3', orderTotal: 50 },
    });
    expect(thirdUser.statusCode).toBe(409);
    expect(thirdUser.json().error.code).toBe('COUPON_USAGE_LIMIT_REACHED');
  });

  it('prevents combining two percentage coupons in one request or on the same order', async () => {
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'PCT10', type: 'percentage', value: 10 },
    });
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'PCT20', type: 'percentage', value: 20 },
    });
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'FIX15', type: 'fixed', value: 15 },
    });

    // Combining two percentage coupons in a single request fails atomically
    const twoPct = await app.inject({
      method: 'POST',
      url: '/coupons/redeem',
      payload: {
        userId: 'user-1',
        orderTotal: 100,
        codes: ['PCT10', 'PCT20'],
      },
    });
    expect(twoPct.statusCode).toBe(409);
    expect(twoPct.json().error.code).toBe('PERCENTAGE_COUPON_COMBINATION_NOT_ALLOWED');

    // Combining percentage + fixed is allowed
    const pctPlusFixed = await app.inject({
      method: 'POST',
      url: '/coupons/redeem',
      payload: {
        userId: 'user-1',
        orderId: 'order-123',
        orderTotal: 100,
        codes: ['PCT10', 'FIX15'],
      },
    });
    expect(pctPlusFixed.statusCode).toBe(200);
    expect(pctPlusFixed.json().discountAmount).toBe(25);
    expect(pctPlusFixed.json().finalTotal).toBe(75);

    // Attempting to add another percentage coupon to the same orderId fails
    const secondPctOnOrder = await app.inject({
      method: 'POST',
      url: '/coupons/PCT20/redeem',
      payload: {
        userId: 'user-1',
        orderId: 'order-123',
        orderTotal: 75,
      },
    });
    expect(secondPctOnOrder.statusCode).toBe(409);
    expect(secondPctOnOrder.json().error.code).toBe('PERCENTAGE_COUPON_COMBINATION_NOT_ALLOWED');
  });

  it('never lets discount make the order total negative', async () => {
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'BIGFIX', type: 'fixed', value: 120 },
    });
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: { code: 'HALF', type: 'percentage', value: 50 },
    });

    const singleOverflow = await app.inject({
      method: 'POST',
      url: '/coupons/BIGFIX/redeem',
      payload: { userId: 'user-1', orderTotal: 45.5 },
    });
    expect(singleOverflow.statusCode).toBe(200);
    expect(singleOverflow.json().discountAmount).toBe(45.5);
    expect(singleOverflow.json().finalTotal).toBe(0);

    const combinedOverflow = await app.inject({
      method: 'POST',
      url: '/coupons/redeem',
      payload: {
        userId: 'user-2',
        orderTotal: 100,
        codes: ['HALF', 'BIGFIX'],
      },
    });
    expect(combinedOverflow.statusCode).toBe(200);
    expect(combinedOverflow.json().discountAmount).toBe(100);
    expect(combinedOverflow.json().finalTotal).toBe(0);
  });

  it('handles concurrent HTTP redemptions safely for the last available use', async () => {
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: {
        code: 'LASTONE',
        type: 'fixed',
        value: 25,
        maxUses: 2,
      },
    });

    // Consume 1 of 2 uses, leaving exactly 1 use remaining
    const warmUp = await app.inject({
      method: 'POST',
      url: '/coupons/LASTONE/redeem',
      payload: { userId: 'user-0', orderTotal: 100 },
    });
    expect(warmUp.statusCode).toBe(200);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });

    // Fire 10 simultaneous HTTP requests competing for the last available use
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        fetch(`${address}/coupons/LASTONE/redeem`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: `concurrent-user-${idx}`, orderTotal: 100 }),
        }),
      ),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);

    const couponRes = await app.inject({ method: 'GET', url: '/coupons/LASTONE' });
    expect(couponRes.json().usedCount).toBe(2);
  });

  it('handles concurrent per-user redemptions safely when maxUsesPerUser is 1', async () => {
    await app.inject({
      method: 'POST',
      url: '/coupons',
      payload: {
        code: 'ONEPERUSER',
        type: 'percentage',
        value: 10,
        maxUses: 10,
        maxUsesPerUser: 1,
      },
    });

    const address = await app.listen({ port: 0, host: '127.0.0.1' });

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${address}/coupons/ONEPERUSER/redeem`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: 'same-user', orderTotal: 200 }),
        }),
      ),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(4);

    const couponRes = await app.inject({ method: 'GET', url: '/coupons/ONEPERUSER' });
    expect(couponRes.json().usedCount).toBe(1);
  });

  it('serializes concurrent redemptions across separate SQLite connections', async () => {
    const db1 = createDatabase(dbPath);
    const db2 = createDatabase(dbPath);
    const service1 = new CouponService(db1);
    const service2 = new CouponService(db2);

    try {
      service1.createCoupon({
        code: 'CROSSCONN',
        type: 'fixed',
        value: 10,
        maxUses: 1,
      });

      const results = await Promise.allSettled([
        Promise.resolve().then(() =>
          service1.redeemCoupons({ userId: 'u1', orderTotal: 50, codes: ['CROSSCONN'] }),
        ),
        Promise.resolve().then(() =>
          service2.redeemCoupons({ userId: 'u2', orderTotal: 50, codes: ['CROSSCONN'] }),
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(service1.getCouponByCode('CROSSCONN').usedCount).toBe(1);
    } finally {
      db1.close();
      db2.close();
    }
  });
});
