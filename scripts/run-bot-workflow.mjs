import path from 'node:path';
import { openStore } from '../src/store.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';
import { workflowEventPrefix } from '../src/workflow-graph.mjs';

try {
  const [location, id, prompt] = process.argv.slice(2);
  if (!location || !path.isAbsolute(location) || !id) throw Error('工作流参数无效');
  const store = openStore(location, { readOnly: true });
  let workflow, directories;
  try {
    workflow = store.studioWorkflow(id);
    directories = Object.fromEntries(['codex', 'agy', 'dsh', 'gemini'].map(cli => [cli, store.cliDirectory(cli)]));
  } finally { store.close(); }
  const result = await runStudioWorkflow({ workflow, prompt, directoryFor: cli => directories[cli],
    onNode: node => console.error(workflowEventPrefix + JSON.stringify(node)) });
  console.log(result.text);
  if (result.failed) {
    console.error(result.text.split('\n')[0]);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
