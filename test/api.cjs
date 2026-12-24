const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { SignJWT, generateKeyPair } = require('jose');
const { createApp } = require('../dist/main');
const { AuthGuard } = require('../dist/auth/auth.guard');
const { PrismaService } = require('../dist/prisma/prisma.service');

test('OIDC, membership and invoice isolation', async (t) => {
  const issuer = 'https://issuer.invalid',
    audience = 'ar-test';
  Object.assign(process.env, {
    OIDC_ISSUER: issuer,
    OIDC_AUDIENCE: audience,
    OIDC_JWKS_URI: issuer + '/keys',
  });
  // Audit events are immutable. Run all fixtures in a disposable schema.
  const schema = 'ar_test_' + randomUUID().replaceAll('-', '');
  const database = new URL(process.env.DATABASE_URL);
  database.searchParams.set('schema', schema);
  process.env.DATABASE_URL = database.toString();
  const admin = new PrismaService();
  const ids = [];
  let app;
  t.after(async () => {
    try {
      await app?.close();
      await admin.$executeRawUnsafe(
        'DROP SCHEMA IF EXISTS "' + schema + '" CASCADE',
      );
    } finally {
      await admin.$disconnect();
    }
  });
  execFileSync('npm', ['run', 'db:deploy']);
  app = await createApp();
  const db = app.get(PrismaService);
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  // Only replace key retrieval. The guard verifies real signatures and claims.
  app.get(AuthGuard).jwks = async () => publicKey;
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const provision = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['scripts/provision.cjs', ...args]),
    );
  for (const name of ['A', 'B'])
    ids.push(provision('create', name, randomUUID(), 'INR').id);
  const [a, b] = ids;
  const subject = randomUUID();
  provision('add', a, subject, 'FINANCE');
  const sign = (aud) =>
    new SignJWT({ sub: subject })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(issuer)
      .setAudience(aud)
      .setExpirationTime('5m')
      .sign(privateKey);
  const token = await sign(audience);
  async function request(
    path,
    status,
    body,
    org = a,
    jwt = token,
    method = body ? 'POST' : 'GET',
  ) {
    const res = await fetch(url + '/api/v1/' + path, {
      method,
      headers: {
        authorization: 'Bearer ' + jwt,
        'x-organisation-id': org,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (Array.isArray(status)) {
      assert.ok(status.includes(res.status), JSON.stringify(data));
      return res.status;
    }
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }
  assert.equal((await fetch(url + '/docs/')).status, 200);
  assert.equal((await request('health', 200)).status, 'ok');
  await request('customers', 401, undefined, a, await sign('wrong'));
  await request('customers', 403, undefined, b);
  const customer = { name: 'Example', email: 'example@example.org' };
  const { id } = await request('customers', 201, customer);
  provision('add', b, subject, 'ADMIN');
  assert.deepEqual(await request('customers', 200, undefined, b), []);
  const invoice = {
    customerId: id,
    number: 'AR-1',
    amountMinor: '12345',
    issuedOn: '2024-01-01',
    dueOn: '2024-01-02',
  };
  await request('invoices', 404, invoice, b);
  await request('invoices', 400, { ...invoice, dueOn: '2024-02-31' });
  const row = await request('invoices', 201, invoice);
  assert.equal(row.outstandingMinor, '12345');
  assert.equal(row.status, 'OVERDUE');
  await request('invoices', 409, invoice);
  assert.deepEqual(await request('invoices', 200, undefined, b), []);
  await request('customers/' + id, 404, undefined, b);
  await request('customers/' + id, 404, customer, b, token, 'PUT');
  await request(
    'customers/' + id,
    200,
    { ...customer, name: 'Revised' },
    a,
    token,
    'PUT',
  );
  assert.equal((await request('customers?q=rev', 200))[0].name, 'Revised');
  await request('customers/import', 400, {
    csv: 'name,email\nAlpha,a@example.org\nBeta,invalid',
  });
  assert.equal((await request('customers', 200)).length, 1);
  await request('customers/import', 201, {
    csv: 'name,email\n"Alpha, Ltd",a@example.org',
  });
  const first = await request('customers?limit=1', 200);
  assert.equal(first[0].name, 'Alpha, Ltd');
  assert.equal(
    (await request('customers?cursor=' + first[0].id, 200))[0].id,
    id,
  );
  await request('customers?limit=101', 400);
  const draft = await request('invoices/drafts', 201, {
    ...invoice,
    number: 'NEXT',
  });
  assert.equal(draft.status, 'DRAFT');
  assert.equal(
    (await request('invoices?q=next&state=DRAFT&customerId=' + id, 200)).length,
    1,
  );
  await request('invoices/' + draft.id, 404, undefined, b);
  const route = 'invoices/' + draft.id;
  await request(route + '/issue', 404, {}, b);
  assert.equal((await request(route + '/issue', 200, {})).status, 'OVERDUE');
  await request(route + '/issue', 409, {});
  assert.equal((await request(route + '/void', 200, {})).status, 'VOID');
  await request(route + '/issue', 409, {});
  const csv =
    'customerId,number,amountMinor,issuedOn,dueOn\n' +
    id +
    ',AR-2,55,2024-01-01,2024-01-02';
  await request('invoices/import', 404, { csv }, b);
  await request('invoices/import', 409, {
    csv: csv + '\n' + id + ',AR-1,1,2024-01-01,2024-01-02',
  });
  assert.equal((await request('invoices?q=AR-2', 200)).length, 0);
  assert.equal((await request('invoices/import', 201, { csv })).count, 1);
  const payment = await db.payment.create({
    data: {
      organisationId: a,
      customerId: id,
      currency: 'INR',
      provider: 'test',
      externalId: randomUUID(),
      amountMinor: 400n,
      receivedAt: new Date(),
    },
  });
  await db.paymentAllocation.create({
    data: {
      organisationId: a,
      paymentId: payment.id,
      invoiceId: row.id,
      amountMinor: 400n,
    },
  });
  await request('invoices/' + row.id + '/void', 409, {});
  assert.deepEqual((await request('invoices/ageing', 200)).rows, [
    { currency: 'INR', bucket: '91+', outstandingMinor: '12000' },
  ]);
  assert.deepEqual(
    (await request('invoices/ageing', 200, undefined, b)).rows,
    [],
  );
  await t.test(
    'Manual receipts, retries, settlement and reconciliation',
    async () => {
      const receipt = {
        customerId: id,
        externalId: 'bank-1',
        amountMinor: '12000',
        receivedAt: '2026-01-01T12:00:00Z',
      };
      const record = () => request('payments', 201, receipt);
      const [p, replay] = await Promise.all([record(), record()]);
      assert.equal(p.id, replay.id);
      await request('payments', 409, { ...receipt, amountMinor: '12001' });
      await request('payments', 404, receipt, b);
      await request('payments/' + p.id, 404, undefined, b);
      assert.equal((await request('payments?limit=1', 200)).length, 1);
      assert.equal(
        (await request('reconciliation', 200))[0].unappliedMinor,
        '12000',
      );
      const second = (await request('invoices?q=AR-2', 200))[0];
      const line = (invoiceId, amountMinor) => ({ invoiceId, amountMinor });
      const allocate = (items) => ({
        paymentId: p.id,
        requestId: randomUUID(),
        items,
      });
      await request('allocations', 409, allocate([line(draft.id, '1')]));
      await request(
        'allocations',
        409,
        allocate([line(second.id, '55'), line(row.id, '11946')]),
      );
      await request(
        'allocations',
        400,
        allocate([line(row.id, '1'), line(row.id, '1')]),
      );
      assert.equal(
        (await request('payments/' + p.id, 200)).unappliedMinor,
        '12000',
      );
      const split = allocate([line(row.id, '10000'), line(second.id, '55')]);
      await request('allocations', 404, split, b);
      const apply = () => request('allocations', 201, split);
      const both = await Promise.all([apply(), apply()]);
      assert.ok(both.every((x) => x.unappliedMinor === '1945'));
      await request('allocations', 409, {
        ...split,
        items: [line(row.id, '1')],
      });
      assert.equal(
        (await request('invoices/' + second.id, 200)).status,
        'PAID',
      );
      const race = () =>
        request('allocations', [201, 409], allocate([line(row.id, '1945')]));
      assert.deepEqual(
        (await Promise.all([race(), race()])).sort(),
        [201, 409],
      );
      assert.equal((await request('invoices/' + row.id, 200)).status, 'PAID');
      assert.deepEqual(await request('reconciliation', 200), []);
      assert.deepEqual(await request('audit-logs', 200, undefined, b), []);
      const logs = await request('audit-logs', 200);
      assert.equal(logs.length, 3);
      assert.ok(logs.every((x) => x.subject === subject));
      await assert.rejects(
        db.paymentEvent.delete({ where: { id: logs[0].id } }),
        /append-only/,
      );
      await assert.rejects(
        db.paymentEvent.update({
          where: { id: logs[0].id },
          data: { action: 'changed' },
        }),
        /append-only/,
      );
      const third = await request('invoices', 201, {
        ...invoice,
        number: 'AR-3',
        amountMinor: '100',
      });
      const pay = (externalId, customerId = id) =>
        request('payments', 201, {
          ...receipt,
          customerId,
          externalId,
          amountMinor: '100',
        });
      const wrong = await pay('other', first[0].id);
      const spend = (paymentId) => ({
        ...allocate([line(third.id, '100')]),
        paymentId,
      });
      await request('allocations', 409, spend(wrong.id));
      const payments = await Promise.all([pay('left'), pay('right')]);
      const results = await Promise.all(
        payments.map((x) => request('allocations', [201, 409], spend(x.id))),
      );
      assert.deepEqual(results.sort(), [201, 409]);
      assert.equal((await request('reconciliation', 200)).length, 2);
    },
  );
  await db.membership.update({
    where: { organisationId_subject: { organisationId: a, subject } },
    data: { role: 'VIEWER' },
  });
  await request('customers', 403, customer);
  await request('invoices', 403, invoice);
  await request('payments', 403, {
    customerId: id,
    externalId: 'blocked',
    amountMinor: '10',
    receivedAt: '2026-01-01T12:00:00Z',
  });
  await request('allocations', 403, {
    paymentId: payment.id,
    requestId: randomUUID(),
    items: [{ invoiceId: row.id, amountMinor: '10' }],
  });
  assert.equal((await request('invoices', 200)).length, 4);
});
