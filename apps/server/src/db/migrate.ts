/** Applies database migrations. Run with: pnpm db:migrate */
import * as path from 'path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { config } from '../config';
import { createDb, createPool } from './client';

export async function runMigrations(url = config.databaseUrl) {
  const pool = createPool(url);
  try {
    await migrate(createDb(pool), { migrationsFolder: path.resolve(__dirname, '../../drizzle') });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log('Migrations applied');
      process.exit(0);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
