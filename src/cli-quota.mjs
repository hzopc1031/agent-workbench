// 各 CLI 的订阅额度查询：AGY/Grok 用官方 `usage` 子命令，Codex 用 ChatGPT 后端只读接口，
// 智谱复用 zcode CLI 本地授权凭据（解密后调监控接口），不需要单独的 API Key。
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createDecipheriv, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const FETCH_TIMEOUT = 25000;

const fetchJson = async (url, headers) => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error(body.msg || body.error || ('接口返回 ' + response.status));
  return body;
};

// agy usage --json：同组模型共享周池与 5 小时池，组名带出组内模型（只在每组第一条标注）。
const AGY_GROUP_ZH = {
  'Gemini Models': 'Gemini 模型（含 neon/carbon/hydrogen/编排器）',
  'Claude and GPT models': 'Claude/GPT 模型（含 opus/sonnet 5.5）'
};
export function parseAgyUsage(body) {
  return (body?.command?.data?.groups ?? []).flatMap(group => {
    const full = AGY_GROUP_ZH[group.name] ?? group.name;
    const colon = full.indexOf('（');
    const short = colon > 0 ? full.slice(0, colon) : full;
    return (group.buckets ?? []).map((bucket, index) => ({
      label: (index === 0 ? full : short) + (bucket.window === 'weekly' ? '·周额度' : '·5小时额度'),
      pool: group.name,
      remaining: typeof bucket.remaining_fraction === 'number' ? bucket.remaining_fraction * 100 : null,
      percent: Math.round((bucket.remaining_fraction ?? 0) * 100),
      resetAt: bucket.reset_time
    }));
  });
}

const epochZero = resetAt => !resetAt || /^1970-01-01T00:00/.test(resetAt);

export async function agyQuota(executable) {
  const text = await new Promise((resolve, reject) => {
    const child = spawn(executable, ['usage', '--json'], { windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('agy usage 查询超时')); }, FETCH_TIMEOUT);
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error('agy usage 退出码 ' + code + (out.trim() ? '：' + out.trim().slice(0, 200) : '')));
    });
  });
  let body;
  try { body = JSON.parse(text); }
  catch { throw new Error('agy usage 返回不是 JSON：' + text.trim().slice(0, 120)); }
  if (body.status !== 'SUCCESS') throw new Error(body.error || 'agy usage 查询失败');
  return { items: parseAgyUsage(body) };
}

export function parseGrokUsage(body) {
  if (body.status !== 'ok') throw new Error(body.error || 'grok usage 查询失败');
  return {
    plan: body.plan,
    items: [{ label: body.period === 'weekly' ? '周额度' : '额度', remaining: 100 - body.usedPercent,
      percent: Math.round(100 - body.usedPercent), resetAt: body.resetsAt }]
  };
}

export async function grokQuota(executable) {
  const text = await new Promise((resolve, reject) => {
    const child = spawn(executable, ['usage', '--json'], { windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('grok usage 查询超时')); }, FETCH_TIMEOUT);
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error('grok usage 退出码 ' + code + (out.trim() ? '：' + out.trim().slice(0, 200) : '')));
    });
  });
  return parseGrokUsage(JSON.parse(text));
}

export async function codexQuota(home = os.homedir()) {
  const auth = JSON.parse(await readFile(path.join(home, '.codex', 'auth.json'), 'utf8'));
  if (!auth?.tokens?.access_token || !auth?.tokens?.account_id) throw new Error('未找到 Codex 登录信息，请先在该卡片登录。');
  const body = await fetchJson('https://chatgpt.com/backend-api/wham/usage', {
    Authorization: 'Bearer ' + auth.tokens.access_token,
    'ChatGPT-Account-ID': auth.tokens.account_id,
    originator: 'Codex Desktop',
    'User-Agent': 'codex-usage-local/1.0'
  });
  const windows = [body.rate_limit?.primary_window, body.rate_limit?.secondary_window];
  const items = windows.filter(window => Number.isFinite(window?.used_percent)).map(window => ({
    label: window.limit_window_seconds === 604800 ? '周额度' : '额度',
    percent: 100 - window.used_percent,
    resetAt: window.reset_at ? new Date(window.reset_at * 1000).toISOString() : undefined
  }));
  return { plan: body.plan_type, items };
}

// 智谱额度条目按 nextResetTime 升序排，前面的短窗（5 小时）后面的周窗；TOKENS_LIMIT/OAuth 返回的 CREDIT_LIMIT 都收。
export function parseZcodeQuota(body) {
  const limits = (body.data?.limits ?? [])
    .filter(limit => typeof limit.percentage === 'number' && limit.type !== 'TIME_LIMIT')
    .sort((a, b) => (a.nextResetTime ?? 0) - (b.nextResetTime ?? 0));
  const labels = limits.length > 1 ? ['5小时额度', '周额度'] : ['额度'];
  return {
    level: body.data?.level,
    items: limits.map((limit, index) => ({
      label: labels[index],
      percent: 100 - limit.percentage,
      resetAt: limit.nextResetTime ? new Date(limit.nextResetTime).toISOString() : undefined
    }))
  };
}

// zcode 的凭据密文格式：enc:v2:os:<key指纹hex>:<iv b64url>.<tag b64url>.<密文 b64url>，AES-256-GCM。
export function decryptZcodeValue(key, value) {
  const body = value.slice('enc:v2:os:'.length);
  const [ivPart, tagPart, ctPart] = body.slice(body.indexOf(':') + 1).split('.');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ctPart, 'base64url')), decipher.final()]).toString('utf8');
}

const readZcodeKeyringKey = credentialsFile => new Promise((resolve, reject) => {
  const script = fileURLToPath(new URL('zcode-keyring.ps1', import.meta.url));
  const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, credentialsFile], { windowsHide: true });
  let out = '';
  const timer = setTimeout(() => { child.kill(); reject(new Error('读取 zcode 密钥超时')); }, 15000);
  child.stdout.on('data', chunk => { out += chunk; });
  child.on('error', error => { clearTimeout(timer); reject(error); });
  child.on('close', code => {
    clearTimeout(timer);
    const secret = out.trim();
    const key = Buffer.from(secret, 'base64url');
    if (code === 0 && key.length === 32) resolve(key);
    else reject(new Error('未找到 zcode 的本机加密密钥（退出码 ' + code + '），请确认已在 zcode 登录。'));
  });
});

export async function fetchZcodeQuota(key, accessToken) {
  const token = decryptZcodeValue(key, accessToken);
  const body = await fetchJson('https://open.bigmodel.cn/api/monitor/usage/quota/limit', { Authorization: 'Bearer ' + token });
  return parseZcodeQuota(body);
}

export async function zcodeQuota({ credentialsFile = path.join(os.homedir(), '.zcode', 'v2', 'credentials.json') } = {}) {
  let creds;
  try { creds = JSON.parse(await readFile(credentialsFile, 'utf8')); }
  catch { throw new Error('未找到 zcode 登录凭据，请先在智谱卡片完成网页登录。'); }
  if (!creds['oauth:bigmodel:access_token']) throw new Error('zcode 尚未完成智谱网页登录，请先在该卡片登录。');
  const key = await readZcodeKeyringKey(credentialsFile);
  return fetchZcodeQuota(key, creds['oauth:bigmodel:access_token']);
}

export async function cliQuota(cli, executable) {
  const quota = cli === 'agy' ? await agyQuota(executable ?? '')
    : cli === 'codex' ? await codexQuota()
    : cli === 'grok' ? await grokQuota(executable ?? '')
    : await zcodeQuota();
  return { cli, fetchedAt: new Date().toISOString(), ...quota,
    items: quota.items.map(item => epochZero(item.resetAt) ? { ...item, resetAt: undefined } : item) };
}
