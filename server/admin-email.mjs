import {randomBytes,randomInt,createHmac,timingSafeEqual} from 'node:crypto';
export function emailReady(env) {
 return env('ADMIN_EMAIL_SECRET').length>=32 && !!env('ADMIN_RESEND_API_KEY') && /^[^\s<>@]+@[^\s<>@]+$/.test(env('ADMIN_EMAIL_FROM'));
}
export function emailDigest(env,value) {
 return createHmac('sha256',env('ADMIN_EMAIL_SECRET')).update(value).digest('hex');
}
export const challengeId=()=>randomBytes(32).toString('hex');
export const emailCode=()=>String(randomInt(0,100000000)).padStart(8,'0');
export function codeMatches(env,id,purpose,code,stored) {
 if(typeof code!=='string'||!/^\d{8}$/.test(code)||!(/^[a-f0-9]{64}$/).test(stored||''))return false;
 return timingSafeEqual(Buffer.from(emailDigest(env,purpose+':'+id+':'+code),'hex'),Buffer.from(stored,'hex'));
}
export async function sendAdminCode(env,email,code,purpose,fetcher=fetch) {
 if(!emailReady(env))throw Error('admin-email-unconfigured');
 const subject=purpose==='login'?'Duplar | Código de acesso':'Duplar | Recuperação de senha';
 const result=await fetcher('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env('ADMIN_RESEND_API_KEY'),'Content-Type':'application/json'},body:JSON.stringify({from:'Duplar Móveis <'+env('ADMIN_EMAIL_FROM')+'>',to:[email],subject,text:'Seu código é '+code+'. Válido por 10 minutos e para uso único. Não compartilhe. Se você não solicitou, ignore esta mensagem.'}),signal:AbortSignal.timeout(8000)});
 if(!result.ok)throw Error('admin-email-delivery-failed');
 const data=await result.json();
 if(!data.id)throw Error('admin-email-delivery-failed');
}
