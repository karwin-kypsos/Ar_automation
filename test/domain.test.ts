import {test} from 'node:test';
import assert from 'node:assert/strict';
import {minorUnits,balance,allocationAllowed} from '../src/domain/money.ts';
import {invoiceStatus,dateOnly} from '../src/domain/invoice.ts';
test('money is exact, serialized as integer minor units',()=>{
  assert.equal(minorUnits('15000000'),15000000n);
  for(const value of ['0','-1','1.2','abc','9000000000000001']) assert.throws(()=>minorUnits(value));
});
test('balance fails closed for over-allocation',()=>{
  assert.equal(balance(100n,25n),75n);
  assert.throws(()=>balance(100n,101n));
  assert.throws(()=>balance(100n,-5n));
});
test('invalid calendar dates fail',()=>{
  assert.throws(()=>dateOnly('2026-02-30'));
  assert.equal(dateOnly('2028-02-29').toISOString().slice(0,10),'2028-02-29');
});
test('partial, overdue and paid status are derived instead of manually edited',()=>{
  const common={state:'ISSUED' as const,total:100n,dueOn:'2026-12-24',today:'2026-12-24'};
  assert.equal(invoiceStatus({...common,allocated:0n}),'OPEN');
  assert.equal(invoiceStatus({...common,allocated:25n}),'PARTIALLY_PAID');
  assert.equal(invoiceStatus({...common,allocated:25n,today:'2026-12-25'}),'OVERDUE');
  assert.equal(invoiceStatus({...common,allocated:100n,today:'2026-12-25'}),'PAID');
});
test('allocation rejects currency/customer mismatch and amount overflow',()=>{
  const input={invoiceRemaining:100n,paymentRemaining:80n,amount:50n,invoiceCurrency:'INR',paymentCurrency:'INR',invoiceCustomer:'c1',paymentCustomer:'c1'};
  assert.ok(allocationAllowed(input));
  assert.throws(()=>allocationAllowed({...input,paymentCurrency:'USD'}));
  assert.throws(()=>allocationAllowed({...input,paymentCustomer:'c2'}));
  assert.throws(()=>allocationAllowed({...input,amount:90n}));
});
