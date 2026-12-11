// Private, opt-in production backup. Never print payloads or credentials.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {getStore} from '@netlify/blobs';
import {S3Client,ListObjectsV2Command,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {parseKey,sha256,objectId,encrypt,decrypt,due,requireBudget} from './backup-crypto.mjs';
const e=process.env;
const need=k=>{if(!e[k])throw Error('Missing configuration: '+k);return e[k];};
if(e.DUPLAR_BACKUP_ENABLED!=='true'){console.log('Backup disabled; no network writes');process.exit(0);}
const key=parseKey(need('DUPLAR_BACKUP_KEY'));
const limit=Number(need('DUPLAR_BACKUP_MAX_BYTES'));
requireBudget(0,0,limit);
const environment=need('DUPLAR_BACKUP_ENV');
if(!['develop','production'].includes(environment))throw Error('Invalid backup environment');
const bucket='duplar-backups', prefix=environment+'/';
const endpoint=need('R2_ENDPOINT');
if(!/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint))throw Error('Unexpected R2 endpoint');
const s3=new S3Client({region:'auto',endpoint,credentials:{accessKeyId:need('R2_ACCESS_KEY_ID'),secretAccessKey:need('R2_SECRET_ACCESS_KEY')}});
async function listAll(){
 let token;const items=[];
 do{const r=await s3.send(new ListObjectsV2Command({Bucket:bucket,ContinuationToken:token}));items.push(...(r.Contents||[]));token=r.NextContinuationToken;}while(token);
 return items;
}
async function get(name){const r=await s3.send(new GetObjectCommand({Bucket:bucket,Key:name}));return Buffer.from(await r.Body.transformToByteArray());}
const dir=mkdtempSync(join(tmpdir(),'duplar-backup-'));
let db;
try{
 const items=await listAll(),existing=new Map(items.map(x=>[x.Key,Number(x.Size)]));
 const manifests=items.filter(x=>x.Key.startsWith(prefix+'manifests/')&&x.Key.endsWith('.enc')).sort((a,b)=>b.Key.localeCompare(a.Key));
 if(manifests.length){
  const last=JSON.parse(decrypt(key,manifests[0].Key,await get(manifests[0].Key)).toString());
  if(!due(last.createdAt)&&e.DUPLAR_BACKUP_FORCE!=='true'){console.log('Latest verified snapshot less than five days old; skipped');process.exitCode=0;}
  else await snapshot();
 }else await snapshot();
 async function snapshot(){
  const storage=items.reduce((sum,x)=>sum+Number(x.Size),0);
  requireBudget(storage,0,limit);
  const dbUrl=need('DUPLAR_BACKUP_DATABASE_URL'); // direct connection, not pooled
  db=new pg.Client({connectionString:dbUrl,connectionTimeoutMillis:10000});await db.connect();
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snap=(await db.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
  const docs=(await db.query('SELECT id,storage_key FROM portal_documents ORDER BY id')).rows;
  const stamp=new Date().toISOString().replace(/[:.]/g,'-'),manifestKey=prefix+'manifests/'+stamp+'.enc';
  const dumpKey=prefix+'database/'+stamp+'.enc';
  // pg_dump 18 is compatible with the current Neon PostgreSQL 18 project.
  const dump=execFileSync('docker',['run','--rm','--network','host','-e','PGDATABASE','postgres:18','pg_dump','--format=custom','--no-owner','--no-privileges','--snapshot='+snap],{env:{...e,PGDATABASE:dbUrl},maxBuffer:limit,stdio:['ignore','pipe','pipe'],timeout:300000});
  await db.query('COMMIT');await db.end();db=null;
  const pending=new Map([[dumpKey,encrypt(key,dumpKey,dump)]]);
  const store=getStore({name:environment==='production'?'duplar-private-production':'duplar-private-develop',siteID:need('NETLIFY_SITE_ID'),token:need('NETLIFY_BLOBS_TOKEN'),consistency:'strong'});
  const files=[];
  let planned=pending.get(dumpKey).length;
  for(const d of docs){
   const raw=await store.get(d.storage_key,{type:'arrayBuffer'});
   if(!raw)throw Error('Referenced document missing; no complete snapshot');
   const data=Buffer.from(raw),name=prefix+'pdf/'+objectId(key,data)+'.enc';
   if(data.length>4*1024*1024||!data.subarray(0,5).equals(Buffer.from('%PDF-')))throw Error('Invalid document');
   if(!existing.has(name)&&!pending.has(name)){const encrypted=encrypt(key,name,data);planned+=encrypted.length;requireBudget(storage,planned,limit);pending.set(name,encrypted);}
   files.push({documentId:d.id,storageKey:d.storage_key,object:name,sha256:sha256(data),bytes:data.length});
  }
  const manifest={version:1,environment,createdAt:new Date().toISOString(),database:{object:dumpKey,sha256:sha256(dump)},files};
  const encryptedManifest=encrypt(key,manifestKey,Buffer.from(JSON.stringify(manifest)));
  requireBudget(storage,planned+encryptedManifest.length,limit);
  // Validate a real restore into an isolated, ephemeral PostgreSQL container BEFORE publishing manifest.
  writeFileSync(join(dir,'db.dump'),dump,{mode:0o600});
  const container='duplar-restore-'+randomUUID();
  const run=(args,options={})=>execFileSync('docker',args,{stdio:['ignore','pipe','pipe'],...options});
  try{
   run(['run','-d','--name',container,'--network','none','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:18']);
   let ready=false;
   for(let i=0;i<30;i++){try{run(['exec',container,'pg_isready','-U','postgres']);ready=true;break;}catch{await new Promise(r=>setTimeout(r,1000));}}
   if(!ready)throw Error('Isolated restore database unavailable');
   run(['cp',join(dir,'db.dump'),container+':/tmp/db.dump']);
   run(['exec',container,'createdb','-U','postgres','duplar_restore']);
   run(['exec',container,'pg_restore','-U','postgres','--exit-on-error','--no-owner','--no-privileges','-d','duplar_restore','/tmp/db.dump']);
   const restored=run(['exec',container,'psql','-U','postgres','-d','duplar_restore','-Atc','SELECT count(*) FROM portal_documents']).toString().trim();
   if(Number(restored)!==files.length)throw Error('Restored document count mismatch');
  }finally{try{run(['rm','-f',container]);}catch{}}
  for(const [name,body] of pending){await s3.send(new PutObjectCommand({Bucket:bucket,Key:name,Body:body,ContentType:'application/octet-stream'}));}
  // Verify encrypted objects by downloading them; only then publish the manifest.
  if(sha256(decrypt(key,dumpKey,await get(dumpKey)))!==manifest.database.sha256)throw Error('Database verification failed');
  const verified=new Set();
  for(const file of files){if(verified.has(file.object))continue;if(sha256(decrypt(key,file.object,await get(file.object)))!==file.sha256)throw Error('PDF verification failed');verified.add(file.object);}
  await s3.send(new PutObjectCommand({Bucket:bucket,Key:manifestKey,Body:encryptedManifest,ContentType:'application/octet-stream'}));
  if(!decrypt(key,manifestKey,await get(manifestKey)).equals(Buffer.from(JSON.stringify(manifest))))throw Error('Manifest verification failed');
  console.log('Verified encrypted backup and isolated SQL restore; documents:',files.length,'; new encrypted bytes:',planned+encryptedManifest.length);
 }
}catch{console.error('Backup failed; inspect configuration, budget or provider availability. Previous snapshots preserved.');process.exitCode=1;}
finally{if(db)await db.end().catch(()=>{});rmSync(dir,{recursive:true,force:true});}
