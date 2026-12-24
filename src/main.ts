import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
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
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();
  const origins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: origins,
    methods: ['GET', 'POST', 'PUT'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Organisation-Id'],
  });
  const spec = parse(readFileSync('docs/openapi.yaml', 'utf8'));
  app.use('/docs', swagger.serve, swagger.setup(spec));
  return app;
}
if (require.main === module)
  createApp()
    .then((app) => app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0'))
    .catch((e) => {
      console.error('Backend startup failed:', e.message);
      process.exit(1);
    });
