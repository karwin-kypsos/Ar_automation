import { balance } from './money.ts';
export type InvoiceStatus = 'DRAFT'|'VOID'|'PAID'|'OVERDUE'|'PARTIALLY_PAID'|'OPEN';
export function dateOnly(input: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) throw new Error('Expected YYYY-MM-DD');
  const d = new Date(input + 'T00:00:00.000Z');
  if (Number.isNaN(d.valueOf()) || d.toISOString().slice(0,10) !== input) throw new Error('Invalid calendar date');
  return d;
}
export function invoiceStatus(input: {
  state: 'DRAFT'|'ISSUED'|'VOID';
  total: bigint; allocated: bigint;
  dueOn: string; today: string;
}): InvoiceStatus {
  const remaining = balance(input.total,input.allocated);
  if (input.state !== 'ISSUED') return input.state;
  if (remaining === 0n) return 'PAID';
  if (dateOnly(input.dueOn) < dateOnly(input.today)) return 'OVERDUE';
  return input.allocated > 0n ? 'PARTIALLY_PAID' : 'OPEN';
}
