# Fixes

## LP-101 — Wallets are NGN 18,450.00 higher than the ledger

### Symptom

The sum of wallet balances is NGN 18,450.00 higher than the sum of the ledger.

### Detection

```sql
SELECT
  w.id AS wallet_id,
  w.balance,
  ROUND(COALESCE(SUM(CASE WHEN le.direction = 'credit' THEN le.amount ELSE -le.amount END), 0), 2) AS ledger_sum,
  ROUND(w.balance - COALESCE(SUM(CASE WHEN le.direction = 'credit' THEN le.amount ELSE -le.amount END), 0), 2) AS amount_off
FROM wallets w
LEFT JOIN ledger_entries le ON le.wallet_id = w.id
GROUP BY w.id, w.balance
HAVING ABS(w.balance - COALESCE(SUM(CASE WHEN le.direction = 'credit' THEN le.amount ELSE -le.amount END), 0)) > 0.004
ORDER BY w.id;
```

Affected wallets:

| Wallet | Amount off |
| ---: | ---: |
| 1864 | +2,500.00 |
| 4569 | +3,000.00 |
| 7128 | +5,000.00 |
| 14144 | +1,500.00 |
| 18633 | +1,200.00 |
| 25506 | +1,500.00 |
| 33630 | +750.00 |
| 34002 | +2,000.00 |
| 37116 | +1,000.00 |

Total: **NGN 18,450.00**.

### Root cause

`createTransfer` credited the receiver through `creditWallet(receiver.id, input.amount)` without passing the transaction handle. That update used a separate pooled connection and auto-committed outside `db.transaction(...)`. When a later statement failed, the sender debit, ledger entries, and transfer row rolled back, but the receiver credit remained.

The reproducible trigger is a narration longer than 140 characters: validation accepts up to 200, while `ledger_entries.narration` and `transfers.narration` are `VARCHAR(140)`. The ledger insert fails after the receiver has been credited. The regression test uses a 200-character narration and proves the receiver balance stays unchanged after the failed transfer.

### Fix

Pass the existing transaction into the receiver credit:

```ts
await creditWallet(receiver.id, input.amount, trx);
```

The receiver credit now commits or rolls back with the rest of the transfer.

### Alternative considered

Compensating for the receiver credit in an error handler was rejected: a process crash between the credit and the compensation would still leave a drift. A reconciliation job alone was also rejected as the primary fix because it detects drift but does not stop it being created.

### Data repair

Each of the 9 wallets was reviewed against ledger, transfer, loan, repayment, and funding records. No funding source exists for the extra balance. Seven wallets had no ledger activity at all; wallet 14144 had one matching `transfer_in` and 1,500.00 unsupported; wallet 18633 had matching loan/repayment/funding entries and 1,200.00 unsupported.

Because the ledger is the source of truth, the repair sets each wallet balance to its ledger sum and records the before/after values in `wallet_reconciliation_repairs`. A credit entry was not added because the ledger has no adjustment category and no funding event exists for the money.

Repair path:

- Script: `api/src/db/repairs/lp-101.ts`
- Audit table migration: `api/src/db/migrations/20261216103000_create_wallet_reconciliation_repairs.ts`
- Command: `make repair-lp-101`

Result on the local `lendsqrpay` database: 9 wallets repaired, 18,450.00 removed, audit rows written. Re-running the detection query returned **0 drift wallets**.
