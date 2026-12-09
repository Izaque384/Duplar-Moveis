// OTP delivery only. Neither the browser nor the CRM decides who may authenticate.
const PAZI_ENDPOINT = 'https://crm2.pazi.com.br/api/v1/uazapi/send-message';
const PAZI_PROVIDER = 'pazi';
const META_PROVIDER = 'meta';

export function otpProviderStatus(env) {
  const selected = (env('PORTAL_OTP_PROVIDER') || META_PROVIDER).trim().toLowerCase();
  const provider = [META_PROVIDER, PAZI_PROVIDER].includes(selected) ? selected : 'invalid';
  const template = env('META_AUTH_TEMPLATE') || 'duplar_codigo_acesso';
  const graphVersion = env('META_GRAPH_VERSION') || 'v27.0';
  const checks = {
    metaToken: Boolean(env('META_WHATSAPP_TOKEN').trim()),
    phoneNumberId: /^[0-9]{5,25}$/.test(env('META_PHONE_NUMBER_ID')),
    metaTemplate: /^[a-z0-9_]{1,512}$/.test(template),
    metaGraphVersion: /^v[0-9]{1,2}\.[0-9]$/.test(graphVersion),
    paziConnectionKey: Boolean(env('PAZI_CONNECTION_API_KEY').trim())
  };
  const providerReady = provider === PAZI_PROVIDER ? checks.paziConnectionKey :
    provider === META_PROVIDER && checks.metaToken && checks.phoneNumberId && checks.metaTemplate && checks.metaGraphVersion;
  return { provider, checks, providerReady, templateName: provider === META_PROVIDER
    ? (checks.metaTemplate ? template : 'Nome inválido') : null };
}

// Never log provider bodies, OTPs or credentials. A failed/ambiguous send
// is not automatically retried and never falls back to a second provider.
export async function sendClientOtp({env, phone, code, requestId, fetchImpl = globalThis.fetch}) {
  const status = otpProviderStatus(env);
  if (!status.providerReady) throw new Error('otp-provider-not-configured');
  if (!/^55[0-9]{10,11}$/.test(phone) || !/^[0-9]{6}$/.test(code) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId))
    throw new Error('otp-send-invalid');
  let url, headers, payload;
  if (status.provider === PAZI_PROVIDER) {
    url = PAZI_ENDPOINT;
    headers = {
      Authorization: 'Bearer ' + env('PAZI_CONNECTION_API_KEY').trim(),
      'Content-Type': 'application/json',
      'Idempotency-Key': requestId
    };
    payload = {
      to: phone,
      text: 'Duplar Móveis | Área do cliente\n\nSeu código de acesso é: ' + code +
        '\n\nVálido por 5 minutos. Não compartilhe este código. Se você não solicitou, ignore esta mensagem.'
    };
  } else {
    const version = env('META_GRAPH_VERSION') || 'v27.0';
    url = 'https://graph.facebook.com/' + version + '/' + encodeURIComponent(env('META_PHONE_NUMBER_ID')) + '/messages';
    headers = { Authorization: 'Bearer ' + env('META_WHATSAPP_TOKEN').trim(), 'Content-Type': 'application/json' };
    payload = {
      messaging_product: 'whatsapp', to: phone, type: 'template',
      template: {
        name: status.templateName, language: { code: 'pt_BR' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] }
        ]
      }
    };
  }
  let result;
  try {
    result = await fetchImpl(url, {
      method: 'POST', headers, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000), redirect: 'error'
    });
  } catch {
    throw new Error(status.provider + '-send-unavailable');
  }
  if (!result.ok) {
    if (result.status === 429) throw new Error(status.provider + '-rate-limited');
    throw new Error(status.provider + '-send-failed');
  }
  if (status.provider === PAZI_PROVIDER) {
    let body;
    try { body = await result.json(); } catch { throw new Error('pazi-response-invalid'); }
    if (body?.success !== true || typeof body.message_id !== 'string' || !body.message_id.trim())
      throw new Error('pazi-send-unconfirmed');
  }
  // HTTP acceptance is not a delivery receipt. Never return raw provider data.
}
