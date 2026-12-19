import { Money } from '@/components/atoms/money';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/atoms/table';
import { InstalmentStatusBadge } from '@/components/molecules/status-badge';
import { formatDate } from '@/lib/format';
import type { Instalment } from '@/lib/types';

export function RepaymentSchedule({ schedule }: { schedule: Instalment[] }) {
  return (
    <section className="rounded-2xl border">
      <h2 className="px-6 pt-5 pb-2 text-base font-semibold">Repayment schedule</h2>
      <div className="px-3 pb-3">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>#</TableHead>
              <TableHead>Due date</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Paid</TableHead>
              <TableHead className="text-right">Late fee</TableHead>
              <TableHead className="text-right">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedule.map((instalment) => (
              <TableRow key={instalment.number}>
                <TableCell className="text-muted-foreground">{instalment.number}</TableCell>
                <TableCell>{formatDate(instalment.dueDate)}</TableCell>
                <TableCell className="text-right">
                  <Money amount={instalment.amount} />
                </TableCell>
                <TableCell className="text-right text-muted-foreground">
                  <Money amount={instalment.amountPaid} />
                </TableCell>
                <TableCell className="text-right">
                  {instalment.lateFee ? (
                    <span className="inline-flex flex-col items-end leading-tight">
                      <Money amount={instalment.lateFee} />
                      {instalment.lateFeePaid ? (
                        <span className="text-[11px] text-muted-foreground">
                          <Money amount={instalment.lateFeePaid} /> paid
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <span className="inline-flex justify-end">
                    <InstalmentStatusBadge instalment={instalment} />
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
