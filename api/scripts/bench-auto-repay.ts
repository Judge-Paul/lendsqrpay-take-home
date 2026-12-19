import { performance } from 'node:perf_hooks';
import { db } from '../src/db/knex';
import { clock } from '../src/lib/clock';
import { addCalendarDays, toBusinessDateString } from '../src/lib/dates';
import { runAutoRepay } from '../src/modules/auto-repay/auto-repay.service';

const INSTALMENTS = Number(process.env.BENCH_INSTALMENTS ?? 20_000);
const WORKERS = Number(process.env.BENCH_WORKERS ?? 2);
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY ?? 8);
const WALLET_BALANCE = 50_000;
const INSTALMENT_AMOUNT = 11_500;
const BATCH = 1_000;

interface BenchRange {
  min: number;
  max: number;
}

const ranges: { users?: BenchRange; wallets?: BenchRange; loans?: BenchRange } = {};

function track(target: BenchRange | undefined, firstId: number, count: number): BenchRange {
  return { min: target?.min ?? firstId, max: firstId + count - 1 };
}

function scheduleFor(benchDate: string) {
  return [0, 1, 2].map((index) => ({
    number: index + 1,
    dueDate: addCalendarDays(benchDate, index * 30),
    principal: 10_000,
    interest: 1_500,
    amount: INSTALMENT_AMOUNT,
    amountPaid: 0,
    status: 'pending' as const,
    paidAt: null,
  }));
}

async function seed(benchDate: string): Promise<void> {
  const now = new Date();
  for (let start = 0; start < INSTALMENTS; start += BATCH) {
    const count = Math.min(BATCH, INSTALMENTS - start);
    const indexes = Array.from({ length: count }, (_, offset) => start + offset);

    const [userId] = await db('users').insert(
      indexes.map((index) => ({
        first_name: 'Bench',
        last_name: `User${index}`,
        email: `bench.auto-repay.${index}@example.ng`,
        phone: `08${String(index).padStart(8, '0')}`,
        password_hash: 'not-used',
        created_at: now,
      })),
    );
    ranges.users = track(ranges.users, Number(userId), count);

    const [walletId] = await db('wallets').insert(
      indexes.map((index) => ({
        user_id: ranges.users!.min + index,
        account_number: `77${String(index).padStart(8, '0')}`,
        balance: WALLET_BALANCE,
        created_at: now,
      })),
    );
    ranges.wallets = track(ranges.wallets, Number(walletId), count);

    const [loanId] = await db('loans').insert(
      indexes.map((index) => ({
        reference: `LN-BENCH-${String(index).padStart(6, '0')}`,
        user_id: ranges.users!.min + index,
        wallet_id: ranges.wallets!.min + index,
        principal: 30_000,
        interest_rate: 0.05,
        interest: 4_500,
        total_repayable: 34_500,
        amount_paid: 0,
        tenure_months: 3,
        status: 'overdue',
        schedule: JSON.stringify(scheduleFor(benchDate)),
        next_due_date: benchDate,
        fee_accrued: 0,
        fee_paid: 0,
        fee_accrued_through: benchDate,
        disbursed_at: now,
        closed_at: null,
        created_at: now,
      })),
    );
    ranges.loans = track(ranges.loans, Number(loanId), count);

    await db('auto_repay_settings').insert(
      indexes.map((index) => ({
        loan_id: ranges.loans!.min + index,
        user_id: ranges.users!.min + index,
        enabled: true,
        enabled_at: now,
      })),
    );
  }
}

async function cleanup(): Promise<void> {
  const { users, wallets, loans } = ranges;
  if (!users && !wallets && !loans) {
    return;
  }

  await db.transaction(async (trx) => {
    await trx.raw('SET FOREIGN_KEY_CHECKS = 0');
    try {
      if (users) {
        await trx('notifications').whereBetween('user_id', [users.min, users.max]).delete();
        await trx('notification_outbox').whereBetween('user_id', [users.min, users.max]).delete();
        await trx('push_subscriptions').whereBetween('user_id', [users.min, users.max]).delete();
        await trx('auto_repay_attempts').whereBetween('user_id', [users.min, users.max]).delete();
      }
      if (loans) {
        await trx('auto_repay_settings').whereBetween('loan_id', [loans.min, loans.max]).delete();
        await trx('repayments').whereBetween('loan_id', [loans.min, loans.max]).delete();
        await trx('loan_fee_accruals').whereBetween('loan_id', [loans.min, loans.max]).delete();
        await trx('loans').whereBetween('id', [loans.min, loans.max]).delete();
      }
      if (wallets) {
        await trx('ledger_entries').whereBetween('wallet_id', [wallets.min, wallets.max]).delete();
        await trx('wallets').whereBetween('id', [wallets.min, wallets.max]).delete();
      }
      if (users) {
        await trx('users').whereBetween('id', [users.min, users.max]).delete();
      }
    } finally {
      await trx.raw('SET FOREIGN_KEY_CHECKS = 1');
    }
  });
}

async function main(): Promise<void> {
  const benchNow = new Date();
  const benchDate = toBusinessDateString(benchNow);
  clock.freeze(benchNow);

  await seed(benchDate);

  const started = performance.now();
  const runs = await Promise.all(
    Array.from({ length: WORKERS }, () => runAutoRepay({ now: benchNow, concurrency: CONCURRENCY })),
  );
  const elapsedMs = performance.now() - started;

  const attempts = await db('auto_repay_attempts')
    .whereBetween('loan_id', [ranges.loans!.min, ranges.loans!.max])
    .select('result', 'amount_attempted', 'amount_collected');
  const collected = attempts.reduce((total, attempt) => total + Number(attempt.amount_collected), 0);
  const attempted = attempts.reduce((total, attempt) => total + Number(attempt.amount_attempted), 0);
  const byResult = attempts.reduce<Record<string, number>>((counts, attempt) => {
    const key = String(attempt.result);
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});

  const repaymentTotals = await db('repayments')
    .whereBetween('loan_id', [ranges.loans!.min, ranges.loans!.max])
    .sum({ total: 'amount' })
    .first();
  const ledgerTotals = await db('ledger_entries')
    .whereBetween('wallet_id', [ranges.wallets!.min, ranges.wallets!.max])
    .where('direction', 'debit')
    .sum({ total: 'amount' })
    .first();
  const walletTotals = await db('wallets')
    .whereBetween('id', [ranges.wallets!.min, ranges.wallets!.max])
    .sum({ total: 'balance' })
    .first();
  const duplicates = await db('auto_repay_attempts')
    .whereBetween('loan_id', [ranges.loans!.min, ranges.loans!.max])
    .groupBy('loan_id', 'instalment_number', 'scheduled_for')
    .havingRaw('COUNT(*) > 1')
    .count({ count: '*' });

  const checks = {
    attempts: attempts.length,
    expectedAttempts: INSTALMENTS,
    collected,
    attempted,
    byResult,
    repayments: Number(repaymentTotals?.total ?? 0),
    ledgerDebits: Number(ledgerTotals?.total ?? 0),
    walletTotal: Number(walletTotals?.total ?? 0),
    expectedWalletTotal: INSTALMENTS * WALLET_BALANCE - collected,
    duplicateKeys: duplicates.length,
  };

  console.log(
    JSON.stringify(
      {
        instalments: INSTALMENTS,
        workers: WORKERS,
        concurrencyPerWorker: CONCURRENCY,
        elapsedMs: Math.round(elapsedMs),
        attemptsPerSecond: Math.round((INSTALMENTS / elapsedMs) * 1000),
        within15Minutes: elapsedMs < 15 * 60 * 1000,
        runs,
        checks,
      },
      null,
      2,
    ),
  );

  const reconciled =
    checks.attempts === INSTALMENTS &&
    checks.collected === checks.repayments &&
    checks.collected === checks.ledgerDebits &&
    checks.walletTotal === checks.expectedWalletTotal &&
    checks.duplicateKeys === 0;
  if (!reconciled) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    clock.unfreeze();
    await db.destroy();
  });
