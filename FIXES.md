# Fixes

## LP-101 — Wallets are NGN 18,450.00 higher than the ledger

### Symptom

The sum of wallet balances is NGN 18,450.00 higher than the sum of the ledger.

### Detection SQL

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

Result: 9 wallets, total NGN 18,450.00: 1864 +2,500; 4569 +3,000; 7128 +5,000; 14144 +1,500; 18633 +1,200; 25506 +1,500; 33630 +750; 34002 +2,000; 37116 +1,000.

### Root cause

`createTransfer` credited the receiver through `creditWallet(receiver.id, input.amount)` without the transaction handle. The credit auto-committed on a separate connection, so a later ledger failure rolled back the sender, ledger, and transfer but not the receiver. The trigger was a 200-character narration accepted by validation but rejected by the `VARCHAR(140)` ledger and transfer columns.

### How I would fix

Pass the existing transaction into the receiver credit:

```ts
await creditWallet(receiver.id, input.amount, trx);
```

The repair script `api/src/db/repairs/lp-101.ts` sets each reviewed wallet to its ledger sum inside a transaction and writes before/after values to `wallet_reconciliation_repairs`; run it with `make repair-lp-101`. Applied locally: 9 wallets repaired, NGN 18,450.00 removed, 0 drift wallets.

### Alternative considered

Compensating for the receiver credit in an error handler leaves a crash window between the credit and compensation. A reconciliation job alone detects drift but does not prevent it being created.

### Data repair

Review found no funding source for any of the extra 18,450.00: seven wallets had no ledger activity; wallet 14144 had 1,500.00 unsupported; wallet 18633 had 1,200.00 unsupported. Because the ledger is the source of truth, balances were reduced rather than inventing ledger credits.

## LP-102 — Transfer debited twice on retry

### Symptom

Borrower: “I tapped transfer twice on bad network and was debited twice.”

### Root cause

The route checked the `Idempotency-Key`, ran the transfer, then stored the response as separate operations; `idempotency_keys` had no unique constraint. Overlapping same-key requests could all pass the check and debit twice. The sender wallet lock serialized them but did not deduplicate them. A crash between the transfer commit and response store caused the same result.

### How I would fix

Claim and complete the idempotency row inside the transfer transaction, backed by a unique `(user_id, idempotency_key)` index. Redis `SET NX` only provides the fast `409 IDEMPOTENCY_REQUEST_IN_PROGRESS`; business 4xx responses are stored through a savepoint, 5xx rolls back, and completed rows are recycled after 24 hours.

### Alternative considered

Rejected: disabling the submit button only (does not cover retries, remounts, other clients, or multiple API instances); a Redis-only lock (TTL expiry, eviction, or failover can lose it); a unique index alone (the second transfer can commit before its duplicate response insert fails with a 500).

### Data repair

Production extent is unknown and must be measured. The local seed has 12 duplicate transfer pairs: 1,125,000.00 duplicate amounts plus 1,200.00 fees = **1,126,200.00 duplicate debits**; all 12 local receivers currently cover the reversal.

Identify real pairs from duplicate `(user_id, idempotency_key)` rows plus matching transfer and ledger evidence. Repair each verified pair in its own transaction: lock sender and receiver wallets in ID order, reverse the duplicate transfer’s actual ledger entries, credit sender `amount + fee`, debit receiver `amount`, mark the duplicate transfer failed, archive the duplicate idempotency row, and write an audit record. Abort and escalate on ambiguity or if the receiver cannot cover the debit.
