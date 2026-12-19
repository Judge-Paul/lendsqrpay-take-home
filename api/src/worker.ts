import { config } from './config';
import { db } from './db/knex';
import { logger } from './lib/logger';
import { runAutoRepay } from './modules/auto-repay/auto-repay.service';
import { dispatchNotificationOutbox } from './modules/notifications/notification.dispatcher';
import { accrueLateFees } from './jobs/accrue-late-fees';
import { markOverdueLoans } from './jobs/mark-overdue-loans';

async function sweep(): Promise<void> {
  try {
    await markOverdueLoans();
  } catch (error) {
    logger.error({ err: error }, 'overdue sweep failed');
  }
}

async function accrue(): Promise<void> {
  try {
    await accrueLateFees();
  } catch (error) {
    logger.error({ err: error }, 'late fee accrual failed');
  }
}

let autoRepayRunning = false;

async function autoRepay(): Promise<void> {
  if (autoRepayRunning) {
    return;
  }
  autoRepayRunning = true;
  try {
    await runAutoRepay();
  } catch (error) {
    logger.error({ err: error }, 'auto-repay run failed');
  } finally {
    autoRepayRunning = false;
  }
}

let dispatchRunning = false;

async function dispatchNotifications(): Promise<void> {
  if (dispatchRunning) {
    return;
  }
  dispatchRunning = true;
  try {
    await dispatchNotificationOutbox();
  } catch (error) {
    logger.error({ err: error }, 'notification dispatch failed');
  } finally {
    dispatchRunning = false;
  }
}

async function main(): Promise<void> {
  await db.raw('SELECT 1');
  logger.info(
    { intervalMs: config.jobs.overdueSweepIntervalMs, feeIntervalMs: config.fees.accrualIntervalMs },
    'worker started',
  );

  await sweep();
  await accrue();
  await autoRepay();
  const timer = setInterval(sweep, config.jobs.overdueSweepIntervalMs);
  const feeTimer = setInterval(accrue, config.fees.accrualIntervalMs);
  const autoRepayTimer = setInterval(() => void autoRepay(), config.autoRepay.tickIntervalMs);
  const dispatchTimer = setInterval(() => void dispatchNotifications(), config.webPush.dispatchIntervalMs);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker shutting down');
    clearInterval(timer);
    clearInterval(feeTimer);
    clearInterval(autoRepayTimer);
    clearInterval(dispatchTimer);
    while (autoRepayRunning || dispatchRunning) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await db.destroy();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  logger.fatal({ err: error }, 'worker failed to start');
  process.exit(1);
});
