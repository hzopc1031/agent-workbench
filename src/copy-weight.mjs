// 稿件计权：栏目登记里配了 weightModule 的才检查。投递插件和文案检查共用这一份。
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const policyFile = fileURLToPath(new URL('../.local/maitian-columns.json', import.meta.url));
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

export async function columnCopyWeight(workflowId, content, policies) {
  if (!workflowId) return null;
  let policy;
  try { policy = (policies ?? read(policyFile))[workflowId]; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!policy?.weightModule) return null;
  const { xWeightedCount } = await import(pathToFileURL(policy.weightModule));
  return { value: xWeightedCount(content), limit: policy.maxWeight };
}
