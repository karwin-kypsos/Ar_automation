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
  const provision = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['scripts/provision.cjs', ...args]),
    );
  for (const name of ['A', 'B'])
    ids.push(provision('create', name, randomUUID(), 'INR').id);
  const [a, b] = ids;
  const { StripeSandbox } = require('../dist/checkout');
  process.env.STRIPE_TEST_ENABLED = 'false';
  assert.throws(() => new StripeSandbox().enabled(a));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    STRIPE_TEST_ENABLED: 'true',
    STRIPE_TEST_ORG_ID: a,
    STRIPE_TEST_KEY: 'sk_test_' + randomUUID(),
    STRIPE_TEST_WEBHOOK_SECRET: 'whsec_' + randomUUID(),
    STRIPE_TEST_SUCCESS_URL: 'https://return.invalid/',
  });
  app = await createApp();
  const db = app.get(PrismaService);
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  // Only replace key retrieval. The guard verifies real signatures and claims.
  app.get(AuthGuard).jwks = async () => publicKey;
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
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
  await t.test('Stripe sandbox checkout and signed delivery', async () => {
    const gateway = app.get(StripeSandbox);
    const client = gateway.enabled(a);
    const sessions = new Map();
    client.checkout.sessions.create = async (options, { idempotencyKey }) => {
      assert.equal(options.client_reference_id, idempotencyKey);
      const session = {
        id: 'cs_test_' + idempotencyKey,
        url: 'https://checkout.invalid/' + idempotencyKey,
        mode: options.mode,
        client_reference_id: idempotencyKey,
        livemode: false,
        amount_total: options.line_items[0].price_data.unit_amount,
        currency: options.line_items[0].price_data.currency,
        payment_intent: 'pi_' + idempotencyKey,
        payment_status: 'paid',
      };
      sessions.set(idempotencyKey, session);
      return session;
    };
    const makeInvoice = async () =>
      request('invoices', 201, { ...invoice, number: randomUUID() });
    const inv = await makeInvoice();
    const create = (invoiceId) => request('payment-links', 201, { invoiceId });
    await request('payment-links', 503, { invoiceId: inv.id }, b);
    await request('payment-links', 409, { invoiceId: row.id });
    const link = await create(inv.id);
    assert.equal((await create(inv.id)).id, link.id);
    assert.equal(link.status, 'OPEN');
    await request('payment-links/' + link.id, 404, undefined, b);
    function eventFor(link, type = 'completed', overrides = {}) {
      return {
        id: 'evt_' + randomUUID(),
        type: 'checkout.session.' + type,
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        data: { object: { ...sessions.get(link.id), ...overrides } },
      };
    }
    async function deliver(
      event,
      expected = 200,
      secret = process.env.STRIPE_TEST_WEBHOOK_SECRET,
    ) {
      const payload = JSON.stringify(event);
      const signature = client.webhooks.generateTestHeaderString({
        payload,
        secret,
      });
      const response = await fetch(url + '/api/v1/webhooks/stripe', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': signature,
        },
        body: payload,
      });
      const data = await response.json();
      assert.equal(response.status, expected, JSON.stringify(data));
      return data.status;
    }
    const paid = eventFor(link);
    await deliver(paid, 401, 'whsec_wrong');
    await deliver({ ...paid, livemode: true }, 401);
    await deliver(
      eventFor(link, 'completed', { client_reference_id: randomUUID() }),
      409,
    );
    assert.deepEqual(await Promise.all([deliver(paid), deliver(paid)]), [
      'PAID',
      'PAID',
    ]);
    assert.equal(
      await deliver(eventFor(link, 'async_payment_succeeded')),
      'PAID',
    );
    assert.equal(
      await deliver(
        eventFor(link, 'async_payment_failed', { payment_status: 'unpaid' }),
      ),
      'PAID',
    );
    assert.equal((await request('invoices/' + inv.id, 200)).status, 'PAID');
    assert.equal(
      (await request('payments', 200)).filter(
        (p) => p.provider === 'STRIPE_TEST',
      ).length,
      1,
    );
    const other = await makeInvoice();
    const waiting = await create(other.id);
    assert.equal(
      await deliver(
        eventFor(waiting, 'completed', { payment_status: 'unpaid' }),
      ),
      'PROCESSING',
    );
    assert.equal(
      await deliver(
        eventFor(waiting, 'async_payment_failed', { payment_status: 'unpaid' }),
      ),
      'FAILED',
    );
    const retry = await create(other.id);
    assert.notEqual(retry.id, waiting.id);
    const manual = await request('payments', 201, {
      customerId: id,
      externalId: 'bank-new',
      amountMinor: '100',
      receivedAt: '2026-01-01T12:00:00Z',
    });
    await request('allocations', 201, {
      paymentId: manual.id,
      requestId: randomUUID(),
      items: [{ invoiceId: other.id, amountMinor: '100' }],
    });
    const stale = await request('payment-links/' + retry.id, 200);
    assert.equal(stale.status, 'STALE');
    assert.equal(stale.url, null);
    assert.equal(await deliver(eventFor(retry)), 'REVIEW');
    assert.equal(
      (await request('invoices/' + other.id, 200)).outstandingMinor,
      '12245',
    );
    assert.ok(
      (await request('reconciliation', 200)).some(
        (p) =>
          p.externalId === 'pi_' + retry.id && p.unappliedMinor === '12345',
      ),
    );
  });
  const settings = { channel: 'EMAIL', disputed: false, promisedOn: null };
  await t.test(
    'Collections scheduling, concurrent previews, holds, retries and escalation',
    async () => {
      const {
        ReminderService,
        PreviewDelivery,
      } = require('../dist/reminders/service');
      process.env.REMINDER_DAYS = '-3,0,3,7';
      const delivery = new PreviewDelivery();
      const worker = new ReminderService(db, delivery);
      const issue = () =>
        request('invoices', 201, {
          ...invoice,
          number: randomUUID(),
          dueOn: '2024-01-10',
        });
      const inv = await issue();
      const config = (body, code = 200, org = a) =>
        request(
          'collections/' + inv.id,
          code,
          { ...settings, ...body },
          org,
          token,
          'PUT',
        );
      const history = () => request('reminders?invoiceId=' + inv.id, 200);
      let now = new Date('2024-01-07T12:00:00Z');
      const dispatch = () => worker.dispatch(a, () => now);
      const schedule = () => worker.schedule(a, now);
      await config({}, 404, b);
      await config({ promisedOn: '2024-02-31' }, 400);
      await config({});
      await request('collections/' + inv.id, 404, undefined, b);
      await Promise.all([schedule(), schedule()]);
      await config({ disputed: true });
      await dispatch();
      assert.equal((await history())[0].status, 'SUPPRESSED');
      await config({ promisedOn: '2024-01-07' });
      await schedule();
      await dispatch();
      assert.equal((await history())[0].attempts, 0);
      now = new Date('2024-01-08T12:00:00Z');
      await schedule();
      await Promise.all([dispatch(), dispatch()]);
      const jobs = await history();
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].attempts, 1);
      assert.equal(jobs[0].preview.outstandingMinor, '12345');
      assert.deepEqual(await request('reminders', 200, undefined, b), []);
      now = new Date('2024-01-10T12:00:00Z');
      await config({ channel: 'WHATSAPP' });
      await schedule();
      const render = delivery.render.bind(delivery);
      delivery.render = async () => {
        throw Error('temporary');
      };
      await dispatch();
      await dispatch();
      assert.equal((await history())[0].status, 'RETRY');
      assert.equal((await history())[0].attempts, 1);
      delivery.render = render;
      now = new Date('2024-01-10T12:01:00Z');
      await dispatch();
      assert.equal((await history())[0].preview.template, 'invoice_reminder');
      now = new Date('2024-01-25T12:00:00Z');
      await schedule();
      await dispatch();
      assert.equal((await history())[0].channel, 'FINANCE');
      now = new Date('2024-02-09T12:00:00Z');
      await schedule();
      await dispatch();
      assert.equal((await history())[0].channel, 'MANAGEMENT');
      assert.equal((await history()).length, 4);
      const other = await issue();
      await request('collections/' + other.id, 200, settings, a, token, 'PUT');
      await schedule();
      const pay = await request('payments', 201, {
        customerId: id,
        externalId: 'settle',
        amountMinor: '12345',
        receivedAt: now.toISOString(),
      });
      await request('allocations', 201, {
        paymentId: pay.id,
        requestId: randomUUID(),
        items: [{ invoiceId: other.id, amountMinor: '12345' }],
      });
      await dispatch();
      assert.equal(
        (await request('reminders?invoiceId=' + other.id, 200))[0].status,
        'SUPPRESSED',
      );
      assert.equal((await request('collections/' + other.id, 200)).held, true);
      execFileSync('npm', ['run', 'reminders'], {
        env: { ...process.env, REMINDER_ORG_ID: a },
      });
      assert.equal((await history()).length, 4);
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
  await request('payment-links', 403, { invoiceId: row.id });
  await request('collections/' + row.id, 403, settings, a, token, 'PUT');
  assert.equal((await request('invoices', 200)).length, 8);
});
