export interface SessionUser {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  walletId: number;
  accountNumber: string;
}

export interface Wallet {
  id: number;
  accountNumber: string;
  accountName: string | null;
  balance: number;
  currency: string;
  status: 'active' | 'frozen';
}

export interface Transaction {
  id: number;
  direction: 'credit' | 'debit';
  amount: number;
  category: string;
  reference: string;
  narration: string | null;
  counterparty: { name: string; accountNumber: string } | null;
  createdAt: string;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  pages: number;
}

export type LoanStatus = 'active' | 'overdue' | 'closed';

export interface LoanSummary {
  id: number;
  reference: string;
  principal: number;
  totalRepayable: number;
  amountPaid: number;
  outstanding: number;
  tenureMonths: number;
  status: LoanStatus;
  nextDueDate: string | null;
  disbursedAt: string;
  fees?: { accrued: number; paid: number; outstanding: number };
}

export interface Instalment {
  number: number;
  dueDate: string;
  principal: number;
  interest: number;
  amount: number;
  amountPaid: number;
  status: 'pending' | 'partially_paid' | 'paid';
  paidAt: string | null;
  overdue: boolean;
  lateFee?: number;
  lateFeePaid?: number;
  interestPaid?: number;
  principalPaid?: number;
}

export interface LoanDetail extends LoanSummary {
  interestRate: number;
  interest: number;
  closedAt: string | null;
  schedule: Instalment[];
}

export interface TransferReceipt {
  reference: string;
  amount: number;
  fee: number;
  totalDebited: number;
  recipient: { accountNumber: string };
  narration: string | null;
  balanceAfter: number;
  createdAt: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

export interface AutoRepaySettings {
  enabled: boolean;
  nextAttempt: { at: string; amount: number } | null;
}

export type AutoRepayResult = 'collected' | 'partial' | 'nothing_collected' | 'failed';

export interface AutoRepayAttempt {
  id: number;
  scheduledAt: string;
  amountAttempted: number;
  amountCollected: number;
  result: AutoRepayResult;
  reason: string | null;
}

export interface AppNotification {
  id: number;
  type: string;
  title: string;
  body: string;
  data: { url?: string; loanId?: number; attemptId?: number } | null;
  readAt: string | null;
  createdAt: string;
}
