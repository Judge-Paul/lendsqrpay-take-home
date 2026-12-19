import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE loans
      ADD CONSTRAINT chk_loans_fee_amounts
      CHECK (fee_accrued >= 0 AND fee_paid >= 0 AND fee_paid <= fee_accrued)
  `);

  await knex.raw(`
    ALTER TABLE loan_fee_accruals
      ADD CONSTRAINT chk_fee_accrual_amounts
      CHECK (basis_amount >= 0 AND fee_raw >= 0 AND fee_amount >= 0)
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE loan_fee_accruals DROP CHECK chk_fee_accrual_amounts');
  await knex.raw('ALTER TABLE loans DROP CHECK chk_loans_fee_amounts');
}
