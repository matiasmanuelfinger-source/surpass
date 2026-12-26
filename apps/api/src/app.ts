import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { AppConfig } from './config';

/** Tamaño máximo de un pedido. Lo define la planilla del padrón, que viaja como texto. */
const MAX_BODY_SIZE = '3mb';

export async function createApp(config: AppConfig): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config),
    config.logger === false ? { logger: false } : {},
  );
  app.useBodyParser('json', { limit: MAX_BODY_SIZE });
  // Las rutas que se publican (avisos de pago, agente de los equipos) no dicen con qué está hecha la API.
  app.disable('x-powered-by');
  return app;
}
