import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma CLI configuration (Prisma 7). The app itself connects through src/lib/prisma.ts.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? '',
  },
});
