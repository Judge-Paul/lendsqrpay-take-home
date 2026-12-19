import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('auto_repay_settings', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('loan_id').unsigned().notNullable().references('id').inTable('loans');
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.boolean('enabled').notNullable().defaultTo(false);
    table.timestamp('enabled_at', { precision: 3 }).nullable();
    table.timestamp('disabled_at', { precision: 3 }).nullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table
      .timestamp('updated_at', { precision: 3 })
      .notNullable()
      .defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
    table.unique(['loan_id'], { indexName: 'ux_auto_repay_settings_loan' });
    table.index(['user_id'], 'idx_auto_repay_settings_user');
  });

  await knex.schema.createTable('auto_repay_attempts', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.string('reference', 50).notNullable().unique();
    table.bigInteger('loan_id').unsigned().notNullable().references('id').inTable('loans');
    table.bigInteger('wallet_id').unsigned().notNullable().references('id').inTable('wallets');
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.smallint('instalment_number').unsigned().notNullable();
    table.date('collection_day').notNullable();
    table.timestamp('scheduled_for', { precision: 3 }).notNullable();
    table.decimal('amount_attempted', 18, 2).notNullable().defaultTo(0);
    table.decimal('amount_collected', 18, 2).notNullable().defaultTo(0);
    table.decimal('fee_collected', 18, 2).notNullable().defaultTo(0);
    table.decimal('interest_collected', 18, 2).notNullable().defaultTo(0);
    table.decimal('principal_collected', 18, 2).notNullable().defaultTo(0);
    table.enum('result', ['collected', 'partial', 'nothing_collected', 'failed']).nullable();
    table.string('reason', 60).nullable();
    table.string('repayment_reference', 50).nullable().unique();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.timestamp('finished_at', { precision: 3 }).nullable();
    table.unique(['loan_id', 'instalment_number', 'scheduled_for'], {
      indexName: 'ux_auto_repay_attempt_slot',
    });
    table.index(['result', 'scheduled_for', 'id'], 'idx_auto_repay_attempt_pending');
    table.index(['loan_id', 'id'], 'idx_auto_repay_attempt_loan');
    table.index(['user_id', 'id'], 'idx_auto_repay_attempt_user');
  });

  await knex.schema.createTable('notifications', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.string('type', 50).notNullable();
    table.string('title', 120).notNullable();
    table.string('body', 255).notNullable();
    table.json('data').nullable();
    table.string('dedupe_key', 120).notNullable();
    table.timestamp('read_at', { precision: 3 }).nullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.unique(['user_id', 'dedupe_key'], { indexName: 'ux_notifications_user_dedupe' });
    table.index(['user_id', 'id'], 'idx_notifications_user_created');
  });

  await knex.schema.createTable('notification_outbox', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.string('event_key', 120).notNullable();
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.string('type', 50).notNullable();
    table.json('payload').notNullable();
    table.smallint('attempts').unsigned().notNullable().defaultTo(0);
    table.timestamp('available_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.timestamp('processed_at', { precision: 3 }).nullable();
    table.string('last_error', 255).nullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.unique(['event_key'], { indexName: 'ux_notification_outbox_event' });
    table.index(['processed_at', 'available_at', 'id'], 'idx_notification_outbox_pending');
  });

  await knex.schema.createTable('push_subscriptions', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('user_id').unsigned().notNullable().references('id').inTable('users');
    table.string('endpoint', 512).notNullable();
    table.string('endpoint_hash', 64).notNullable();
    table.string('p256dh', 255).notNullable();
    table.string('auth', 64).notNullable();
    table.string('user_agent', 255).nullable();
    table.timestamp('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.timestamp('last_seen_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
    table.timestamp('revoked_at', { precision: 3 }).nullable();
    table.unique(['endpoint_hash'], { indexName: 'ux_push_subscriptions_endpoint' });
    table.index(['user_id', 'revoked_at'], 'idx_push_subscriptions_user');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('push_subscriptions');
  await knex.schema.dropTable('notification_outbox');
  await knex.schema.dropTable('notifications');
  await knex.schema.dropTable('auto_repay_attempts');
  await knex.schema.dropTable('auto_repay_settings');
}
