import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Labels} from '../labels.js';
import {blankLabel} from '../public/label-fields.js';

test('unanswered claims retry twice, reject late workers and then stop waking Muse',async t => {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,0,1)});
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE bags (id INTEGER PRIMARY KEY, finished INTEGER, name TEXT, roaster TEXT, updated INTEGER, version INTEGER);
    CREATE TABLE purchases (coffee INTEGER, number INTEGER, roasted TEXT, PRIMARY KEY(coffee,number));
    INSERT INTO bags (id,finished) VALUES (1,0);
    INSERT INTO purchases (coffee,number) VALUES (1,1);`);
  const labels = new Labels({
    sql:{exec(query,...args) {
      if (!args.length) return db.exec(query);
      const rows = db.prepare(query).all(...args);
      return {toArray:()=>rows};
    }},
    kv:{get:()=>({auto:true,hook:true})},
    transactionSync:fn=>fn()
  });
  labels.photoChanged(1,1,true);
  const submit = job=>labels.connector(`/api/muse/jobs/${job}/draft`,true,blankLabel());
  let {job} = labels.claim();
  assert.ok(job);
  for (const minutes of [30,120]) {
    t.mock.timers.tick(minutes*60000-1);
    assert.deepEqual(await labels.status().json(),{pending:false});
    assert.equal(labels.claim().job,null);
    t.mock.timers.tick(1);
    assert.deepEqual(await labels.status().json(),{pending:true});
    const previous = job;
    job = labels.claim().job;
    assert.ok(job && job !== previous);
    assert.throws(()=>submit(previous),error=>error.status===404);
  }
  t.mock.timers.tick(86400000);
  assert.deepEqual(await labels.status().json(),{pending:false});
  assert.equal(labels.claim().job,null);
  assert.equal(submit(job).status,200);
  assert.deepEqual(await labels.status().json(),{pending:false});
  const invalidUpload = ()=>labels.connector(`/api/muse/jobs/${job}/shelf-photo`,true,new ArrayBuffer(0));
  t.mock.timers.tick(30*60000-1);
  assert.throws(invalidUpload,error=>error.status===400);
  assert.equal(submit(job).status,200);
  t.mock.timers.tick(1);
  assert.throws(invalidUpload,error=>error.status===409);
  assert.equal(labels.claim().job,null);
});
