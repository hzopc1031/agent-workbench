import { readFile } from 'node:fs/promises';

const base = process.env.AGENT_WORKBENCH_ORIGIN || 'http://127.0.0.1:8787/agents';
const [action, first, second] = process.argv.slice(2);
try {
  let input, endpoint;
  if (action === 'submit' && first) {
    input = JSON.parse((await readFile(first, 'utf8')).replace(/^\uFEFF/, ''));
    endpoint = '/api/reports';
  } else if (action === 'answer' && first && second) {
    input = { agent: first, eventId: second };
    endpoint = '/api/reports/answer/read';
  } else {
    throw new Error('用法：node scripts/report.mjs submit <JSON 文件>，或 answer <agent> <eventId>');
  }
  const response = await fetch(base + endpoint, {
    method: 'POST', headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json', 'X-Agent-Workbench-Local': '1' },
    body: JSON.stringify(input), signal: AbortSignal.timeout(5000)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '请求失败');
  process.stdout.write(JSON.stringify(action === 'submit' ? { id: result.id, receivedAt: result.received_at } : result) + '\n');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
