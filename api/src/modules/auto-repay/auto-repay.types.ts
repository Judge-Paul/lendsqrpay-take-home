export type AutoRepayResult = 'collected' | 'partial' | 'nothing_collected' | 'failed';

export interface AutoRepaySettingsRow {
  id: number;
  loan_id: number;
  user_id: number;
  enabled: number | boolean;
  enabled_at: Date | null;
  disabled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface AutoRepayAttemptRow {
  id: number;
  reference: string;
  loan_id: number;
  wallet_id: number;
  user_id: number;
  instalment_number: number;
  collection_day: string | Date;
  scheduled_for: Date;
  amount_attempted: number;
  amount_collected: number;
  fee_collected: number;
  interest_collected: number;
  principal_collected: number;
  result: AutoRepayResult | null;
  reason: string | null;
  repayment_reference: string | null;
  created_at: Date;
  finished_at: Date | null;
}

export interface AutoRepayAttemptView {
  id: number;
  scheduledAt: string;
  amountAttempted: number;
  amountCollected: number;
  result: AutoRepayResult;
  reason: string | null;
}

export interface AutoRepaySettingsView {
  enabled: boolean;
  nextAttempt: { at: string; amount: number } | null;
}
