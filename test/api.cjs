const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {SignJWT,generateKeyPair} = require('jose');
const {createApp} = require('../dist/main');
const {AuthGuard} = require('../dist/auth/auth.guard');
const {PrismaService} = require('../dist/prisma/prisma.service');

test('OIDC, membership and invoice isolation', async t=>{
  const issuer='https://issuer.invalid', audience='ar-test';
  Object.assign(process.env,{OIDC_ISSUER:issuer,OIDC_AUDIENCE:audience,OIDC_JWKS_URI:issuer+'/keys'});
  const app=await createApp();
  const db=app.get(PrismaService);
  const ids=[];
  t.after(async()=>{
    const where={organisationId:{in:ids}};
    try {
      await db.$transaction([db.invoice.deleteMany({where}),db.customer.deleteMany({where}),
        db.membership.deleteMany({where}),db.organisation.deleteMany({where:{id:{in:ids}}})]);
    } finally {await app.close()}
  });
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  // Only replace key retrieval. The guard verifies real signatures and claims.
  app.get(AuthGuard).jwks=async()=>publicKey;
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl();
  const provision=(...args)=>JSON.parse(execFileSync(process.execPath,['scripts/provision.cjs',...args]));
  for(const name of ['A','B']) ids.push(provision('create',name,randomUUID(),'INR').id);
  const [a,b]=ids;
  const subject=randomUUID();
  provision('add',a,subject,'FINANCE');
  const sign=aud=>new SignJWT({sub:subject}).setProtectedHeader({alg:'RS256'}).setIssuer(issuer)
    .setAudience(aud).setExpirationTime('5m').sign(privateKey);
  const token=await sign(audience);
  async function request(path,status,body,org=a,jwt=token){
    const res=await fetch(url+'/api/v1/'+path,{method:body?'POST':'GET',
      headers:{authorization:'Bearer '+jwt,'x-organisation-id':org,'content-type':'application/json'},
      body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  }
  assert.equal((await fetch(url+'/docs/')).status,200);
  assert.equal((await request('health',200)).status,'ok');
  await request('customers',401,undefined,a,await sign('wrong'));
  await request('customers',403,undefined,b);
  const customer={name:'Example',email:'example@example.org'};
  const {id}=await request('customers',201,customer);
  provision('add',b,subject,'ADMIN');
  assert.deepEqual(await request('customers',200,undefined,b),[]);
  const invoice={customerId:id,number:'AR-1',amountMinor:'12345',issuedOn:'2024-01-01',dueOn:'2024-01-02'};
  await request('invoices',404,invoice,b);
  await request('invoices',400,{...invoice,dueOn:'2024-02-31'});
  const row=await request('invoices',201,invoice);
  assert.equal(row.outstandingMinor,'12345');
  assert.equal(row.status,'OVERDUE');
  await request('invoices',409,invoice);
  assert.deepEqual(await request('invoices',200,undefined,b),[]);
  await db.membership.update({where:{organisationId_subject:{organisationId:a,subject}},data:{role:'VIEWER'}});
  await request('customers',403,customer);
  await request('invoices',403,invoice);
  assert.equal((await request('invoices',200)).length,1);
});
