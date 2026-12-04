import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const ident = value => '"' + value.replaceAll('"', '""') + '"';
const schema = 'SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE \'sqlite_%\'';

async function snapshot(file, target) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { await backup(db, target); } finally { db.close(); }
}

export async function mergeDatabases({ maitian, agent, scheduler, receipts, output }) {
  const sources = { agent, scheduler, ...(receipts && { receipts }) };
  if ([maitian,...Object.values(sources)].some(source => !source || !existsSync(source))) throw Error('迁移源数据库文件必须存在');
  if (!output || existsSync(output)) throw Error('合并目标必须是一个尚未存在的数据库');
  const dir = path.dirname(path.resolve(output));
  mkdirSync(dir, { recursive: true });
  const prefix = path.join(dir, '.merge-' + randomUUID());
  const main = prefix + '-maitian.db';
  const names = Object.keys(sources);
  const copies = Object.fromEntries(names.map(name => [name, prefix + '-' + name + '.db']));
  const report = {};
  let db;
  try {
    await snapshot(maitian, main);
    for (const name of names) await snapshot(sources[name], copies[name]);
    const agents = new DatabaseSync(copies.agent);
    try {
      const [tasks] = agents.prepare('SELECT name FROM sqlite_schema WHERE type=\'table\' AND name IN (\'tasks\',\'agent_tasks\')').all();
      if (tasks?.name === 'tasks') agents.exec('ALTER TABLE tasks RENAME TO agent_tasks');
      else if (tasks?.name !== 'agent_tasks') throw Error('Agent 数据库缺少任务表');
    } finally { agents.close(); }

    db = new DatabaseSync(main, { enableForeignKeyConstraints: false });
    for (const name of names) db.prepare('ATTACH DATABASE ? AS ' + name).run(copies[name]);
    const existing = new Set(db.prepare(schema).all().map(item => item.name));
    const queues = names.map(name => ({ name, objects: db.prepare(schema.replace('sqlite_schema', name + '.sqlite_schema')).all() }));
    for (const { objects } of queues) for (const item of objects) {
      if (existing.has(item.name)) throw Error('数据库对象同名：' + item.name);
      existing.add(item.name);
    }

    db.exec('BEGIN IMMEDIATE');
    for (const { name, objects } of queues) {
      const tables = objects.filter(item => item.type === 'table');
      report[name] = {};
      for (const t of tables) db.exec(t.sql);
      for (const { name: table, sql } of tables) {
        const target = ident(table), source = name + '.' + target;
        const order = /WITHOUT\s+ROWID/i.test(sql) ? '' : ' ORDER BY rowid';
        const written = db.prepare('INSERT INTO ' + target + ' SELECT * FROM ' + source + order).run().changes;
        const total = db.prepare('SELECT count(*) AS count FROM ' + source).get().count;
        if (written !== total || db.prepare('SELECT * FROM ' + source + ' EXCEPT SELECT * FROM ' + target + ' LIMIT 1').get())
          throw Error('数据迁移核对失败：' + table);
        report[name][table] = total;
      }
      if (db.prepare(`SELECT 1 FROM ${name}.sqlite_schema WHERE name='sqlite_sequence'`).get()) {
        for (const row of db.prepare(`SELECT name,seq FROM ${name}.sqlite_sequence`).all()) {
          const result = db.prepare('UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name=?').run(row.seq, row.name);
          if (result.changes === 0) db.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)').run(row.name,row.seq);
        }
      }
      for (const type of ['view','index','trigger']) for (const obj of objects.filter(item => item.type === type)) {
        // Autoloop registers card_hash on its own connection and rebuilds this index on open.
        if (name === 'scheduler' && obj.name === 'projection_card_hash') continue;
        db.exec(obj.sql);
      }
    }
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw Error('迁移后外键核对失败');
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('迁移后数据库完整性检查失败');
    db.exec('COMMIT');
    db.close();
    db = null;
    if (existsSync(output)) throw Error('目标数据库已出现，停止迁移');
    renameSync(main, output);
    return report;
  } finally {
    db?.close();
    for (const temp of [main,...Object.values(copies)]) for (const suffix of ['', '-wal','-shm','-journal']) {
      if (existsSync(temp + suffix)) unlinkSync(temp + suffix);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [maitian, agent, scheduler, output] = process.argv.slice(2);
  const report = await mergeDatabases({ maitian, agent, scheduler, output });
  console.log(JSON.stringify({ output: path.resolve(output), imported: report }));
}
