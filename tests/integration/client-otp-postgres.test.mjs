import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
import pg from 'pg';

// Deliberately refuses any nonlocal or differently named database. No real
// PAZI traffic, credentials, customer records or production database.
const url = process.env.PORTAL_OTP_TEST_DATABASE_URL;
test('OTP concurrency and invalidation against PostgreSQL', { skip: !url }, async t => {
  const parsed = new URL(url);
  assert.ok(['localhost', '127.0.0.1'].includes(parsed.hostname));
  assert.equal(parsed.pathname, '/duplar_otp_test');
  process.env.DATABASE_URL = url;
  process.env.PORTAL_OTP_PROVIDER = 'pazi';
  process.env.PAZI_CONNECTION_API_KEY = 'synthetic-test-key';
  process.env.PORTAL_OTP_SECRET = 'synthetic-test-secret-only-for-ci-000';
  const db = new pg.Pool({ connectionString: url });
  const schema = 'otp_test_' + randomUUID().replaceAll('-', '');
  await db.query('CREATE SCHEMA ' + schema);
  const scoped = new URL(url);
  scoped.searchParams.set('options', '-c search_path=' + schema + ',public');
  process.env.DATABASE_URL = scoped.toString();
  const setup = new pg.Pool({ connectionString: scoped.toString() });
  process.env.ADMIN_EMAIL_SECRET = 'synthetic-admin-email-secret-for-ci';
  process.env.ADMIN_RESEND_API_KEY = 'synthetic-resend-test-key';
  process.env.ADMIN_EMAIL_FROM = 'test@example.invalid';
  process.env.PORTAL_ADMIN_SETUP_TOKEN = 'synthetic-bootstrap-secret-only-for-ci';
  const originalFetch = globalThis.fetch;
  const emails=[];
  const sent = [];
  const failedPhones = new Set();
  globalThis.fetch = async (endpoint, opts) => {
    if(endpoint==='https://api.resend.com/emails'){
      const body=JSON.parse(opts.body);
      emails.push({email:body.to[0],code:body.text.match(/\b\d{8}\b/)[0]});
      return new Response(JSON.stringify({id:'synthetic-email'}),{status:200});
    }
    assert.equal(endpoint, 'https://crm2.pazi.com.br/api/v1/uazapi/send-message');
    const body = JSON.parse(opts.body);
    const item = { phone: body.to, code: body.text.match(/\b\d{6}\b/)[0], id: opts.headers['Idempotency-Key'] };
    sent.push(item);
    return failedPhones.has(item.phone) ? new Response('{}', { status: 503 }) :
      new Response(JSON.stringify({ success: true, message_id: 'test-' + item.id }), { status: 200 });
  };
  try {
    await setup.query(readFileSync('database/migrations/20261121180000_duplar_portal.sql', 'utf8'));
    await setup.query(readFileSync('database/migrations/20261122090000_admin_credentials.sql', 'utf8'));
    await setup.query(readFileSync('database/migrations/20261211090000_admin_email_security.sql', 'utf8'));
    const { default: handler } = await import('../../netlify/functions/duplar-portal.mjs');
    let sequence = 0;
    const phone = () => '550000000' + String(++sequence).padStart(4, '0');
    const customer = async () => {
      const p = phone();
      await setup.query('INSERT INTO portal_clients (name, phone) VALUES ($1, $2)', ['Synthetic CI', p]);
      return p;
    };
    const call = (route, p, ip, code) => handler(new Request('https://example.invalid/api/duplar/auth/' + route, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-duplar-request': '1' },
      body: JSON.stringify({ phone: p, code })
    }), { ip });
    const ask = (p, ip) => call('request', p, ip);
    const verify = (p, code) => call('verify', p, 'verify-ci', code);
    const last = p => sent.filter(m => m.phone === p).at(-1);
    const count = async (sql, args) => Number((await setup.query(sql, args)).rows[0].n);
    const distinctOldCode = async (p, old, latest) => {
      // Make the test deterministic even if two random 6-digit values collide.
      if (old.code === latest.code) {
        old.code = String((Number(latest.code) + 1) % 1000000).padStart(6, '0');
        const hash = createHmac('sha256', process.env.PORTAL_OTP_SECRET).update(old.id + ':' + p + ':' + old.code).digest('hex');
        await setup.query('UPDATE portal_otps SET code_hash=$1 WHERE id=$2', [hash, old.id]);
      }
    };
    await t.test('admin MFA and reset require the correct email code, expire, revoke sessions and reject replay', async()=>{
      const email='owner@example.invalid',password='LongPasswordForTest123',newPassword='NewLongPasswordForTest123';
      const admin=(route,body,ip='admin-ci')=>handler(new Request('https://example.invalid/api/duplar/admin-auth/'+route,{
        method:'POST',headers:{'content-type':'application/json','x-duplar-request':'1'},body:JSON.stringify(body)
      }),{ip});
      const session=cookie=>handler(new Request('https://example.invalid/api/duplar/session',{headers:cookie?{cookie}:{}}),{ip:'session-ci'});
      assert.equal((await admin('bootstrap',{email,name:'CI owner',password,setupToken:process.env.PORTAL_ADMIN_SETUP_TOKEN})).status,201);
      assert.equal((await admin('login',{email,password:'incorrect-password'})).status,401);
      const login=await admin('login',{email,password});
      assert.equal(login.status,200);assert.equal(login.headers.get('set-cookie'),null);
      const body=await login.json();assert.equal(body.requiresEmailCode,true);
      assert.equal((await session()).status,401);
      const code=emails.at(-1).code;
      const wrong=String((Number(code)+1)%100000000).padStart(8,'0');
      assert.equal((await admin('verify-email',{challenge:body.challenge,code:wrong})).status,401);
      const responses=await Promise.all([admin('verify-email',{challenge:body.challenge,code}),admin('verify-email',{challenge:body.challenge,code})]);
      assert.equal(responses.filter(r=>r.status===200).length,1);
      assert.equal(responses.filter(r=>r.status===401).length,1);
      const cookie=responses.find(r=>r.status===200).headers.get('set-cookie').split(';')[0];
      assert.equal((await session(cookie)).status,200);
      const reset=await admin('reset-request',{email});assert.equal(reset.status,200);
      const resetBody=await reset.json(),resetCode=emails.at(-1).code;
      assert.equal((await admin('verify-email',{challenge:resetBody.challenge,code:resetCode})).status,401);
      const changed=await admin('reset-confirm',{challenge:resetBody.challenge,code:resetCode,newPassword});
      assert.equal(changed.status,200);assert.match(changed.headers.get('set-cookie'),/Max-Age=0/);
      assert.equal((await session(cookie)).status,401);
      assert.equal((await admin('reset-confirm',{challenge:resetBody.challenge,code:resetCode,newPassword})).status,401);
      assert.equal((await admin('login',{email,password})).status,401);
      const second=await admin('login',{email,password:newPassword});assert.equal(second.status,200);
      const challenge=(await second.json()).challenge;
      await setup.query("UPDATE portal_admin_email_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",[challenge]);
      assert.equal((await admin('verify-email',{challenge,code:emails.at(-1).code})).status,401);
      const third=await admin('login',{email,password:newPassword});assert.equal(third.status,200);
      const thirdChallenge=(await third.json()).challenge,thirdCode=emails.at(-1).code;
      const thirdWrong=String((Number(thirdCode)+1)%100000000).padStart(8,'0');
      for(let i=0;i<5;i++)assert.equal((await admin('verify-email',{challenge:thirdChallenge,code:thirdWrong})).status,401);
      assert.equal((await admin('verify-email',{challenge:thirdChallenge,code:thirdCode})).status,401);
      assert.equal((await admin('login',{email,password:newPassword})).status,429);
      const unknown=await admin('reset-request',{email:'not-found@example.invalid'});assert.equal(unknown.status,200);assert.match((await unknown.json()).challenge,/^[a-f0-9]{64}$/);
      assert.equal(await count('SELECT count(*) AS n FROM portal_sessions WHERE admin_id IS NOT NULL'),0);
    });
    await t.test('old OTP never returns after latest is consumed; latest is single-use', async () => {
      const p = await customer();
      assert.equal((await ask(p, 'old-ip')).status, 200);
      const old = last(p);
      assert.equal((await ask(p, 'old-ip')).status, 200);
      const latest = last(p);
      await distinctOldCode(p, old, latest);
      assert.equal((await verify(p, old.code)).status, 401);
      const r = await verify(p, latest.code);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=259200; Secure/);
      assert.equal((await verify(p, latest.code)).status, 401);
      assert.equal((await verify(p, old.code)).status, 401);
      assert.equal(await count('SELECT count(*) AS n FROM portal_sessions WHERE phone=$1', [p]), 1);
    });
    await t.test('failed newest send does not reactivate older OTP', async () => {
      const p = await customer();
      assert.equal((await ask(p, 'fail-ip')).status, 200);
      const old = last(p);
      failedPhones.add(p);
      assert.equal((await ask(p, 'fail-ip')).status, 503);
      assert.equal((await verify(p, old.code)).status, 401);
      assert.equal(await count('SELECT count(*) AS n FROM portal_otps WHERE phone=$1 AND used_at IS NULL', [p]), 0);
    });
    await t.test('phone quota across concurrent different IPs', async () => {
      const p = await customer();
      const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => ask(p, 'phone-ip-' + i)));
      assert.equal(responses.filter(r => r.status === 200).length, 3);
      assert.equal(responses.filter(r => r.status === 429).length, 5);
      assert.equal(await count('SELECT count(*) AS n FROM portal_otp_requests WHERE phone=$1', [p]), 3);
      assert.equal(sent.filter(m => m.phone === p).length, 3);
      assert.equal(await count('SELECT count(*) AS n FROM portal_otps WHERE phone=$1 AND used_at IS NULL', [p]), 1);
    });
    await t.test('IP quota across concurrent different phones, including unregistered', async () => {
      const numbers = Array.from({ length: 16 }, () => phone());
      const before = sent.length;
      const responses = await Promise.all(numbers.map(p => ask(p, 'shared-ip')));
      assert.equal(responses.filter(r => r.status === 200).length, 12);
      assert.equal(responses.filter(r => r.status === 429).length, 4);
      assert.equal(await count('SELECT count(*) AS n FROM portal_otp_requests WHERE requester_ip=$1', ['shared-ip']), 12);
      assert.equal(sent.length, before);
    });
    await t.test('parallel correct verifications create only one session', async () => {
      const p = await customer();
      assert.equal((await ask(p, 'verify-ip')).status, 200);
      const code = last(p).code;
      const responses = await Promise.all(Array.from({ length: 4 }, () => verify(p, code)));
      assert.equal(responses.filter(r => r.status === 200).length, 1);
      assert.equal(responses.filter(r => r.status === 401).length, 3);
      assert.equal(await count('SELECT count(*) AS n FROM portal_sessions WHERE phone=$1', [p]), 1);
    });
    await t.test('expired and exhausted OTPs fail; five wrong attempts stay blocked', async () => {
      const p = await customer();
      assert.equal((await ask(p, 'expiry-ip')).status, 200);
      await setup.query("UPDATE portal_otps SET expires_at=now()-interval '1 second' WHERE phone=$1", [p]);
      assert.equal((await verify(p, last(p).code)).status, 401);
      assert.equal((await ask(p, 'expiry-ip')).status, 200);
      const correct = last(p).code;
      const wrong = String((Number(correct) + 1) % 1000000).padStart(6, '0');
      for (let i = 0; i < 5; i++) assert.equal((await verify(p, wrong)).status, 401);
      assert.equal((await verify(p, correct)).status, 401);
    });
    await t.test('two authenticated customers cannot list or download each others private documents', async () => {
      const first = await customer(), second = await customer();
      const clients = await Promise.all([first, second].map(async p => {
        const { rows } = await setup.query('SELECT id FROM portal_clients WHERE phone=$1', [p]);
        const project = (await setup.query('INSERT INTO portal_projects (client_id,title) VALUES ($1,$2) RETURNING id', [rows[0].id, 'Synthetic project'])).rows[0].id;
        const document = (await setup.query("INSERT INTO portal_documents (project_id,kind,filename,storage_key) VALUES ($1,'contract',$2,$3) RETURNING id", [project,'synthetic.pdf','ci-only-'+randomUUID()])).rows[0].id;
        assert.equal((await ask(p, 'isolation-'+p)).status, 200);
        const session = await verify(p, last(p).code);
        assert.equal(session.status, 200);
        const cookie = session.headers.get('set-cookie').split(';')[0];
        return {project,document,cookie};
      }));
      const get = (route, cookie) => handler(new Request('https://example.invalid/api/duplar/'+route, {
        headers: cookie ? {cookie} : {}
      }), {ip:'isolation-ci'});
      for (const [own, other] of [[clients[0],clients[1]],[clients[1],clients[0]]]) {
        const listing = await get('projects',own.cookie);
        assert.equal(listing.status,200);
        const body = await listing.json();
        assert.deepEqual(body.projects.map(p=>p.id),[own.project]);
        assert.deepEqual(body.documents.map(d=>d.id),[own.document]);
        const denied = await get('document/'+other.document,own.cookie);
        assert.equal(denied.status,404);
        assert.deepEqual(await denied.json(),{error:'nao_encontrado'});
        assert.equal((await get('admin/clients',own.cookie)).status,403);
      }
      assert.equal((await get('document/'+clients[0].document)).status,401);
    });
    await t.test('legacy consumed latest OTP does not revive older row', async () => {
      const p = await customer();
      const id = randomUUID();
      const code = '123456';
      const hash = createHmac('sha256', process.env.PORTAL_OTP_SECRET).update(id + ':' + p + ':' + code).digest('hex');
      await setup.query("INSERT INTO portal_otps (id,phone,code_hash,requester_ip,created_at,expires_at) VALUES ($1,$2,$3,'legacy',now()-interval '1 minute',now()+interval '4 minutes')", [id,p,hash]);
      await setup.query("INSERT INTO portal_otps (id,phone,code_hash,requester_ip,expires_at,used_at) VALUES ($1,$2,'unused-hash','legacy',now()+interval '5 minutes',now())", [randomUUID(),p]);
      assert.equal((await verify(p, code)).status, 401);
    });
  } finally {
    globalThis.fetch = originalFetch;
    await setup.end();
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
  }
});
