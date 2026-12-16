import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('idempotency_keys', (table) => {
    table.timestamp('completed_at', { precision: 3 }).nullable();
  });

  await knex.raw('UPDATE idempotency_keys SET completed_at = created_at WHERE completed_at IS NULL');

  await knex.schema.createTable('idempotency_key_duplicates', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('original_id').unsigned().notNullable();
    table.bigInteger('user_id').unsigned().notNullable();
    table.string('idempotency_key', 100).notNullable();
    table.string('request_hash', 64).notNullable();
    table.smallint('response_status').unsigned().notNullable();
    table.json('response_body').notNullable();
    table.timestamp('created_at', { precision: 3 }).notNullable();
    table.timestamp('completed_at', { precision: 3 }).nullable();
    table.timestamp('archived_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.string('reason', 255).notNullable();
    table.index(['user_id', 'idempotency_key'], 'idx_idempotency_duplicates_user_key');
  });

  await knex.raw(`
    INSERT INTO idempotency_key_duplicates
      (original_id, user_id, idempotency_key, request_hash, response_status, response_body, created_at, completed_at, reason)
    SELECT
      ik.id,
      ik.user_id,
      ik.idempotency_key,
      ik.request_hash,
      ik.response_status,
      ik.response_body,
      ik.created_at,
      ik.completed_at,
      'Duplicate idempotency key archived before unique constraint'
    FROM idempotency_keys ik
    JOIN (
      SELECT user_id, idempotency_key, MIN(id) AS keep_id
      FROM idempotency_keys
      GROUP BY user_id, idempotency_key
      HAVING COUNT(*) > 1
    ) duplicates
      ON duplicates.user_id = ik.user_id
     AND duplicates.idempotency_key = ik.idempotency_key
    WHERE ik.id > duplicates.keep_id
  `);

  await knex.raw(`
    DELETE ik
    FROM idempotency_keys ik
    JOIN (
      SELECT user_id, idempotency_key, MIN(id) AS keep_id
      FROM idempotency_keys
      GROUP BY user_id, idempotency_key
      HAVING COUNT(*) > 1
    ) duplicates
      ON duplicates.user_id = ik.user_id
     AND duplicates.idempotency_key = ik.idempotency_key
    WHERE ik.id > duplicates.keep_id
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    INSERT IGNORE INTO idempotency_keys
      (id, user_id, idempotency_key, request_hash, response_status, response_body, created_at, completed_at)
    SELECT
      original_id, user_id, idempotency_key, request_hash, response_status, response_body, created_at, completed_at
    FROM idempotency_key_duplicates
  `);
  await knex.schema.dropTableIfExists('idempotency_key_duplicates');
  await knex.schema.alterTable('idempotency_keys', (table) => {
    table.dropColumn('completed_at');
  });
}
