import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('idempotency_keys', (table) => {
    table.unique(['user_id', 'idempotency_key'], { indexName: 'ux_idempotency_user_key' });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('idempotency_keys', (table) => {
    table.dropUnique(['user_id', 'idempotency_key'], 'ux_idempotency_user_key');
  });
}
