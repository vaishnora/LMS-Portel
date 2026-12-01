import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { env } from './env.ts';

const databaseUrl = new URL(env.DATABASE_URL);
const schema = databaseUrl.searchParams.get('schema') ?? 'public';
databaseUrl.searchParams.delete('schema');

const adapter = new PrismaPg({
  connectionString: databaseUrl.toString(),
  max: env.DATABASE_POOL_MAX,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 10_000,
}, { schema });

export const prisma = new PrismaClient({ adapter });
