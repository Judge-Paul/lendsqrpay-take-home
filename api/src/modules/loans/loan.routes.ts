import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../../config';
import { NotFoundError } from '../../lib/errors';
import { authenticate, requireUser } from '../../middleware/authenticate';
import { rateLimit } from '../../middleware/rate-limit';
import { input, validate } from '../../middleware/validate';
import { getAutoRepaySettings, listAutoRepayAttempts, setAutoRepay } from '../auto-repay/auto-repay.service';
import { autoRepayAttemptsQuerySchema, autoRepaySchema } from '../auto-repay/auto-repay.schemas';
import { repayLoan } from '../repayments/repayment.service';
import { applyForLoanSchema, loanIdParamsSchema, repaymentSchema } from './loan.schemas';
import * as loanService from './loan.service';

function requireAutoRepay(_req: Request, _res: Response, next: NextFunction): void {
  if (!config.autoRepay.enabled) {
    next(new NotFoundError('Auto-repay'));
    return;
  }
  next();
}

export const loanRouter = Router();

loanRouter.use(authenticate);

loanRouter.get('/', async (req, res) => {
  res.json({ data: await loanService.listLoans(requireUser(req)) });
});

loanRouter.post(
  '/',
  rateLimit({ name: 'loan-apply', limit: 5, windowSeconds: 60, key: (req) => String(req.user?.id) }),
  validate('body', applyForLoanSchema),
  async (req, res) => {
    const loan = await loanService.applyForLoan(requireUser(req), input(req, 'body', applyForLoanSchema));
    res.status(201).json({ data: loan });
  },
);

loanRouter.get('/:id/auto-repay', requireAutoRepay, validate('params', loanIdParamsSchema), async (req, res) => {
  const { id } = input(req, 'params', loanIdParamsSchema);
  res.json({ data: await getAutoRepaySettings(requireUser(req), id) });
});

loanRouter.put(
  '/:id/auto-repay',
  requireAutoRepay,
  validate('params', loanIdParamsSchema),
  validate('body', autoRepaySchema),
  async (req, res) => {
    const { id } = input(req, 'params', loanIdParamsSchema);
    const { enabled } = input(req, 'body', autoRepaySchema);
    res.json({ data: await setAutoRepay(requireUser(req), id, enabled) });
  },
);

loanRouter.get(
  '/:id/auto-repay/attempts',
  requireAutoRepay,
  validate('params', loanIdParamsSchema),
  validate('query', autoRepayAttemptsQuerySchema),
  async (req, res) => {
    const { id } = input(req, 'params', loanIdParamsSchema);
    const { page, limit } = input(req, 'query', autoRepayAttemptsQuerySchema);
    res.json({ data: await listAutoRepayAttempts(requireUser(req), id, page, limit) });
  },
);

loanRouter.get('/:id', validate('params', loanIdParamsSchema), async (req, res) => {
  const { id } = input(req, 'params', loanIdParamsSchema);
  res.json({ data: await loanService.getLoan(requireUser(req), id) });
});

loanRouter.post(
  '/:id/repayments',
  validate('params', loanIdParamsSchema),
  validate('body', repaymentSchema),
  async (req, res) => {
    const { id } = input(req, 'params', loanIdParamsSchema);
    const result = await repayLoan(requireUser(req), id, input(req, 'body', repaymentSchema));
    res.status(201).json({ data: result });
  },
);
