export type InstalmentStatus = 'pending' | 'partially_paid' | 'paid';

export interface Instalment {
  number: number;
  dueDate: string;
  principal: number;
  interest: number;
  amount: number;
  amountPaid: number;
  status: InstalmentStatus;
  paidAt: string | null;
}

export type LoanStatus = 'active' | 'overdue' | 'closed';

export interface LoanRow {
  id: number;
  reference: string;
  user_id: number;
  wallet_id: number;
  principal: number;
  interest_rate: number;
  interest: number;
  total_repayable: number;
  amount_paid: number;
  tenure_months: number;
  status: LoanStatus;
  schedule: Instalment[] | string;
  next_due_date: string | Date | null;
  fee_accrued: number;
  fee_paid: number;
  fee_accrued_through: string | Date | null;
  disbursed_at: Date;
  closed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
