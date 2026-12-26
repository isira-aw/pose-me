import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import helmet from 'helmet';
import { config } from './config';
import { AppModule } from './app.module';
import { runMigrations } from './db/migrate';
import { bootstrapData } from './db/bootstrap';

async function main() {
  const log = new Logger('Main');
  if (process.env.AUTO_MIGRATE !== 'false') {
    await runMigrations();
    log.log('Database migrations are up to date');
  }
  await bootstrapData();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  app.setGlobalPrefix('api');
  app.set('trust proxy', config.trustProxy);
  app.useBodyParser('json', { limit: '25mb' });
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(compression());
  app.enableCors({
    origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
    credentials: false,
    allowedHeaders: ['content-type', 'authorization', 'x-terminal-token', 'x-sync-branch-code', 'x-sync-key'],
  });
  app.enableShutdownHooks();
  await app.listen(config.port, config.host);
  log.log(`POS server (${config.mode}${config.branchCode ? ' ' + config.branchCode : ''}) on http://${config.host}:${config.port}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
