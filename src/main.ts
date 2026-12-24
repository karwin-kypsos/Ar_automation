import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { RequestStats, SafeErrors, log } from './operations';
import { AppModule } from './app.module';
import swagger from 'swagger-ui-express';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
export async function createApp() {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Invalid PORT');
  if (
    !/^postgres(ql)?:$/.test(new URL(process.env.DATABASE_URL ?? '').protocol)
  )
    throw Error('Invalid DATABASE_URL');
  const production = process.env.NODE_ENV === 'production';
  const limit = Number(process.env.RATE_LIMIT_PER_MINUTE ?? 300);
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw Error('Invalid rate limit');
  if (process.env.METRICS_TOKEN && process.env.METRICS_TOKEN.length < 32)
    throw Error('Invalid metrics token');
  const origins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  for (const origin of origins) {
    const url = new URL(origin);
    if (
      url.origin !== origin ||
      !['http:', 'https:'].includes(url.protocol) ||
      (production && url.protocol !== 'https:')
    )
      throw Error('Invalid CORS origin');
  }
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    abortOnError: false,
    ...(production ? { logger: false as const } : {}),
  });
  const server = app.getHttpAdapter().getInstance();
  const proxies = process.env.TRUSTED_PROXY_CIDRS?.split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (proxies?.length) {
    if (proxies.some((x) => x.endsWith('/0')))
      throw Error('Unrestricted proxy trust');
    server.set('trust proxy', proxies);
  }
  app.use(app.get(RequestStats).middleware);
  app.use(
    helmet({
      strictTransportSecurity: production ? undefined : false,
      contentSecurityPolicy: production ? undefined : false,
    }),
  );
  app.enableCors({
    origin: origins,
    exposedHeaders: ['X-Request-Id', 'RateLimit', 'Retry-After'],
    methods: ['GET', 'POST', 'PUT'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Organisation-Id'],
  });
  app.use(
    rateLimit({
      windowMs: 60000,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) =>
        ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown'),
      skip: (req) =>
        req.method === 'GET' &&
        ['/api/v1/health', '/api/v1/ready'].includes(req.path),
      message: { statusCode: 429, message: 'Too many requests' },
    }),
  );
  app.useGlobalFilters(new SafeErrors());
  app.getHttpServer().requestTimeout = 30000;
  app.getHttpServer().headersTimeout = 15000;
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();
  if (!production) {
    const spec = parse(readFileSync('docs/openapi.yaml', 'utf8'));
    app.use('/docs', swagger.serve, swagger.setup(spec));
  }
  return app;
}
if (require.main === module)
  createApp()
    .then((app) => app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0'))
    .then(() => log('listening'))
    .catch((e) => {
      if (process.env.NODE_ENV === 'production') log('startup_failed');
      else console.error('Backend startup failed:', e.message);
      process.exit(1);
    });
