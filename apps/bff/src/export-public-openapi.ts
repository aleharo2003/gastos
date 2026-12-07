import 'reflect-metadata';
import { writeFile } from 'node:fs/promises';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';

// Scan the real controller without booting the deployed app or calling FastAPI.
@Module({
  controllers: [AuthController],
  providers: [{ provide: AuthService, useValue: {} }],
})
class ContractModule {}

const target = process.argv[2];
if (!target) throw new Error('Indica el archivo OpenAPI de salida.');
const app = await NestFactory.create(ContractModule, { logger: false });
try {
  const config = new DocumentBuilder().setTitle('Piggo BFF').setVersion('1').addBearerAuth().build();
  const document = SwaggerModule.createDocument(app, config);
  await writeFile(target, JSON.stringify(document, null, 2) + '\n', 'utf8');
} finally {
  await app.close();
}
