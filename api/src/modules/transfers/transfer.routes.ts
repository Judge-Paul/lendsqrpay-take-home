import { Router, type Response } from 'express';
import { AppError, ConflictError, ValidationError } from '../../lib/errors';
import { requireUser } from '../../middleware/authenticate';
import { rateLimit } from '../../middleware/rate-limit';
import { input, validate } from '../../middleware/validate';
import {
  acquireIdempotencyLock,
  findStoredResponse,
  hashRequest,
  releaseIdempotencyLock,
  type StoredResponse,
} from '../idempotency/idempotency.repository';
import { createTransferSchema, idempotencyKeySchema } from './transfer.schemas';
import { createTransfer } from './transfer.service';

export const transferRouter = Router();

transferRouter.post(
  '/',
  rateLimit({ name: 'transfers', limit: 30, windowSeconds: 60, key: (req) => String(req.user?.id) }),
  validate('body', createTransferSchema),
  async (req, res) => {
    const user = requireUser(req);
    const parsedKey = idempotencyKeySchema.safeParse(req.header('idempotency-key'));
    if (!parsedKey.success) {
      throw new ValidationError([{ path: 'Idempotency-Key', message: 'A valid Idempotency-Key header is required' }]);
    }
    const key = parsedKey.data;
    const body = input(req, 'body', createTransferSchema);
    const requestHash = hashRequest(body);

    const stored = await findStoredResponse(user.id, key);
    if (stored) {
      sendStoredResponse(res, stored, requestHash);
      return;
    }

    const lock = await acquireIdempotencyLock(user.id, key);
    if (lock.status === 'busy') {
      const storedNow = await findStoredResponse(user.id, key);
      if (storedNow) {
        sendStoredResponse(res, storedNow, requestHash);
        return;
      }
      throw new ConflictError(
        'IDEMPOTENCY_REQUEST_IN_PROGRESS',
        'A request with this Idempotency-Key is already in progress',
      );
    }

    try {
      const outcome = await createTransfer(user, body, { key, requestHash, requestId: req.id });

      if (outcome.type === 'success') {
        res.status(201).json({ data: outcome.receipt });
        return;
      }

      if (outcome.replayed) {
        res.setHeader('Idempotent-Replayed', 'true');
      }
      res.status(outcome.status).json(outcome.body);
    } finally {
      if (lock.status === 'acquired') {
        await releaseIdempotencyLock(user.id, key, lock.token);
      }
    }
  },
);

function sendStoredResponse(res: Response, stored: StoredResponse, requestHash: string): void {
  if (stored.requestHash !== requestHash) {
    throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
  }
  res.setHeader('Idempotent-Replayed', 'true');
  res.status(stored.status).json(stored.body);
}
