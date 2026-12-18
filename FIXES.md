# Fixes

## LP-101 — Wallets are NGN 18,450.00 higher than the ledger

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

### Why this fix and not the obvious alternative

Passing `trx` into the receiver credit keeps it inside the same transaction, so it commits or rolls back with the transfer. Compensating in an error handler leaves a crash window between the credit and compensation; a reconciliation job alone detects drift but does not prevent it.

### Data corrupted by this

Known local fixture: 9 wallets are NGN 18,450.00 above their ledger sums. Seven had no ledger activity; wallet 14144 had 1,500.00 unsupported; wallet 18633 had 1,200.00 unsupported. Production extent and historical cause are unknown; the seed injects this drift directly, so it is not proof of production causation.

### How I would fix affected data

Review each wallet first; no funding source existed for the extra balance. Because the ledger is the source of truth, reduce each balance to its ledger sum rather than inventing ledger credits. `api/src/db/repairs/lp-101.ts` does this transactionally and writes before/after values to `wallet_reconciliation_repairs`; run it with `make repair-lp-101`. Applied locally: 9 wallets repaired, NGN 18,450.00 removed, 0 drift wallets. For production: back up, re-run detection, review, then run the same script.

## LP-102 — Transfer debited twice on retry

### Root cause

The route checked the `Idempotency-Key`, ran the transfer, then stored the response as separate operations; `idempotency_keys` had no unique constraint. Overlapping same-key requests could all pass the check and debit twice. The sender wallet lock serialized them but did not deduplicate them. A crash between the transfer commit and response store caused the same result.

### Why this fix and not the obvious alternative

Claim and complete the idempotency row inside the transfer transaction, backed by a unique `(user_id, idempotency_key)` index. Redis `SET NX` only provides the fast `409 IDEMPOTENCY_REQUEST_IN_PROGRESS`; business 4xx responses are stored through a savepoint, 5xx rolls back, and completed rows are recycled after 24 hours.

Rejected: disabling the submit button only (does not cover retries, remounts, other clients, or multiple API instances); a Redis-only lock (TTL expiry, eviction, or failover can lose it); a unique index alone (the second transfer can commit before its duplicate response insert fails with a 500).

### Data corrupted by this

The local seed has 12 duplicate transfer pairs: 1,125,000.00 duplicate amounts plus 1,200.00 fees = **1,126,200.00 duplicate debits**; all 12 local receivers currently cover the reversal.

### How I would fix affected data

Identify real pairs from duplicate `(user_id, idempotency_key)` rows plus matching transfer and ledger evidence. Repair each verified pair in its own transaction: lock sender and receiver wallets in ID order, reverse the duplicate transfer’s actual ledger entries, credit sender `amount + fee`, debit receiver `amount`, mark the duplicate transfer failed, archive the duplicate idempotency row, and write an audit record. Abort and escalate on ambiguity or if the receiver cannot cover the debit. Then add the unique index and update the seed.

## LP-106 — Transaction history accessible across accounts

### Root cause

`GET /wallet/transactions` accepted an optional `walletId` and used it directly (`query.walletId ?? user.walletId`) without checking ownership. Any signed-in user could read another wallet’s ledger, including counterparty names and account numbers. The same endpoint also interpolated `sort` into `ORDER BY`, allowing SQL injection.

### Why this fix and not the obvious alternative

Reject a `walletId` that differs from the token’s wallet with `404 Wallet not found`, then always read `user.walletId`. Ignoring `walletId` is safe but hides misuse; `403` is explicit but confirms the wallet exists; `404` matches the existing loan/repayment ownership pattern and avoids an existence oracle. For `sort`, escaping was rejected in favour of whitelisting `asc`/`desc` and using Knex `orderBy`.

### Data corrupted by this

None: the endpoint is read-only. The real risk is disclosure of another user’s transaction history and counterparty PII. Production exposure extent is unknown.

### How I would fix affected data

There is no database corruption to repair. Review access logs for requests where `walletId` differed from the caller’s wallet, and follow the disclosure/notification policy if any are found. Check slow-query logs for `sort` abuse; that injection can cause delay or denial of service but cannot write business-table data through this endpoint.

## LP-110 — Morning repayments fail with 500

### Root cause

Lock-order inversion. Manual repayment locked the loan first, then the wallet; salary funding locked the wallet first, then the overdue loan for auto-collection. During the 08:00 funding burst, the two transactions could deadlock. InnoDB rolled one back, the API returned a generic 500, and a retry succeeded once the contention cleared.

### Why this fix and not the obvious alternative

Make lock order consistent: lock the borrower’s wallet first, then the loan, and verify `loan.wallet_id === wallet.id`. Adding only retries would hide the inversion; moving auto-collect out of the webhook would shorten the transaction but leave the wallet→loan path in place; mapping the error to 409/503 would improve the response without removing the deadlock.

### Data corrupted by this

No corruption in the reproduced deadlock: InnoDB rolled back the victim transaction completely. A 500 after a successful commit could let a retry repay twice, but that is a separate idempotency risk and was not observed here. Production extent is unknown.

### How I would fix affected data

No repair is needed for rolled-back victims. If production logs show a 500 after commit, reconcile `repayments` against ledger entries and wallet balances by reference, then reverse any duplicate repayment with compensating ledger entries and an audit record. Confirm the 08:00 logs show `1213`/`1205` before attributing the ticket to this cause.

## LP-108 — Borrower has two active loans

### Root cause

`applyForLoan` checked for an open loan before locking the user’s wallet, and did not recheck after the lock. Two overlapping applications both saw no open loan; the wallet lock only made the inserts take turns. There is no database rule enforcing “one open loan per user,” and the loan endpoint has no idempotency key. The web form also leaves submit enabled while pending.

### Why this fix and not the obvious alternative

Keep the pre-check for the normal 409 response, then lock the wallet and re-check with a `FOR UPDATE` current read inside a `READ COMMITTED` transaction. The current read defeats the old `REPEATABLE READ` snapshot; `READ COMMITTED` avoids gap-lock deadlocks from the re-check. Disabling the button alone does not fix retries, multiple tabs, or multiple API instances. A generated-column unique index is stronger but was deferred because existing duplicate loans need a finance repair policy first.

### Data corrupted by this

Local seed: four users have two open loans each — 4127 and 9154 (active), 16630 and 29871 (overdue). Each duplicate loan also disbursed principal into the wallet and added a disbursement ledger row, so the wallet may be over-credited and the borrower may owe interest twice. Production extent is unknown.

### How I would fix affected data

**Not repaired.** Software engineering can detect the duplicates and build an audited repair tool, but it cannot decide whether to take money from a borrower, leave an extra loan in place, or write off interest. That needs Finance/Risk/Collections (and Compliance if a customer is contacted or a debt is adjusted).

Detection:

```sql
SELECT user_id, COUNT(*) AS open_loans
FROM loans
WHERE status IN ('active','overdue')
GROUP BY user_id
HAVING COUNT(*) > 1;
```

The decision options are:

- **Reverse/debit:** recover the duplicate disbursement, reverse its ledger entries, close the extra loan, and recalculate interest/repayments. Risk: the borrower may have spent the money.
- **Leave:** keep the funds and extra loan, but the policy violation and possible double interest remain.
- **Escalate:** have the responsible finance/risk authority decide per borrower, with an audit record.

I would provide per-user evidence (loan references, disbursement ledger rows, wallet balance, repayments) and only run a repair after that authority approves the treatment. No seeded or production loan rows were changed.

## LP-103 — Instalments do not add up to the total repayable

**Status:** the rounding defect is confirmed in the schedule data, but I cannot confirm it is the borrower’s specific report without their loan reference or screenshot.

### Root cause

The schedule rounded one instalment figure and repeated it for every month. Principal was rounded separately. When the total did not divide evenly by the tenure, the rounded parts lost or gained kobo, so the instalments did not sum to `total_repayable`.

The database confirms the shape: across 6,906 loans, every schedule has identical per-row amount, principal, and interest. Of those, 1,488 differ from `total_repayable` by ±0.01 or ±0.02. That is rounding by construction, not arbitrary corruption.

### Why this fix and not the obvious alternative

Allocate principal and interest in whole kobo: give each instalment the base share, then distribute the remainder kobo across the earliest instalments. This keeps every sum exact. Changing `total_repayable` to match the rounded instalments was rejected because it changes the loan contract; adjusting only the last instalment was rejected because it creates an arbitrary balloon or shortfall.

Convention note: interest and `total_repayable` are still rounded half-up to kobo at loan creation. The schedule split is exact integer-kobo apportionment, not independent half-up rounding per row, because independent rounding is what loses kobo. If the convention requires literal per-row half-up, one row must absorb the difference and that exception must be documented.

### Data corrupted by this

Existing loan schedules can be off by kobo. In the local seed, 1,488 loans have a schedule sum different from `total_repayable`, and 327 closed loans have `amount_paid` inconsistent with the schedule’s paid sum. The visible symptom matches the ticket: the instalments do not add up to the total shown. Production extent is unknown, and repayment allocation may leave a residual kobo on otherwise repaid loans.

### How I would fix affected data

**Not repaired.** Rebuilding historical schedules needs a policy decision because paid/partially paid instalments must be preserved. The safe approach is to detect every loan whose schedule sum differs from `total_repayable`, recompute the correct schedule, reconcile already paid amounts, and adjust only unpaid instalments with an audit record. Fully paid loans need a separate check against `amount_paid`/`total_repayable`. Escalate if the paid amounts cannot be reconciled. No loan or schedule rows were changed.

## LP-107 — Dashboard shows old loan data after repayment

### Root cause

`useLoan` cached every loan under the same query key, `['loan']`, without the loan ID. Navigating between loans could reuse the previous loan’s detail. `useRepayLoan` also had no success handler, so a repayment did not refresh the loan, wallet, loan list, or transaction queries. `staleTime: 0` schedules a refetch, but the stale cached object can render first.

### Why this fix and not the obvious alternative

Key the loan query by ID (`['loan', loanId]`) so different loans cannot share a cache entry. After a repayment, write the returned loan into the cache and invalidate the loan, loan list, wallet, and transaction queries. Relying on a hard refresh or only lowering `staleTime` was rejected because it leaves the wrong cached data visible.

### Data corrupted by this

No persisted data is corrupted. The client cache can briefly show another loan’s details or an old balance after a repayment. This is a display/cache defect, not a database repair.

### How I would fix affected data

No database repair. Client caches are ephemeral: keying by loan ID and invalidating after mutations makes the next render/fetch use fresh data. Users may need to reload once to clear caches created by the old code.

Adjacent cache risks not fixed here: `['wallet']`, `['loans']`, and `['transactions', page, limit]` do not include the user/wallet ID, and sign-in does not clear old query data. Sign-out does clear the cache. These are separate cross-account cache concerns.

## LP-104 — Lagos borrowers marked overdue on their due date

### Root cause

A due date is a deadline for the whole day. A loan due on June 10 should stay current through June 10 and become overdue on June 11. The old logic treated June 10 as already finished when the day began, so borrowers were marked overdue on their due date. The day boundary is the Lagos business day.

### Why this fix and not the obvious alternative

Use one full-day rule everywhere: the overdue job, the overdue badge, auto-collection, and repayment status. The overdue job now uses the application clock instead of the database clock, so staging time controls and boundary tests work. I did not change the stored due dates or the global date-generation helpers.

### Data corrupted by this

No money or ledger corruption. Some loans can be marked `overdue` up to a day early, which may trigger collections or notifications, and repayment status can flip at the wrong moment. Production extent is unknown.

### How I would fix affected data

**Not repaired.** Recomputing status is a collections decision: a report can list overdue loans whose due date has not passed, but automatically flipping them back to `active` could interfere with collection work or hide a real delinquency. Ops/Collections should review the report; any reversal should be audited. No loan rows were changed.

## LP-109 — Signup hangs when Karma is slow

### Root cause

The Karma client had no timeout and no cancellation. Signup waited for both the email and phone checks, so a hanging Karma service kept the request and its upstream sockets in memory indefinitely. The in-memory Karma cache also had no expiry or size limit, and it cached “not blacklisted” forever, which can allow an identity that is blacklisted later. The reported 30 seconds is likely a caller/proxy timeout; the API itself had no deadline.

### Why this fix and not the obvious alternative

Add a configured Karma timeout, abort the request on timeout or on a sibling failure, fail closed with `503 KARMA_UNAVAILABLE`, and use a bounded one-hour cache. A timeout alone would leave the stale-allow cache; a cache alone would leave the hang; skipping Karma during an outage would violate the blacklist rule. A Redis lock does not cancel an upstream HTTP request.

### Data corrupted by this

No persisted data corruption. A stale cached allow could cause a wrong lending/onboarding decision, and hung requests consume process memory until they end. The cache is in-memory, so a restart clears it. Production extent is unknown.

### How I would fix affected data

No database repair. Restart or recycle API instances to clear the stale in-memory cache. If logs show an identity was allowed from a cached result older than one hour, review the affected signup/lending decisions with Compliance; do not silently rewrite user records. The bounded TTL cache prevents recurrence.

## LP-105 — Transaction history is slow for older accounts

**Status:** I believe the composite index could speed this endpoint up, but I do not know whether it explains the reported 4–9 seconds. I do not have enough production-scale data or query plans to test it properly.

### Root cause

`ledger_entries` had no index beginning with `wallet_id`. Listing one wallet’s history filtered by wallet, sorted by date, and paginated without an index; the count query also scanned the whole table. Cost therefore grew with the whole table, and deep pages paid a large offset. Each returned row also triggered a separate counterparty lookup.

### Why this fix and not the obvious alternative

Add `(wallet_id, created_at, id)`: the wallet filter, the sort order, and the count’s wallet prefix all use it. Caching responses was rejected because it hides the scan and introduces stale data; batching counterparties alone would not remove the scan or sort; keyset pagination would help deep pages but the public contract is page/limit.

### Data corrupted by this

None. No rows are wrong; the endpoint is just too slow. The N+1 counterparty lookups remain a smaller secondary cost.

### How I would fix affected data

No data repair. Apply the index migration and verify the query plan. On a large production table, confirm online DDL (`LOCK=NONE`) or use an online schema-change tool. Batching the counterparty lookups can be a follow-up.
