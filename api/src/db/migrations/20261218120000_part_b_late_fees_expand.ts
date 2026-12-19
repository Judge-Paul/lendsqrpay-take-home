import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE loans
      ADD COLUMN fee_accrued DECIMAL(18,2) NOT NULL DEFAULT 0,
      ADD COLUMN fee_paid DECIMAL(18,2) NOT NULL DEFAULT 0,
      ADD COLUMN fee_accrued_through DATE NULL,
      ALGORITHM=INSTANT
  `);

  await knex.raw(`
    ALTER TABLE repayments
      ADD COLUMN fee_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
      ALGORITHM=INSTANT
  `);

  await knex.schema.createTable('loan_fee_accruals', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('loan_id').unsigned().notNullable().references('id').inTable('loans');
    table.smallint('instalment_number').unsigned().notNullable();
    table.date('business_date').notNullable();
    table.enum('fee_kind', ['late_fee']).notNullable();
    table.smallint('rule_version').unsigned().notNullable();
    table.integer('days_overdue').unsigned().notNullable();
    table.decimal('basis_amount', 18, 2).notNullable();
    table.decimal('fee_accrued_before', 18, 2).notNullable();
    table.decimal('loan_fee_accrued_before', 18, 2).notNullable();
    table.decimal('fee_raw', 18, 2).notNullable();
    table.decimal('fee_amount', 18, 2).notNullable();
    table.decimal('cap_amount', 18, 2).nullable();
    table.json('policy_params').notNullable();
    table.string('input_hash', 64).notNullable();
    table.enum('origin', ['job', 'settlement']).notNullable().defaultTo('job');
    table.string('reference', 50).notNullable().unique();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));

    table.unique(['loan_id', 'instalment_number', 'business_date', 'fee_kind'], {
      indexName: 'ux_fee_accrual_day',
    });
    table.index(['business_date'], 'idx_fee_accrual_date');
    table.index(['loan_id', 'business_date'], 'idx_fee_accrual_loan_date');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('loan_fee_accruals');
  await knex.raw('ALTER TABLE repayments DROP COLUMN fee_amount');
  await knex.raw(`
    ALTER TABLE loans
      DROP COLUMN fee_accrued_through,
      DROP COLUMN fee_paid,
      DROP COLUMN fee_accrued
  `);
}
