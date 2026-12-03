import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, types } from 'pg';
import { config } from '../config';
import * as schema from './schema';

// Return BIGINT (int8) as a JS number. row_version stays well below 2^53.
types.setTypeParser(20, (v) => Number(v));

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Anything that can run queries: the database or an open transaction. */
export type DbOrTx = Db | Tx;

export function createPool(url = config.databaseUrl) {
  return new Pool({ connectionString: url, max: config.dbPoolSize });
}

export function createDb(pool: Pool): Db {
  return drizzle(pool, { schema, casing: 'snake_case' });
}

@Injectable()
export class DbService implements OnModuleDestroy {
  readonly pool = createPool();
  readonly db: Db = createDb(this.pool);

  /** Runs fn in a transaction. Retries on serialization conflicts. */
  async tx<T>(fn: (tx: Tx) => Promise<T>, retries = 3): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction(fn);
      } catch (e: unknown) {
        const code = (e as { code?: string })?.code;
        if ((code === '40001' || code === '40P01') && attempt < retries) continue;
        throw e;
      }
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}

export { schema };
