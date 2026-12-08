import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('netlify/functions/duplar-portal.mjs', 'utf8');
const request = source.slice(source.indexOf('async function requestCode('), source.indexOf('async function verifyCode('));
const verify = source.slice(source.indexOf('async function verifyCode('), source.indexOf('async function logout('));
const order = (body, ...parts) => {
  let last = -1;
  for (const part of parts) {
    const at = body.indexOf(part, last + 1);
    assert.ok(at > last, 'Missing/out of order: ' + part);
    last = at;
  }
};

test('OTP request locks IP then phone and commits quota and invalidation before provider call', () => {
  assert.match(source, /async function lockOtpPhone[\s\S]*?pg_advisory_xact_lock\(1146441802, hashtext/);
  order(request, 'BEGIN ISOLATION LEVEL READ COMMITTED', 'pg_advisory_xact_lock(1146441801', 'await lockOtpPhone', 'SELECT (SELECT count(*)', 'INSERT INTO portal_otp_requests', 'UPDATE portal_otps SET used_at', 'INSERT INTO portal_otps', "await client.query('COMMIT')", 'client.release()', 'await sendClientOtp');
  assert.match(request, /phone_total\) >= 3 \|\| Number\(limits.rows\[0\].ip_total\) >= 12/);
  assert.match(request, /WHERE phone = \$1 AND used_at IS NULL/);
  assert.match(request, /DELETE FROM portal_otps WHERE id = \$1/);
  assert.match(request, /ROLLBACK/);
});

test('verification uses same phone lock and checks latest OTP without fallback', () => {
  order(verify, 'BEGIN ISOLATION LEVEL READ COMMITTED', 'await lockOtpPhone', 'ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE', 'attempt.used_at || !attempt.unexpired || attempt.attempts >= 5', 'UPDATE portal_otps SET attempts', 'UPDATE portal_otps SET used_at', 'INSERT INTO portal_sessions');
  assert.match(verify, /FROM portal_otps WHERE phone = \$1 ORDER BY/);
  assert.match(verify, /expires_at > statement_timestamp\(\) AS unexpired/);
});
