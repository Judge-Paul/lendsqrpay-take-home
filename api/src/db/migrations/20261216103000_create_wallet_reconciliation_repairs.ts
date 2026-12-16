import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('wallet_reconciliation_repairs', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('wallet_id').unsigned().notNullable().references('id').inTable('wallets');
    table.decimal('balance_before', 18, 2).notNullable();
    table.decimal('ledger_sum', 18, 2).notNullable();
    table.decimal('amount_off', 18, 2).notNullable();
    table.decimal('balance_after', 18, 2).notNullable();
    table.string('ticket', 32).notNullable();
    table.string('reason', 255).notNullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.index(['wallet_id']);
    table.index(['ticket']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('wallet_reconciliation_repairs');
}
