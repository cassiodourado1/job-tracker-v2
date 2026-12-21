import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { rejectNonLocal } from './common/security/local-only';
import type { Env } from './config/env';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService<Env, true>);

  app.useGlobalFilters(new AllExceptionsFilter());

  // Antes de tudo, inclusive do CORS: requisição recusada aqui não chega a
  // nenhuma rota. Ver `common/security/local-only.ts`.
  app.use((request: Request, response: Response, next: NextFunction) => {
    const rejection = rejectNonLocal({
      host: request.headers.host,
      method: request.method,
      contentType: request.headers['content-type'],
    });

    if (!rejection) {
      next();
      return;
    }

    response.status(rejection.status).json({
      statusCode: rejection.status,
      error: rejection.error,
      message: rejection.message,
    });
  });

  // O padrão é 100 KB, e o PDF do currículo (até 5 MB) chega em base64 dentro
  // do JSON, que o deixa um terço maior. Depois da barreira acima, para corpo
  // de requisição recusada nem ser lido.
  app.useBodyParser('json', { limit: '8mb' });

  app.enableCors({
    origin: config.get('WEB_ORIGIN', { infer: true }),
    credentials: true,
  });

  const port = config.get('PORT', { infer: true });
  const host = config.get('API_HOST', { infer: true });

  // Com host explícito: o padrão do Nest é 0.0.0.0, e esta API não tem
  // autenticação. Ver `API_HOST` em config/env.ts.
  await app.listen(port, host);

  Logger.log(`Worker ouvindo em http://${host}:${port}`, 'Bootstrap');
}

void bootstrap();
