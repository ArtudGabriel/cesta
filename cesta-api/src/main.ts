import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { join } from 'path';
import { AppModule } from './app.module';
import {
  buildVercelPreviewRegex,
  isAllowedOrigin,
  isRejectedPreflight,
  parseCorsWhitelist,
} from './common/cors/cors-origin';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { initSentry } from './common/sentry/sentry.init';
import { setupSwagger } from './swagger/swagger.setup';

async function bootstrap(): Promise<void> {
  initSentry();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  // Sprint 76 (P5): gzip de responses JSON — ~70% redução em payloads de
  // catálogo (listas de produtos). Vercel adiciona Brotli automaticamente
  // no frontend; Render pode adicionar br na edge sobre o gzip do app.
  app.use(compression());
  app.use(cookieParser());
  app.useStaticAssets(join(process.cwd(), 'uploads'), { prefix: '/uploads/' });
  app.setGlobalPrefix('api/v1', {
    // Sprint 193: /ready adicionado pro K8s/Render readiness probe convention
    // (controller /ready alias de /health/deep). Sem exclude a rota cai em
    // /api/v1/ready, quebra idiom prometido no PR #154.
    exclude: ['uploads/(.*)', 'health', 'health/deep', 'ready'],
  });
  app.enableShutdownHooks();
  const corsWhitelist = parseCorsWhitelist(
    config.get<string>('CORS_ORIGIN', 'http://localhost:3000'),
  );
  const vercelPreviewRegex = buildVercelPreviewRegex(
    config.get<string>('VERCEL_TEAM_SLUG', ''),
  );
  // Sprint 82: QA Sprint 80 viu OPTIONS → 404 pra origem fora do whitelist.
  // Pacote `cors` em callback(null,false) suprime ACAO e chama next(); Nest
  // não tem handler de OPTIONS registrado → 404. Interceptamos antes com 403
  // + Vary:Origin (semântica correta pra preflight rejeitada).
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (
      isRejectedPreflight(
        req.method,
        typeof origin === 'string' ? origin : undefined,
        corsWhitelist,
        vercelPreviewRegex,
      )
    ) {
      res.setHeader('Vary', 'Origin');
      res.status(403).end();
      return;
    }
    next();
  });
  app.enableCors({
    origin: (origin, callback) => {
      callback(null, isAllowedOrigin(origin, corsWhitelist, vercelPreviewRegex));
    },
    credentials: true,
    optionsSuccessStatus: 204,
    preflightContinue: false,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new TransformInterceptor());

  // Sprint 204: mount /api/docs + env-gated. Ver setupSwagger pra scope
  // + ADR 0021 pra decorator coverage plan S204 → S20X.
  setupSwagger(app);

  const port = config.get<number>('PORT', 3001);
  await app.listen(port, '0.0.0.0');
  const logger = new Logger('Bootstrap');
  logger.log(`Cesta API rodando em porta ${port}`);

  // Sprint 271 (ADR 0082): bootstrap-sync REMOVIDO. Anterior enfileirava 4
  // adapters (mercadona/dia/lidl/aldi) em paralelo a cada boot. Processor
  // concurrency=3 + ~3000 raw products por adapter estourou Render 512Mi →
  // OOM loop (3× oomKilled 15:43-15:46Z 2026-12-04, user hit 503 na lista +
  // comparar + desloga). Sprint 269b (ADR 0089): master cron noturno 03:00
  // CET enfileira os 5 slugs diários serial (concurrency=1); Froiz semanal
  // terça 06:00 CET. Fonte única pro refresh do catálogo. Primeiro boot
  // seed = `npm run sync:<slug>` manual.
  const autoSyncFlag = (process.env.AUTO_SYNC_ON_BOOT ?? '').trim().toLowerCase();
  if (autoSyncFlag === 'true' || autoSyncFlag === '1') {
    logger.warn(
      'AUTO_SYNC_ON_BOOT=true ignorado (S271 ADR 0082): bootstrap-sync removido para evitar OOM Render 512Mi. Use crons noturnos (03-07 CET) ou `npm run sync:<slug>`.',
    );
  }
}

bootstrap();
