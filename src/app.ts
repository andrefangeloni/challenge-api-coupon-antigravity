import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { createDatabase } from './db/database';
import { AppError } from './domain/errors';
import { registerCouponRoutes } from './routes/coupons';
import { CouponService } from './services/couponService';

export interface AppOptions {
  dbPath?: string;
  logger?: boolean;
}

export function buildApp(options: AppOptions = {}): FastifyInstance {
  const dbPath = options.dbPath ?? process.env.DB_PATH ?? './data/coupons.db';
  const db = createDatabase(dbPath);
  const couponService = new CouponService(db);

  const app = Fastify({
    logger: options.logger ?? false,
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request payload.',
          details: error.issues,
        },
      });
    }

    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
        },
      });
    }

    app.log.error(error);
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred.',
      },
    });
  });

  app.addHook('onClose', async () => {
    db.close();
  });

  registerCouponRoutes(app, couponService);

  return app;
}
