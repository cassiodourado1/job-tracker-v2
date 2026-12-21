import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { PrismaClient } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Banco descartável para os testes de candidatura por email. Só specs usam.
 *
 * Sobe as migrations DE VERDADE, na ordem, então o que passa aqui passa no
 * schema que o seu banco vai ter. Trava, reserva e concorrência são do
 * Postgres: um Prisma de mentira só confirmaria o que o teste já supõe.
 */
export interface BancoDescartavel {
  prisma: PrismaService;
  /** Outra instância do app no mesmo banco. */
  outraInstancia(): PrismaService;
  drop(): Promise<void>;
}

const MIGRATIONS = join(__dirname, '../../prisma/migrations');

export async function criarBancoDescartavel(
  adminUrl: string,
): Promise<BancoDescartavel> {
  const name = `candidatura_email_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;

  const setup = new Client({ connectionString: url.toString() });
  await setup.connect();

  for (const entry of readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
    .sort()) {
    await setup.query(
      readFileSync(join(MIGRATIONS, entry, 'migration.sql'), 'utf8'),
    );
  }

  await setup.end();

  const clients: PrismaClient[] = [];
  const connect = (): PrismaService => {
    const client = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.toString() }),
    });
    clients.push(client);

    return client as PrismaService;
  };

  return {
    prisma: connect(),
    outraInstancia: connect,
    async drop() {
      await Promise.all(clients.map((client) => client.$disconnect()));
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
