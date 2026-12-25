// Launched by scripts/stage.sh, excluded from both deployment images.
const { readFileSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:https');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { SignJWT, generateKeyPair, exportJWK } = require('jose');
const assert = require('node:assert/strict');
const { createApp } = require('../dist/main');

async function main() {
  if (!process.env.STAGE_RUNTIME_URL || !process.argv[2])
    throw Error('Use scripts/stage.sh');
  const ownerUrl = new URL(process.env.DATABASE_URL);
  const runtimeUrl = new URL(process.env.STAGE_RUNTIME_URL);
  if (
    ownerUrl.hostname !== '127.0.0.1' ||
    ownerUrl.host !== runtimeUrl.host ||
    !ownerUrl.port ||
    runtimeUrl.username !== 'ar_runtime'
  )
    throw Error('Expected an isolated local database');
  const dir = process.argv[2],
    interactive = process.argv.includes('--serve');
  const host = '127.0.0.1',
    audience = 'ar-local',
    origin = 'http://localhost:5173';
  const check = await require('./contract.cjs')();
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: randomUUID(),
    alg: 'RS256',
    use: 'sig',
  };
  let lookups = 0;
  const keys = createServer(
    {
      key: readFileSync(dir + '/issuer.key'),
      cert: readFileSync(dir + '/issuer.crt'),
    },
    (req, res) => {
      if (req.url !== '/keys') {
        res.writeHead(404);
        res.end();
        return;
      }
      lookups++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
    },
  );
  let app;
  try {
    keys.listen(0, host);
    await once(keys, 'listening');
    const issuer = 'https://' + host + ':' + keys.address().port;
    const token = (sub, expires = '1h', aud = audience, iss = issuer) =>
      new SignJWT({ sub })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
        .setIssuer(iss)
        .setAudience(aud)
        .setIssuedAt()
        .setExpirationTime(expires)
        .sign(privateKey);
    const finance = await token('finance'),
      viewer = await token('viewer');
    const owner = new PrismaClient();
    try {
      for (const name of ['Demo', 'Separate'])
        await owner.organisation.create({
          data: {
            name,
            currency: 'INR',
            memberships: {
              create:
                name === 'Demo'
                  ? [
                      { subject: 'finance', role: 'FINANCE' },
                      { subject: 'viewer', role: 'VIEWER' },
                    ]
                  : [{ subject: 'other', role: 'ADMIN' }],
            },
          },
        });
    } finally {
      await owner.$disconnect();
    }
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.STAGE_RUNTIME_URL,
      OIDC_ISSUER: issuer,
      OIDC_JWKS_URI: issuer + '/keys',
      OIDC_AUDIENCE: audience,
      STRIPE_TEST_ENABLED: 'false',
      METRICS_TOKEN: '',
      TRUSTED_PROXY_CIDRS: '',
      RATE_LIMIT_PER_MINUTE: '300',
      CORS_ORIGINS: [
        origin,
        'http://127.0.0.1:5173',
        'http://localhost:3001',
        'http://127.0.0.1:3001',
      ].join(','),
      PORT: '3000',
    });
    app = await createApp();
    await app.listen(interactive ? 3000 : 0, host);
    const base = (await app.getUrl()) + '/api/v1';
    async function call(
      path,
      status,
      { jwt = finance, org, body, method = body ? 'POST' : 'GET' } = {},
    ) {
      const headers = { origin, authorization: 'Bearer ' + jwt };
      if (org) headers['x-organisation-id'] = org;
      if (body) headers['content-type'] = 'application/json';
      const response = await fetch(base + '/' + path, {
        method,
        headers,
        body: JSON.stringify(body),
      });
      assert.equal(response.headers.get('access-control-allow-origin'), origin);
      assert.equal(response.status, status, method + ' ' + path);
      const data = await response.json();
      check(method, path, status, data);
      return data;
    }
    const preflight = await fetch(base + '/customers', {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers':
          'authorization,content-type,x-organisation-id',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.match(
      preflight.headers.get('access-control-allow-headers'),
      /x-organisation-id/i,
    );
    const me = 'me/organisations';
    await call(me, 401, { jwt: await token('finance', 1) });
    await call(me, 401, { jwt: await token('finance', '1h', 'different') });
    await call(me, 401, {
      jwt: await token('finance', '1h', audience, 'https://other.invalid'),
    });
    assert.deepEqual(await call(me, 200, { jwt: await token('new') }), []);
    const memberships = await call(me, 200);
    assert.equal(memberships.length, 1);
    const [{ id: org, role }] = memberships;
    assert.equal(role, 'FINANCE');
    assert.equal((await call(me, 200, { jwt: viewer }))[0].role, 'VIEWER');
    assert.ok(lookups > 0);
    await call('customers', 403);
    await call('customers', 403, {
      org: (await call(me, 200, { jwt: await token('other') }))[0].id,
    });
    const customer = { name: 'Demo Supplies', email: 'demo@example.invalid' };
    await call('customers', 403, { org, jwt: viewer, body: customer });
    const { id: customerId } = await call('customers', 201, {
      org,
      body: customer,
    });
    const today = new Date().toISOString().slice(0, 10);
    const invoice = await call('invoices', 201, {
      org,
      body: {
        customerId,
        number: 'DEMO-001',
        amountMinor: '100000',
        issuedOn: today,
        dueOn: today,
      },
    });
    const payment = await call('payments', 201, {
      org,
      body: {
        customerId,
        externalId: 'DEMO-RECEIPT',
        amountMinor: '25000',
        receivedAt: new Date().toISOString(),
      },
    });
    await call('allocations', 201, {
      org,
      body: {
        requestId: randomUUID(),
        paymentId: payment.id,
        items: [{ invoiceId: invoice.id, amountMinor: payment.amountMinor }],
      },
    });
    const dashboard = await call('dashboard', 200, { org, jwt: viewer });
    assert.equal(dashboard.rows[0].outstandingMinor, '75000');
    console.log(
      'Verified HTTPS key retrieval, membership selection, CORS, role checks, allocation and dashboard balance.',
    );
    if (interactive) {
      for (const [name, jwt] of Object.entries({ finance, viewer }))
        writeFileSync(dir + '/' + name + '.jwt', jwt, { mode: 0o600 });
      console.log(
        'Local API',
        base,
        '\nOrganisation',
        org,
        '\nOne-hour test tokens in',
        dir,
        '\nStop with Ctrl+C.',
      );
      await new Promise((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
    }
  } finally {
    keys.close();
    await app?.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
