/**
 * Inbofy — Cloudflare Worker Backend + Static Assets
 * Handles secure server-side bKash PGW v1.2.0-beta Checkout API calls.
 * All merchant credentials are stored strictly as encrypted Cloudflare Worker Secrets.
 */

const BKASH_DEFAULT_BASE_URL = 'https://checkout.pay.bka.sh/v1.2.0-beta';

const PRO_PLANS_BDT = Object.freeze({
  monthly: {
    id: 'monthly',
    amount: '99',
    currency: 'BDT',
    label: 'Inbofy Pro · Monthly',
  },
  yearly: {
    id: 'yearly',
    amount: '799',
    currency: 'BDT',
    label: 'Inbofy Pro · Yearly',
  },
});

// In-isolate token cache (auto-refreshes before expiry)
let cachedToken = null;
let cachedTokenExpiresAt = 0;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function getBkashBaseUrl(env) {
  return (env.BKASH_BASE_URL || BKASH_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function hasBkashSecrets(env) {
  return Boolean(
    env.BKASH_USERNAME &&
    env.BKASH_PASSWORD &&
    env.BKASH_APP_KEY &&
    env.BKASH_APP_SECRET,
  );
}

async function fetchWithTimeout(url, options, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getBkashToken(env, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedToken && now < cachedTokenExpiresAt) {
    return cachedToken;
  }

  const baseUrl = getBkashBaseUrl(env);
  const res = await fetchWithTimeout(
    `${baseUrl}/checkout/token/grant`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        username: env.BKASH_USERNAME,
        password: env.BKASH_PASSWORD,
      },
      body: JSON.stringify({
        app_key: env.BKASH_APP_KEY,
        app_secret: env.BKASH_APP_SECRET,
      }),
    },
    18000,
  );

  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 300) };
  }

  if (!res.ok || !data.id_token) {
    console.error(
      JSON.stringify({
        event: 'bkash_token_grant_failed',
        status: res.status,
        bkashStatus: data.status || data.statusCode || data.errorCode || null,
        message: data.msg || data.statusMessage || data.errorMessage || 'Token grant failed',
      }),
    );
    const err = new Error(
      data.msg || data.statusMessage || data.errorMessage || `bKash authentication failed (HTTP ${res.status})`,
    );
    err.httpStatus = res.status >= 400 && res.status < 600 ? res.status : 502;
    err.bkashCode = data.statusCode || data.errorCode || null;
    throw err;
  }

  const ttlSec = Number(data.expires_in) || 3600;
  cachedToken = data.id_token;
  cachedTokenExpiresAt = now + Math.max(60, ttlSec - 120) * 1000;
  return cachedToken;
}

function generateInvoiceNumber() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const stamp = Date.now().toString(36).toUpperCase();
  return `INB${stamp}${hex}`.slice(0, 24);
}

async function handleCreatePayment(request, env) {
  if (!hasBkashSecrets(env)) {
    return jsonResponse({ ok: false, error: 'bKash gateway is not configured on this server.' }, 503);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }

  const billing = body.billing === 'monthly' ? 'monthly' : 'yearly';
  const plan = PRO_PLANS_BDT[billing];
  const merchantInvoiceNumber = generateInvoiceNumber();

  let idToken;
  try {
    idToken = await getBkashToken(env);
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message, code: err.bkashCode || 'AUTH_FAILED' },
      err.httpStatus || 502,
    );
  }

  const baseUrl = getBkashBaseUrl(env);
  const callCreate = async (token) => {
    const res = await fetchWithTimeout(
      `${baseUrl}/checkout/payment/create`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: token,
          'X-APP-Key': env.BKASH_APP_KEY,
        },
        body: JSON.stringify({
          amount: plan.amount,
          currency: plan.currency,
          intent: 'sale',
          merchantInvoiceNumber,
        }),
      },
      22000,
    );
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text.slice(0, 300) };
    }
    return { res, data };
  };

  let { res, data } = await callCreate(idToken);
  if (res.status === 401) {
    try {
      idToken = await getBkashToken(env, true);
      ({ res, data } = await callCreate(idToken));
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message, code: err.bkashCode || 'AUTH_FAILED' }, 502);
    }
  }

  if (!res.ok || !data.paymentID) {
    console.error(
      JSON.stringify({
        event: 'bkash_create_failed',
        status: res.status,
        billing,
        code: data.errorCode || data.statusCode || null,
        message: data.errorMessage || data.statusMessage || data.message || 'Create payment failed',
      }),
    );
    return jsonResponse(
      {
        ok: false,
        error: data.errorMessage || data.statusMessage || data.message || 'Could not start bKash payment.',
        code: data.errorCode || data.statusCode || `HTTP_${res.status}`,
      },
      res.status >= 400 && res.status < 600 ? res.status : 502,
    );
  }

  console.log(
    JSON.stringify({
      event: 'bkash_create_success',
      billing,
      amount: plan.amount,
      invoice: merchantInvoiceNumber,
      paymentID: data.paymentID,
    }),
  );

  return jsonResponse({
    ok: true,
    billing,
    data,
  });
}

async function queryBkashPayment(paymentID, env, token) {
  const baseUrl = getBkashBaseUrl(env);
  const res = await fetchWithTimeout(
    `${baseUrl}/checkout/payment/query/${encodeURIComponent(paymentID)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: token,
        'X-APP-Key': env.BKASH_APP_KEY,
      },
    },
    18000,
  );
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }
  return { res, data };
}

async function handleExecutePayment(request, env) {
  if (!hasBkashSecrets(env)) {
    return jsonResponse({ ok: false, error: 'bKash gateway is not configured on this server.' }, 503);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }

  const paymentID = String(body.paymentID || '').trim();
  if (!/^[A-Za-z0-9_-]{6,96}$/.test(paymentID)) {
    return jsonResponse({ ok: false, error: 'Invalid paymentID.' }, 400);
  }

  let idToken;
  try {
    idToken = await getBkashToken(env);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message, code: err.bkashCode || 'AUTH_FAILED' }, 502);
  }

  const baseUrl = getBkashBaseUrl(env);
  let data = {};
  let resStatus = 200;

  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/checkout/payment/execute/${encodeURIComponent(paymentID)}`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: idToken,
          'X-APP-Key': env.BKASH_APP_KEY,
        },
      },
      26000,
    );
    resStatus = res.status;
    const text = await res.text();
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
  } catch {
    // Official bKash PGW guideline: query payment if execute times out
    try {
      const queried = await queryBkashPayment(paymentID, env, idToken);
      resStatus = queried.res.status;
      data = queried.data;
    } catch {
      return jsonResponse({ ok: false, error: 'bKash payment verification timed out. Please retry.' }, 504);
    }
  }

  const completed =
    Boolean(data && data.paymentID) &&
    (Boolean(data.trxID) || String(data.transactionStatus || '').toLowerCase() === 'completed');

  if (!completed) {
    console.error(
      JSON.stringify({
        event: 'bkash_execute_failed',
        status: resStatus,
        paymentID,
        code: data.errorCode || data.statusCode || null,
        message: data.errorMessage || data.statusMessage || 'Payment execution failed',
      }),
    );
    return jsonResponse(
      {
        ok: false,
        error: data.errorMessage || data.statusMessage || 'bKash payment could not be completed.',
        code: data.errorCode || data.statusCode || 'EXECUTE_FAILED',
        data,
      },
      resStatus >= 400 && resStatus < 600 ? resStatus : 400,
    );
  }

  console.log(
    JSON.stringify({
      event: 'bkash_execute_success',
      paymentID: data.paymentID,
      trxID: data.trxID || null,
      amount: data.amount || null,
      currency: data.currency || 'BDT',
    }),
  );

  return jsonResponse({
    ok: true,
    data,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/bkash/status' && request.method === 'GET') {
      return jsonResponse({
        ok: true,
        configured: hasBkashSecrets(env),
        gateway: 'bKash PGW v1.2.0-beta',
        currency: 'BDT',
        plans: {
          monthly: Number(PRO_PLANS_BDT.monthly.amount),
          yearly: Number(PRO_PLANS_BDT.yearly.amount),
        },
      });
    }

    if (url.pathname === '/api/bkash/create' && request.method === 'POST') {
      return handleCreatePayment(request, env);
    }

    if (url.pathname === '/api/bkash/execute' && request.method === 'POST') {
      return handleExecutePayment(request, env);
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse({ ok: false, error: 'Not found' }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
