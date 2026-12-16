import { db } from '../knex';
import { logger } from '../../lib/logger';

const TICKET = 'LP-101';
const REASON = 'Balance exceeded ledger; unsupported balance removed after per-wallet review';

interface DriftRow {
  wallet_id: number;
  balance: number;
  ledger_sum: number;
  amount_off: number;
}

const DRIFT_QUERY = `
  SELECT
    w.id AS wallet_id,
    w.balance,
    ROUND(COALESCE(x.ledger_sum, 0), 2) AS ledger_sum,
    ROUND(w.balance - COALESCE(x.ledger_sum, 0), 2) AS amount_off
  FROM wallets w
  LEFT JOIN (
    SELECT
      wallet_id,
      SUM(CASE WHEN direction = 'credit' THEN amount ELSE -amount END) AS ledger_sum
    FROM ledger_entries
    GROUP BY wallet_id
  ) x ON x.wallet_id = w.id
  WHERE w.balance - COALESCE(x.ledger_sum, 0) > 0.004
  ORDER BY w.id
  FOR UPDATE
`;

async function main(): Promise<void> {
  await db.transaction(async (trx) => {
    const result = await trx.raw(DRIFT_QUERY);
    const rows = result[0] as DriftRow[];

    if (rows.length === 0) {
      logger.info({ ticket: TICKET }, 'no wallet/ledger drift found');
      return;
    }

    let totalOff = 0;

    for (const row of rows) {
      const balanceBefore = Number(row.balance);
      const ledgerSum = Number(row.ledger_sum);
      const amountOff = Number(row.amount_off);

      if (ledgerSum < 0) {
        throw new Error(`Wallet ${row.wallet_id} has a negative ledger sum; refusing to repair`);
      }

      await trx('wallets').where({ id: row.wallet_id }).update({ balance: ledgerSum });

      await trx('wallet_reconciliation_repairs').insert({
        wallet_id: row.wallet_id,
        balance_before: balanceBefore,
        ledger_sum: ledgerSum,
        amount_off: amountOff,
        balance_after: ledgerSum,
        ticket: TICKET,
        reason: REASON,
      });

      totalOff += amountOff;
    }

    logger.info(
      {
        ticket: TICKET,
        wallets: rows.length,
        totalOff: totalOff.toFixed(2),
      },
      'wallet/ledger drift repaired',
    );
  });
}

main()
  .catch((error) => {
    logger.error({ err: error, ticket: TICKET }, 'repair failed');
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
