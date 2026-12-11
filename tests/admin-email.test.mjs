import test from 'node:test';
import assert from 'node:assert/strict';
import {emailReady,emailDigest,challengeId,emailCode,codeMatches,sendAdminCode} from '../server/admin-email.mjs';
const env=k=>({ADMIN_EMAIL_SECRET:'x'.repeat(32),ADMIN_EMAIL_FROM:'test@example.org',ADMIN_RESEND_API_KEY:'fake'}[k]||'');
test('challenge is random, purpose-bound and single-code matched',()=>{
 const id=challengeId(),code=emailCode(),hash=emailDigest(env,'login:'+id+':'+code);
 assert.match(id,/^[a-f0-9]{64}$/);assert.match(code,/^\d{8}$/);assert.notEqual(id,challengeId());
 assert.ok(codeMatches(env,id,'login',code,hash));assert.ok(!codeMatches(env,id,'reset',code,hash));assert.ok(!codeMatches(env,challengeId(),'login',code,hash));assert.ok(!codeMatches(env,id,'login','bad',hash));
});
test('email sender fails closed without configuration and checks provider acceptance',async()=>{
 assert.equal(emailReady(()=>''),false);assert.equal(emailReady(env),true);
 await assert.rejects(sendAdminCode(()=>'', 'test@example.org','12345678','login',()=>{throw Error('must not call');}));
 await assert.rejects(sendAdminCode(env,'test@example.org','12345678','reset',async()=>({ok:false})));
 await sendAdminCode(env,'test@example.org','12345678','login',async(url,req)=>{assert.equal(url,'https://api.resend.com/emails');assert.equal(JSON.parse(req.body).to[0],'test@example.org');return {ok:true,json:async()=>({id:'fake'})};});
});
