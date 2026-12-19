import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE auto_repay_attempts
      ADD CONSTRAINT chk_auto_repay_amounts
      CHECK (
        amount_attempted >= 0
        AND amount_collected >= 0
        AND amount_collected <= amount_attempted
        AND fee_collected >= 0
        AND interest_collected >= 0
        AND principal_collected >= 0
      ),
      ADD CONSTRAINT chk_auto_repay_settled
      CHECK (
        result IS NULL
        OR (result IN ('collected', 'partial') AND repayment_reference IS NOT NULL)
        OR (result IN ('nothing_collected', 'failed') AND amount_collected = 0)
      )
  `);

  await knex.schema.alterTable('auto_repay_settings', (table) => {
    table.index(['enabled', 'loan_id'], 'idx_auto_repay_settings_enabled');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('auto_repay_settings', (table) => {
    table.dropIndex(['enabled', 'loan_id'], 'idx_auto_repay_settings_enabled');
  });
  await knex.raw('ALTER TABLE auto_repay_attempts DROP CHECK chk_auto_repay_settled');
  await knex.raw('ALTER TABLE auto_repay_attempts DROP CHECK chk_auto_repay_amounts');
}
