import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mergeDatabases } from '../scripts/merge-databases.mjs';
import { repointWorkbenchRules } from '../scripts/prepare-unified.mjs';

test('combines media tasks, Agent references, scheduler history and draft receipts', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'unified-workbench-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const files = {};
  for (const [name,sql] of [
    ['maitian',`CREATE TABLE tasks(id TEXT PRIMARY KEY,platform TEXT); INSERT INTO tasks VALUES('same','x');`],
    ['agent',`CREATE TABLE tasks(id TEXT PRIMARY KEY,project_id TEXT); INSERT INTO tasks VALUES('same','project');
              CREATE TABLE reports(id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(id)); INSERT INTO reports VALUES('report','same');`],
    ['scheduler',`CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT); INSERT INTO facts(id,label) VALUES(41,'attempt');
                   INSERT INTO facts(id,label) VALUES(50,'removed'); DELETE FROM facts WHERE id=50;
                   CREATE VIEW runs AS SELECT label FROM facts;`],
    ['receipts',`CREATE TABLE drafts(digest TEXT PRIMARY KEY,post_id TEXT,fill_intent INTEGER);
                 INSERT INTO drafts VALUES('known','p1',1);`]
  ]) {
    const file = files[name] = path.join(dir,name+'.db');
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  }
  const output = path.join(dir,'merged.db');
  const counts = await mergeDatabases({...files,output});
  assert.equal(counts.agent.agent_tasks,1);
  assert.equal(counts.scheduler.facts,1);
  assert.equal(counts.receipts.drafts,1);
  const db = new DatabaseSync(output);
  try {
    assert.equal(db.prepare('SELECT platform FROM tasks').get().platform,'x');
    assert.equal(db.prepare('SELECT project_id FROM agent_tasks').get().project_id,'project');
    assert.equal(db.prepare("PRAGMA foreign_key_list('reports')").get().table,'agent_tasks');
    assert.equal(db.prepare('SELECT task_id FROM reports').get().task_id,'same');
    assert.equal(db.prepare('SELECT label FROM runs').get().label,'attempt');
    assert.equal(db.prepare('SELECT post_id FROM drafts WHERE fill_intent=1').get().post_id,'p1');
    assert.equal(db.prepare("INSERT INTO facts(label) VALUES('next')").run().lastInsertRowid,51);
  } finally { db.close(); }
  await assert.rejects(mergeDatabases({...files,output}),/目标/);
  const old = new DatabaseSync(files.agent,{readOnly:true});
  try { assert.equal(old.prepare('SELECT project_id FROM tasks').get().project_id,'project'); }
  finally { old.close(); }
});

test('unified rules reuse workbench ids, preserve schedules and leave external commands alone', () => {
  const command = ['node',path.join('old','run-bot-workflow.mjs'),'old.db','b1','{prompt}','workflow'];
  const file = {agents:{'agent-workbench-workflow-b1':{use:'command',command},external:{use:'command',command:['other']}},
    rules:[{name:'daily',to:'agent-workbench-workflow-b1',when:{cron:'30 8 * * *'}}]};
  const migrated = repointWorkbenchRules(file,'unified.db','run.mjs');
  assert.deepEqual(migrated.agents['agent-workbench-workflow-b1'].command,[process.execPath,'run.mjs','unified.db','b1','{prompt}','workflow']);
  assert.deepEqual(migrated.rules,file.rules);
  assert.deepEqual(migrated.agents.external,file.agents.external);
  assert.equal(file.agents['agent-workbench-workflow-b1'].command[2],'old.db');
});
