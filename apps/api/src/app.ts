import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { AppConfig } from './config';

export function createApp(config: AppConfig): Promise<INestApplication> {
  return NestFactory.create(AppModule.register(config), config.logger === false ? { logger: false } : {});
}
