import test from 'node:test';
import assert from 'node:assert/strict';
import {parseKey,encrypt,decrypt,objectId,requireBudget,due,INTERVAL_MS} from '../scripts/backup-crypto.mjs';
const key=parseKey('ab'.repeat(32)),data=Buffer.from('%PDF-1.4 test');
test('encrypted objects cannot be read without key and reject tampering or wrong object name',()=>{
 const x=encrypt(key,'pdf/a',data);assert.ok(!x.includes(data));assert.deepEqual(decrypt(key,'pdf/a',x),data);
 assert.throws(()=>decrypt(key,'pdf/b',x));assert.throws(()=>decrypt(parseKey('cd'.repeat(32)),'pdf/a',x));
 x[x.length-1]^=1;assert.throws(()=>decrypt(key,'pdf/a',x));
 assert.notDeepEqual(encrypt(key,'pdf/a',data),encrypt(key,'pdf/a',data));assert.equal(objectId(key,data),objectId(key,data));
});
test('five day interval and fail-closed 100 MB bucket budget',()=>{
 const now=Date.parse('2026-12-11T12:00:00Z');
 assert.equal(due(new Date(now-INTERVAL_MS+24*60*60*1000).toISOString(),now),false);
 assert.equal(due(new Date(now-INTERVAL_MS).toISOString(),now),true);
 assert.throws(()=>requireBudget(95000000,6000000,100000000));assert.throws(()=>requireBudget(0,0,100000001));assert.doesNotThrow(()=>requireBudget(100,100,100000000));
});
