import knex, { Knex } from 'knex';
import { config } from '../config';

function sslConfig(): { ca?: string; rejectUnauthorized: boolean } | undefined {
  if (config.db.sslCa) {
    return { ca: config.db.sslCa, rejectUnauthorized: true };
  }
  if (config.db.ssl) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

export function createKnexConfig(overrides: Partial<Knex.MySql2ConnectionConfig> = {}): Knex.Config {
  const ssl = sslConfig();
  return {
    client: 'mysql2',
    connection: {
      host: config.db.host,
      port: config.db.port,
      user: config.db.user,
      password: config.db.password,
      database: config.db.database,
      timezone: 'Z',
      decimalNumbers: true,
      supportBigNumbers: true,
      charset: 'utf8mb4',
      allowPublicKeyRetrieval: !config.isProduction,
      ...(ssl ? { ssl } : {}),
      ...overrides,
    } as Knex.MySql2ConnectionConfig,
    pool: config.db.pool,
    acquireConnectionTimeout: 10000,
  };
}

export const db = knex(createKnexConfig());

export type Executor = Knex | Knex.Transaction;
