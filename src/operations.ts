import {
  ArgumentsHost,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  Headers,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { PrismaService } from './prisma/prisma.service';

export function log(
  event: string,
  fields: Record<string, string | number> = {},
) {
  console.log(
    JSON.stringify({ timestamp: new Date().toISOString(), event, ...fields }),
  );
}

@Injectable()
export class RequestStats {
  private counts = {
    requests: 0,
    clientErrors: 0,
    serverErrors: 0,
    rateLimited: 0,
    durationMs: 0,
  };
  snapshot() {
    return { ...this.counts, uptimeSeconds: Math.floor(process.uptime()) };
  }
  middleware = (req: Request, res: Response, next: NextFunction) => {
    const started = performance.now(),
      requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.once('finish', () => {
      const status = res.statusCode,
        durationMs = Math.round(performance.now() - started);
      this.counts.requests++;
      this.counts.durationMs += durationMs;
      if (status >= 500) this.counts.serverErrors++;
      else if (status >= 400) this.counts.clientErrors++;
      if (status === 429) this.counts.rateLimited++;
      // Avoid URL parameters, headers, raw paths, database errors and request bodies.
      if (process.env.NODE_ENV !== 'test')
        log('http', {
          requestId,
          status,
          durationMs,
          method: req.method,
          route: req.route?.path ?? 'unmatched',
        });
    });
    next();
  };
}

@Catch()
export class SafeErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return res.end();
    if (error instanceof HttpException && error.getStatus() < 500) {
      const body = error.getResponse();
      return res
        .status(error.getStatus())
        .json(
          typeof body === 'string'
            ? { statusCode: error.getStatus(), message: body }
            : body,
        );
    }
    const status = error instanceof HttpException ? error.getStatus() : 500;
    res
      .status(status)
      .json({
        statusCode: status,
        message: 'Request failed',
        requestId: res.getHeader('X-Request-Id'),
      });
  }
}

@Controller()
export class OperationsController {
  constructor(
    private db: PrismaService,
    private stats: RequestStats,
  ) {}
  @Get('ready')
  async ready() {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.db.$queryRaw`SELECT 1 FROM "Organisation"
 UNION ALL SELECT 1 FROM "Membership"
 UNION ALL SELECT 1 FROM "Invoice"
 UNION ALL SELECT 1 FROM "Payment"
 UNION ALL SELECT 1 FROM "Customer"
 UNION ALL SELECT 1 FROM "PaymentAllocation"
 UNION ALL SELECT 1 FROM "PaymentEvent"
 UNION ALL SELECT 1 FROM "CheckoutLink"
 UNION ALL SELECT 1 FROM "CheckoutEvent"
 UNION ALL SELECT 1 FROM "CollectionCase"
 UNION ALL SELECT 1 FROM "Reminder" LIMIT 0`,
        new Promise((_, reject) => {
          timer = setTimeout(reject, 2000);
        }),
      ]);
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException('Not ready');
    } finally {
      clearTimeout(timer);
    }
  }
  @Get('metrics')
  metrics(@Headers('authorization') header?: string) {
    const token = process.env.METRICS_TOKEN;
    if (!token) throw new NotFoundException();
    const actual = Buffer.from(header ?? ''),
      expected = Buffer.from('Bearer ' + token);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new UnauthorizedException();
    return this.stats.snapshot();
  }
}
