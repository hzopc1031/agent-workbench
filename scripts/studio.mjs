import { readFileSync } from 'node:fs';

const base = process.env.AGENT_WORKBENCH_ORIGIN || 'http://127.0.0.1:8787/agents';
const { origin } = new URL(base);
const [action = 'contract', ...args] = process.argv.slice(2);
async function request(path, payload) {
  const options = payload ? {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  } : {};
  const timeout = !payload ? 15000 : payload.cli === 'dsh' ? 255000 : 315000;
  const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(timeout) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '工作台请求失败');
  return result;
}

try {
  if (!['contract', 'create'].includes(action)) throw new Error('用法：node scripts/studio.mjs contract | create <描述>');
  const contract = await request('/api/studio/contract');
  let result = contract;
  if (action === 'create') {
    const prompt = (args.length === 1 && args[0] === '-' ? readFileSync(0, 'utf8') : args.join(' ')).trim();
    if (!prompt) throw new Error('请提供 Agent 或工作流描述。');
    result = await request('/api/studio/egg', { prompt, cli: contract.egg.cli });
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.name === 'TimeoutError' ? '请求超时，请先在工作室查找对应项目。' : error.message);
  process.exitCode = 1;
}
