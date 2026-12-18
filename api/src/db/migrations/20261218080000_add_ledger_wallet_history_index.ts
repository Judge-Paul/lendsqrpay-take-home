import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ledger_entries', (table) => {
    table.index(['wallet_id', 'created_at', 'id'], 'idx_ledger_wallet_created');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ledger_entries', (table) => {
    table.dropIndex(['wallet_id', 'created_at', 'id'], 'idx_ledger_wallet_created');
  });
}
