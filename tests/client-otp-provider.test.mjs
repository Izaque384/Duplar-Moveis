import test from 'node:test';
import assert from 'node:assert/strict';
import { otpProviderStatus, sendClientOtp } from '../server/client-otp-provider.mjs';

const envOf = values => key => values[key] || '';
const paziEnv=envOf({PORTAL_OTP_PROVIDER:'pazi',PAZI_CONNECTION_API_KEY:'test-connection-key'});
const metaEnv=envOf({META_WHATSAPP_TOKEN:'test-meta-token',META_PHONE_NUMBER_ID:'123456789'});
const phone='5511999999999',code='004291',requestId='a1b2c3d4-1234-4321-9876-0123456789ab';
const paziSuccess=()=>new Response(JSON.stringify({success:true,message_id:'mock-message'}),{status:200});
const args=env=>({env,phone,code,requestId});

test('defaults to Meta, PAZI explicitly selects its own connection key, invalid provider fails closed',()=>{
  assert.equal(otpProviderStatus(metaEnv).provider,'meta');
  assert.equal(otpProviderStatus(metaEnv).providerReady,true);
  assert.equal(otpProviderStatus(paziEnv).providerReady,true);
  assert.equal(otpProviderStatus(envOf({PORTAL_OTP_PROVIDER:'pazi',META_WHATSAPP_TOKEN:'present',META_PHONE_NUMBER_ID:'123456789'})).providerReady,false);
  assert.equal(otpProviderStatus(envOf({PORTAL_OTP_PROVIDER:'other',PAZI_CONNECTION_API_KEY:'present'})).providerReady,false);
  assert.equal(otpProviderStatus(envOf({PORTAL_OTP_PROVIDER:'pazi',PAZI_CONNECTION_API_KEY:'   '})).providerReady,false);
  assert.equal(otpProviderStatus(envOf({META_WHATSAPP_TOKEN:'test',META_PHONE_NUMBER_ID:'not-numeric'})).providerReady,false);
  assert.doesNotMatch(JSON.stringify(otpProviderStatus(paziEnv)),/test-connection-key/);
});
test('PAZI POST uses only recipient and code message; same OTP ID is idempotency key',async()=>{
  let calls=0;
  await sendClientOtp({...args(paziEnv),fetchImpl:async(url,opts)=>{
    calls++;
    assert.equal(url,'https://crm2.pazi.com.br/api/v1/uazapi/send-message');
    assert.equal(opts.method,'POST');
    assert.equal(opts.headers.Authorization,'Bearer test-connection-key');
    assert.equal(opts.headers['Idempotency-Key'],requestId);
    assert.equal(opts.redirect,'error');
    assert.ok(opts.signal instanceof AbortSignal);
    const body=JSON.parse(opts.body);
    assert.deepEqual(Object.keys(body).sort(),['text','to']);
    assert.equal(body.to,phone);
    assert.match(body.text,/004291/);
    assert.match(body.text,/5 minutos/);
    return paziSuccess();
  }});
  assert.equal(calls,1);
});
test('Meta template request remains compatible',async()=>{
  await sendClientOtp({...args(metaEnv),fetchImpl:async(url,opts)=>{
    assert.equal(url,'https://graph.facebook.com/v27.0/123456789/messages');
    assert.equal(opts.headers.Authorization,'Bearer test-meta-token');
    const body=JSON.parse(opts.body);
    assert.equal(body.type,'template');
    assert.equal(body.to,phone);
    assert.equal(body.template.name,'duplar_codigo_acesso');
    assert.equal(body.template.components[0].parameters[0].text,code);
    assert.equal(body.template.components[1].parameters[0].text,code);
    return new Response('{}',{status:200});
  }});
});
test('missing config and malformed inputs never contact a provider',async()=>{
  const never=()=>{assert.fail('unexpected request');};
  for(const env of [envOf({}),envOf({PORTAL_OTP_PROVIDER:'pazi'}),envOf({PORTAL_OTP_PROVIDER:'unknown'})]){
    await assert.rejects(sendClientOtp({...args(env),fetchImpl:never}),/otp-provider-not-configured/);
  }
  for(const patch of [{phone:'invalid'},{code:'12345'},{requestId:'bad'}]){
    await assert.rejects(sendClientOtp({...args(paziEnv),...patch,fetchImpl:never}),/otp-send-invalid/);
  }
});
test('provider errors, invalid acknowledgement, timeout and rate limit never retry or leak payload',async()=>{
  const both=envOf({PORTAL_OTP_PROVIDER:'pazi',PAZI_CONNECTION_API_KEY:'test-connection-key',META_WHATSAPP_TOKEN:'test-meta-token',META_PHONE_NUMBER_ID:'123456789'});
  for(const [make,expected] of [
    [()=>new Response('secret payload 004291',{status:401}),'pazi-send-failed'],
    [()=>new Response('rate limited',{status:429}),'pazi-rate-limited'],
    [()=>new Response('duplicate pending',{status:409}),'pazi-send-failed'],
    [()=>new Response('server error',{status:500}),'pazi-send-failed'],
    [()=>new Response(JSON.stringify({success:false,error:'004291 test-connection-key'}),{status:200}),'pazi-send-unconfirmed'],
    [()=>new Response(JSON.stringify({success:true}),{status:200}),'pazi-send-unconfirmed'],
    [()=>new Response('not json',{status:200}),'pazi-response-invalid'],
    [()=>{throw new Error('timeout with test-connection-key 004291');},'pazi-send-unavailable']
  ]){
    let calls=0;
    await assert.rejects(sendClientOtp({...args(both),fetchImpl:async(url)=>{calls++;assert.equal(url,'https://crm2.pazi.com.br/api/v1/uazapi/send-message');return make();}}),
      error=>error.message===expected);
    assert.equal(calls,1);
  }
});
