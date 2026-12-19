"use strict";

const { localizedError } = require("./i18n.cjs");

async function apiCall(endpoint, body, options) {
  const url = 'api/agent-bridge/' + endpoint.replace(/^\/+/, '');
  const baseHeaders = body === undefined ? {} : { 'content-type': 'application/json' };
  const extraHeaders = options?.headers && typeof options.headers === 'object' ? options.headers : {};
  const init = {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: { ...baseHeaders, ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(options?.signal ? { signal: options.signal } : {}),
  };
  const res = await fetch(url, init);
  let data = null;
  try {
    data = await res.json();
  } catch {
    throw localizedError('api.invalidResponse', { status: res.status });
  }
  if (!res.ok || !data?.ok) {
    if (data?.errorKey) throw localizedError(data.errorKey, data.errorParams);
    if (data?.error) throw new Error(data.error);
    throw localizedError('api.requestFailed', { status: res.status });
  }
  return data;
}

function splitProxyAndExtraEnv(envObj) {
  const env = envObj && typeof envObj === 'object' ? envObj : {};
  const proxyUrl = env.HTTPS_PROXY || env.HTTP_PROXY || '';
  const extraLines = [];
  for (const [k, v] of Object.entries(env)) {
    if (k === 'HTTP_PROXY' || k === 'HTTPS_PROXY' || k === 'NO_PROXY') continue;
    extraLines.push(k + '=' + v);
  }
  return {
    proxyUrl,
    noProxy: env.NO_PROXY || '',
    extraEnvText: extraLines.join('\n'),
  };
}

function mergeProxyAndExtraEnv(proxyUrl, noProxy, extraEnvText) {
  const out = {};
  for (const line of String(extraEnvText || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim();
    if (k && v) out[k] = v;
  }
  const p = String(proxyUrl || '').trim();
  if (p) {
    out.HTTP_PROXY = p;
    out.HTTPS_PROXY = p;
    out.NO_PROXY = String(noProxy || '').trim() || 'localhost,127.0.0.1,::1';
  }
  return out;
}

async function copyToClipboard(text) {
  const { writeClipboard } = require('@deepseek-ai/dsh-client-ui-primitives');
  const ok = await writeClipboard(text);
  if (!ok) throw localizedError('common.copyFailed');
  return true;
}

function buildPosixCrumbs(posixPath) {
  const clean = String(posixPath || '/').trim() || '/';
  if (clean === '/') return [{ name: '/', path: '/' }];
  const parts = clean.split('/').filter(Boolean);
  const crumbs = [{ name: '/', path: '/' }];
  let acc = '';
  for (const seg of parts) {
    acc += '/' + seg;
    crumbs.push({ name: seg, path: acc });
  }
  return crumbs;
}

function basenameOfPath(p) {
  if (!p) return '';
  const trimmed = String(p).replace(/[\\/]+$/, '');
  if (!trimmed) return p;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

const LOCAL_VIRTUAL_ROOT = '__DRIVES__';

function isDirectoryPickerUnavailableError(err) {
  const msg = String(err?.message || err || '');
  return /directory-picker\/unavailable|needs the browse capability|serves\s+["']?native["']?/i.test(msg);
}

module.exports = {
  apiCall,
  splitProxyAndExtraEnv,
  mergeProxyAndExtraEnv,
  copyToClipboard,
  buildPosixCrumbs,
  basenameOfPath,
  LOCAL_VIRTUAL_ROOT,
  isDirectoryPickerUnavailableError,
};
