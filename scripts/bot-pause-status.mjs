// For local launchers that share the workbench pause switch. Read only.
import { defaultDbFile } from '../server.mjs';
import { openStore } from '../src/store.mjs';

const [kind, id] = process.argv.slice(2);
let store;
try {
  if (!['agent','workflow'].includes(kind) || !id) throw Error('需要 Bot 类型和编号');
  store = openStore(defaultDbFile(), {readOnly:true});
  const bot = kind === 'agent' ? store.studioAgent(id) : store.studioWorkflow(id);
  console.log(JSON.stringify({kind,id,name:bot.name,paused:!!bot.paused}));
  process.exitCode = bot.paused ? 3 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { store?.close(); }
