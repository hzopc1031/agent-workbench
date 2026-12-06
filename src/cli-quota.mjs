// 各 CLI 的订阅额度查询：AGY 用官方 `usage` 子命令，Codex 用 ChatGPT 后端只读接口，智谱用监控接口。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const FETCH_TIMEOUT = 25000;

const fetchJson = async (url, headers) => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error(body.msg || body.error || ('接口返回 ' + response.status));
  return body;
};

// 输出行形如 `Gemini Models\tWeekly Limit Remaining\t92%\t2026-12-12T23:00:26Z`，用完的行重置时间是 1970 纪元。
export function parseAgyUsage(text) {
  return text.split(/\r?\n/).filter(line => line.includes('\t')).map(line => {
    const [model, window, percent, reset] = line.split('\t');
    return { label: model + '·' + String(window).replace(' Limit Remaining', ''), percent: parseInt(percent, 10), resetAt: reset };
  }).filter(item => Number.isFinite(item.percent));
}

const epochZero = resetAt => !resetAt || /^1970-01-01T00:00/.test(resetAt);

export async function agyQuota(executable) {
  const text = await new Promise((resolve, reject) => {
    const child = spawn(executable, ['usage'], { windowsHide: true });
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
  return { items: parseAgyUsage(text) };
}

export function parseGrokUsage(body) {
  if (body.status !== 'ok') throw new Error(body.error || 'grok usage 查询失败');
  return {
    plan: body.plan,
    items: [{ label: body.period === 'weekly' ? '周额度' : '额度', percent: Math.round(100 - body.usedPercent), resetAt: body.resetsAt }]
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
  const window = body.rate_limit?.primary_window;
  const items = window ? [{
    label: window.limit_window_seconds === 604800 ? '周额度' : '额度',
    percent: 100 - window.used_percent,
    resetAt: window.reset_at ? new Date(window.reset_at * 1000).toISOString() : undefined
  }] : [];
  return { plan: body.plan_type, items };
}

// 智谱返回的 TOKENS_LIMIT 按 nextResetTime 升序即 5 小时窗在前、周窗在后。
export function parseZcodeQuota(body) {
  const limits = (body.data?.limits ?? []).filter(limit => limit.type === 'TOKENS_LIMIT')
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

export async function zcodeQuota(keyFile) {
  let apiKey = '';
  try { apiKey = JSON.parse(await readFile(keyFile, 'utf8')).apiKey ?? ''; } catch { /* 首次使用还没存过 key */ }
  if (!apiKey) throw new Error('尚未配置智谱 API Key');
  const call = auth => fetchJson('https://open.bigmodel.cn/api/monitor/usage/quota/limit', { Authorization: auth });
  let body;
  try { body = await call(apiKey); }
  catch (error) {
    if (!/401|403|未登录|认证/.test(error.message)) throw error;
    body = await call('Bearer ' + apiKey);
  }
  return parseZcodeQuota(body);
}

export async function saveZcodeKey(keyFile, apiKey) {
  await mkdir(path.dirname(keyFile), { recursive: true });
  await writeFile(keyFile, JSON.stringify({ apiKey }, null, 2));
}

export async function cliQuota(cli, executable, keyFile) {
  const quota = cli === 'agy' ? await agyQuota(executable ?? '')
    : cli === 'codex' ? await codexQuota()
    : cli === 'grok' ? await grokQuota(executable ?? '')
    : await zcodeQuota(keyFile);
  return { cli, fetchedAt: new Date().toISOString(), ...quota,
    items: quota.items.map(item => epochZero(item.resetAt) ? { ...item, resetAt: undefined } : item) };
}
