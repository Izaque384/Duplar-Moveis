import {createCipheriv,createDecipheriv,randomBytes,createHash,createHmac} from 'node:crypto';
const magic=Buffer.from('DUPLAR1');
export function parseKey(value){if(!/^[a-f0-9]{64}$/i.test(value||''))throw Error('Invalid backup encryption key');return Buffer.from(value,'hex');}
export function sha256(data){return createHash('sha256').update(data).digest('hex');}
export function objectId(key,data){return createHmac('sha256',key).update('pdf:').update(data).digest('hex');}
export function encrypt(key,objectKey,data){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 cipher.setAAD(Buffer.from(objectKey));
 const payload=Buffer.concat([cipher.update(data),cipher.final()]);
 return Buffer.concat([magic,iv,cipher.getAuthTag(),payload]);
}
export function decrypt(key,objectKey,data){
 if(data.length<35||!data.subarray(0,7).equals(magic))throw Error('Invalid backup envelope');
 const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(7,19));
 cipher.setAAD(Buffer.from(objectKey));cipher.setAuthTag(data.subarray(19,35));
 return Buffer.concat([cipher.update(data.subarray(35)),cipher.final()]);
}
export const INTERVAL_MS=5*24*60*60*1000;
// Count UTC calendar days, not seconds, so a few minutes of CI delay do not turn 5 days into 6.
export function due(latest,now=Date.now()){
 if(!latest)return true;
 const last=Date.parse(latest);if(!Number.isFinite(last)||last>now)throw Error('Invalid snapshot timestamp');
 const day=24*60*60*1000;
 return Math.floor(now/day)-Math.floor(last/day)>=5;
}
export function requireBudget(existing,extra,limit){
 if(!Number.isSafeInteger(limit)||limit<=0||limit>100000000||existing+extra>limit)throw Error('Backup budget exceeded; previous snapshots preserved');
}
