/** Monetary values are integer minor units; transport as decimal strings. */
export const MAX_MINOR = 9_000_000_000_000_000n;
export function minorUnits(value: string): bigint {
  if (!/^[1-9][0-9]{0,15}$/.test(value)) throw new Error('Expected a positive minor-unit integer');
  const amount = BigInt(value);
  if (amount > MAX_MINOR) throw new Error('Amount exceeds supported maximum');
  return amount;
}
export function balance(total: bigint, allocated: bigint): bigint {
  if (total < 0n || allocated < 0n || allocated > total) throw new Error('Invalid allocation total');
  return total - allocated;
}
export function allocationAllowed(input: {
  invoiceRemaining: bigint; paymentRemaining: bigint; amount: bigint;
  invoiceCurrency: string; paymentCurrency: string;
  invoiceCustomer: string; paymentCustomer: string;
}) {
  if (input.invoiceCurrency !== input.paymentCurrency) throw new Error('Currency mismatch');
  if (input.invoiceCustomer !== input.paymentCustomer) throw new Error('Customer mismatch');
  if (input.amount <= 0n || input.amount > input.invoiceRemaining || input.amount > input.paymentRemaining)
    throw new Error('Allocation exceeds available amount or is non-positive');
  return true;
}
