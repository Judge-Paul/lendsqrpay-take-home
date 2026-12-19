# Part B - Late fees

## Context

A loan's repayment schedule is a JSON column on `loans`, and repayments rewrite it. The change request adds late fees: 0.5% of an instalment's unpaid principal per Africa/Lagos calendar day, capped at 20% of the instalment amount, rounded half up per day, starting the day after the due date. Repayments settle each instalment fees → interest → principal, oldest instalment first. Existing overdue loans are backfilled from their original due dates, `GET /loans/:id` exposes per-instalment fee and paid fields, outstanding includes unpaid fees, and the deploy must be zero-downtime while the shipped API keeps serving the migrated database.

## Options considered

1. **Fee state embedded in `loans.schedule`.** Smallest diff, but fee truth becomes a mutable JSON document rewritten by every settlement; exactly-once accrual would rely on application read-check-write rather than a database invariant, and finance audit would mean scanning documents.
2. **Full normalized fee domain.** Per-day accruals, per-fee allocation rows, a mutable policy table and a loan totals table, with JSON as a projection. Strong audit model, but it adds locks and moving parts to the settlement path, and runtime rate parameters are a change-control hazard.
3. **Chosen: one append-only accrual log as fee truth, summary columns as a cache, JSON untouched.** `loan_fee_accruals` records one row per loan, instalment, Lagos day and fee kind, with a snapshot of the rule and inputs. `loans.fee_accrued`, `loans.fee_paid` and `loans.fee_accrued_through` are the O(1) summary and cursor. `repayments.fee_amount` records the fee portion. `loans.schedule` remains the base principal/interest document that old and new API versions both understand.

## Why this one

The unique key `(loan_id, instalment_number, business_date, fee_kind)` makes "running accrual twice does not charge twice" a database theorem; `rule_version` is deliberately not in the key, so a policy deploy cannot re-charge a day. Each row stores `basis_amount`, `fee_accrued_before`, `fee_raw`, `cap_amount`, `fee_amount`, `policy_params` and an input hash, so a fee can be replayed years later. The rule is a pure, versioned module in code; no fee rate lives in mutable database state. Accrual takes only the loan row lock, so it cannot invert the established wallet → loan order.

## Deploy order (expand, migrate, contract)

1. **Expand:** add nullable/defaulted `loans` and `repayments` columns with `ALGORITHM=INSTANT`, and create `loan_fee_accruals`. The shipped API ignores all of it.
2. Deploy the new API and worker with `LATE_FEES_ENABLED=false`; the old API keeps serving and is drained.
3. **Migrate:** run `npm run job -- accrue-late-fees`. It backfills from each instalment's original due date using current unpaid principal, and is resumable and idempotent.
4. Enable accrual and fee-aware settlement; monitor the reconciliation `SUM(loan_fee_accruals.fee_amount) = loans.fee_accrued` and `SUM(repayments.fee_amount) = loans.fee_paid`.
5. **Contract** (`_contract_` migration, later pipeline step): add CHECK constraints after reconciliation.

## What was given up

Per-fee settlement evidence (a narrow `fee_settlements` table can be added later), runtime-configurable rates, a waiver/refund workflow, a separate fee ledger category (the mobile v3 transaction contract stays untouched), and historical fee-basis replay (the brief fixes the basis as current unpaid principal).

## How finance audits a fee

Every fee is one immutable `loan_fee_accruals` row: `business_date` is the Lagos day, `instalment_number` ties it to a schedule instalment and hence a due date, `fee_kind` and `rule_version` identify the rule, `policy_params` is the exact resolved policy, and `basis_amount`, `fee_accrued_before`, `loan_fee_accrued_before`, `fee_raw`, `cap_amount` and `fee_amount` are the full input/output tuple, with `input_hash` detecting any rewrite. Finance can select all rows for a loan reference, replay the pure rule from the stored snapshot to reproduce `fee_amount`, and join fee payments through `repayments.fee_amount` and its reference to the single wallet ledger debit; the daily control totals are the two reconciliation sums above.
