import {day, digest, fail, json, token} from './shelf-utils.js';
import {Enrichment} from './enrichment.js';
import {blankLabel, labelCase, labelFields, maxNotes} from './public/label-fields.js';

const retryMinutes = [30,120];
const shelfUploadWindow = 30 * 60 * 1000;

function checkShelfPhoto(buffer) {
  if (buffer.byteLength > 1_900_000) fail(413,'Shelf photo is too large.');
  const bytes = new Uint8Array(buffer);
  const word = i => bytes[i]*256+bytes[i+1];
  if (word(0) === 0xffd8 && word(bytes.length-2) === 0xffd9) {
    // Skip metadata segments; only the JPEG frame header gives the actual canvas size.
    let frame = false;
    for (let i=2; i+4<bytes.length && bytes[i]===0xff;) {
      while (bytes[i]===0xff) i++;
      const marker = bytes[i++];
      const size = word(i);
      if (size < 2 || i+size >= bytes.length-2) break;
      if (marker === 0xc0 || marker === 0xc2) {
        if (size < 11 || word(i+3)!==1560 || word(i+5)!==1200) break;
        frame = true;
      }
      if (marker === 0xda) {
        if (frame && size >= 8) return;
        break;
      }
      i += size;
    }
  }
  fail(400,'Use a 1200 × 1560 JPEG shelf photo.');
}

function checkKeys(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== Object.keys(fields).length ||
      Object.keys(fields).some(key => !Object.hasOwn(value,key))) fail(400,'Use the exact coffee and bag label fields.');
}

function cleanLabel(input) {
  checkKeys(input,labelFields);
  const result = blankLabel();
  for (const [section,fields] of Object.entries(labelFields)) {
    checkKeys(input[section],fields);
    for (const [key,[name,max]] of Object.entries(fields)) {
      const value = input[section][key];
      const clean = item => {
        if (typeof item !== 'string' || !item.trim() || item.length > max || /[\x00-\x1f]/.test(item)) {
          fail(400,`Check ${name}.`);
        }
        return item.trim();
      };
      if (key === 'tasting_notes') {
        if (!Array.isArray(value) || value.length > maxNotes) fail(400,'Check tasting notes.');
        result[section][key] = value.map(clean);
      } else if (value !== null) {
        result[section][key] = key === 'roast_date' ? day(value,'roast',true) : clean(value);
      }
    }
  }
  return result;
}

export class Labels {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS label_jobs (
      coffee INTEGER PRIMARY KEY, number INTEGER NOT NULL, job TEXT UNIQUE NOT NULL, draft TEXT,
      FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS label_claims (
        job TEXT PRIMARY KEY REFERENCES label_jobs(job) ON DELETE CASCADE,
        handle TEXT UNIQUE NOT NULL, attempt INTEGER NOT NULL, retryAt INTEGER);
      CREATE TABLE IF NOT EXISTS coffee_labels (
        coffee INTEGER PRIMARY KEY REFERENCES bags(id) ON DELETE CASCADE, details TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS shelf_photos (
        coffee INTEGER, number INTEGER, photo BLOB NOT NULL, PRIMARY KEY(coffee,number),
        FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS shelf_uploads (
        coffee INTEGER PRIMARY KEY, number INTEGER NOT NULL, handle TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL,
        FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS bag_weights (
        coffee INTEGER, number INTEGER, weight TEXT NOT NULL, PRIMARY KEY(coffee,number),
        FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);`);
    this.enrichment = new Enrichment(storage);
  }

  access() {
    const access = this.storage.kv.get('labelAccess');
    return {enabled:!!access, auto:access?.auto ?? false, hook:!!access?.hook,
      ...access?.library && {library:true},
      ...access?.enrichment && {enrichment:true},
      ...access?.measurements && {measurements:true}};
  }

  async configure({action,auto,hook,enrichment,measurements,library}) {
    if (action === 'enable') {
      const key = 'cfd_'+token()+token();
      const hash = await digest(key);
      if (this.access().enabled) fail(409,'Revoke the existing key first.');
      this.storage.kv.put('labelAccess',{hash,auto:false});
      return {key};
    }
    if (action === 'revoke') {
      this.storage.transactionSync(() => {
        this.storage.kv.delete('labelAccess');
        this.enrichment.cancel();
        this.sql.exec('DELETE FROM shelf_uploads');
        this.sql.exec('DELETE FROM label_jobs WHERE draft IS NULL');
      });
    } else if (action === 'library' && typeof library === 'boolean' && this.access().enabled) {
      const current = this.storage.kv.get('labelAccess');
      this.storage.kv.put('labelAccess',{...current,library});
    } else if (action === 'enrichment' && typeof enrichment === 'boolean' && this.access().enabled) {
      this.storage.transactionSync(() => {
        const current = this.storage.kv.get('labelAccess');
        const share = enrichment && measurements === true;
        if (!enrichment || (current.measurements && !share)) this.enrichment.cancel();
        this.storage.kv.put('labelAccess',{...current,enrichment,measurements:share});
      });
    } else if (action === 'auto' && typeof auto === 'boolean' && this.access().enabled) {
      this.storage.kv.put('labelAccess',{...this.storage.kv.get('labelAccess'),auto,hook:auto && hook === true});
    } else fail(400,'Check label access.');
    return {};
  }

  async authorize(request) {
    const key = request.headers.get('authorization')?.match(/^Bearer (cfd_[a-f0-9]{64})$/i)?.[1];
    if (!key) fail(401,'Label key required.');
    const hash = await digest(key);
    const access = this.storage.kv.get('labelAccess');
    if (!access || !crypto.subtle.timingSafeEqual(hash,access.hash)) fail(401,'Label key not valid.');
  }

  // A new job ID binds each permission to one photo. Never fall back to the shelf cover.
  photoChanged(id, number, hasPhoto) {
    this.sql.exec('DELETE FROM shelf_uploads WHERE coffee=? AND number=?',id,number);
    this.sql.exec('DELETE FROM label_jobs WHERE coffee=? AND number=?',id,number);
    if (hasPhoto && this.access().auto) {
      this.sql.exec(`INSERT INTO label_jobs (coffee,number,job)
        SELECT id,?,? FROM bags WHERE id=? AND finished=0 AND
        ?=(SELECT MAX(number) FROM purchases WHERE coffee=?)`,number,token(),id,number,id);
    }
  }

  due(limit,now) {
    return this.sql.exec(`SELECT j.job, coalesce(c.attempt,0) AS attempt
      FROM label_jobs j LEFT JOIN label_claims c ON c.job=j.job
      WHERE j.draft IS NULL AND (c.job IS NULL OR c.retryAt<=?)
      ORDER BY j.coffee LIMIT ?`,now,limit).toArray();
  }

  status() {
    const access = this.access();
    return json({pending:access.hook && (this.due(1,Date.now()).length > 0 ||
      !!(access.enrichment && this.enrichment.due(Date.now())))});
  }

  claim() {
    return this.storage.transactionSync(() => {
      const now = Date.now();
      const [next] = this.due(1,now);
      if (!next) return {job:null};
      // A new handle invalidates a late worker without changing the household's cancellation ID.
      const handle = token();
      const delay = retryMinutes[next.attempt];
      this.sql.exec(`INSERT OR REPLACE INTO label_claims (job,handle,attempt,retryAt)
        VALUES (?,?,?,?)`,next.job,handle,next.attempt+1,delay ? now+delay*60000 : null);
      return {job:handle};
    });
  }

  connector(path, post, body, getPhoto) {
    if (post && path === '/api/muse/enrichment/claim') {
      const access = this.access();
      if (!access.enrichment) return json({job:null});
      if (body.afterLabel !== undefined && (typeof body.afterLabel !== 'string' || !/^[a-f0-9]{32}$/.test(body.afterLabel))) {
        fail(400,'Check the label claim.');
      }
      if (!body.afterLabel && this.due(1,Date.now()).length) return json({job:null,labelsPending:true});
      return json(this.enrichment.claim(body.afterLabel,access.measurements,access.library));
    }
    const research = /^\/api\/muse\/enrichment\/([a-f0-9]{32})$/.exec(path);
    if (post && research) {
      const access = this.access();
      if (!access.enrichment) fail(403,'Coffee enrichment is off.');
      return this.enrichment.submit(research[1],body,access.measurements);
    }
    if (post && path === '/api/muse/claim') return json(this.claim());
    if (!post && path === '/api/muse/pending') {
      const jobs = this.due(20,Date.now());
      return json({pending:jobs.map(row => row.job)});
    }
    const match = /^\/api\/muse\/jobs\/([a-f0-9]{32})\/(photo|draft|shelf-photo)$/.exec(path);
    if (!match || post !== (match[2] !== 'photo')) fail(404,'Unknown label operation.');
    if (match[2] === 'shelf-photo') {
      // A household may already have approved the label. Only the one-way upload survives.
      const slot = this.sql.exec('SELECT coffee,number FROM shelf_uploads WHERE handle=? AND expires>?',
        match[1],Date.now()).toArray()[0];
      if (slot) {
        checkShelfPhoto(body);
        this.storage.transactionSync(() => {
          this.sql.exec('INSERT INTO shelf_photos (coffee,number,photo) VALUES (?,?,?)',slot.coffee,slot.number,body);
          this.sql.exec('DELETE FROM shelf_uploads WHERE handle=?',match[1]);
        });
        return json({stored:true});
      }
    }
    const job = this.sql.exec(`SELECT j.*,c.handle FROM label_jobs j LEFT JOIN label_claims c ON c.job=j.job
      WHERE c.handle=? OR (j.job=? AND (c.job IS NULL OR c.retryAt<=?))`,
      match[1],match[1],Date.now()).toArray()[0];
    if (!job) fail(404,'Job no longer available.');
    if (match[2] === 'shelf-photo') {
      // Keep the old photo-first helper working during the rollout.
      if (job.draft || job.handle !== match[1]) fail(409,'Claim a pending bag before uploading.');
      checkShelfPhoto(body);
      this.sql.exec('INSERT OR IGNORE INTO shelf_photos (coffee,number,photo) VALUES (?,?,?)',job.coffee,job.number,body);
      return json({stored:true});
    }
    if (!post) {
      if (job.draft) fail(409,'This photo is no longer pending.');
      return getPhoto(job.coffee,job.number);
    }
    const details = cleanLabel(body);
    const draft = JSON.stringify(details);
    if (job.draft) {
      if (job.draft !== draft && JSON.parse(job.draft).receipt !== draft) fail(409,'A draft was already submitted.');
      return json({submitted:true});
    }
    this.storage.transactionSync(() => {
      const auto = this.access().auto;
      if (auto) {
        const coffee = this.sql.exec('SELECT name,roaster FROM bags WHERE id=?',job.coffee).toArray()[0];
        const current = this.sql.exec('SELECT number,roasted FROM purchases WHERE coffee=? AND number=?',job.coffee,job.number).toArray()[0];
        for (const group of Object.values(details)) {
          for (const key of Object.keys(group)) group[key] = labelCase(key,group[key]);
        }
        this.apply(job.coffee,coffee,current,details,details);
      }
      // Keep the original submission for retries without surfacing an already applied draft for review.
      this.sql.exec('UPDATE label_jobs SET draft=? WHERE job=?',auto ? JSON.stringify({receipt:draft}) : draft,job.job);
      if (job.handle === match[1]) {
        this.sql.exec(`INSERT INTO shelf_uploads (coffee,number,handle,expires)
          SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM shelf_photos WHERE coffee=? AND number=?)`,
          job.coffee,job.number,job.handle,Date.now()+shelfUploadWindow,job.coffee,job.number);
      }
    });
    return json({submitted:true});
  }

  household(id, body, current) {
    const coffee = this.sql.exec('SELECT version,finished,name,roaster FROM bags WHERE id=?',id).toArray()[0];
    if (!coffee || body.version !== coffee.version) fail(409,'Coffee changed. Reopen it and try again.');
    const waiting = this.pendingReviewOrJob(id);
    if (body.action === 'queue') {
      if (!this.access().enabled) fail(409,'Enable Muse labels first.');
      if (coffee.finished || !current.image || waiting) fail(409,'Choose a current bag with its own photo.');
      this.sql.exec('DELETE FROM shelf_uploads WHERE coffee=?',id);
      this.sql.exec('INSERT OR REPLACE INTO label_jobs (coffee,number,job) VALUES (?,?,?)',id,current.number,token());
      return;
    }
    if (!waiting || waiting.job !== body.job || waiting.number !== current.number) fail(409,'Label request changed.');
    if (body.action === 'apply' && waiting.draft) {
      this.apply(id,coffee,current,cleanLabel(body.details),waiting.draft);
    } else if (body.action !== (waiting.draft ? 'dismiss' : 'cancel')) {
      fail(409,'Reopen the label request to see its latest status.');
    }
    if (body.action !== 'apply') this.sql.exec('DELETE FROM shelf_uploads WHERE coffee=?',id);
    this.sql.exec('DELETE FROM label_jobs WHERE coffee=?',id);
  }

  apply(id,coffee,current,details,draft) {
    const saved = this.details(id);
    const {name,roaster,...extra} = details.coffee;
    const {roast_date,net_weight} = details.bag;
    for (const section of ['coffee','bag']) {
      for (const [key,value] of Object.entries(details[section])) {
        if (value?.length && !draft[section][key]?.length) fail(400,'Only review the suggested fields.');
      }
    }
    for (const [key,value] of Object.entries(extra)) {
      if (value?.length && !saved[key]?.length) saved[key] = value;
    }
    this.sql.exec('INSERT OR REPLACE INTO coffee_labels (coffee,details) VALUES (?,?)',id,JSON.stringify(saved));
    this.enrichment.recordPrint(id,current.number,details.coffee);
    this.sql.exec('UPDATE bags SET name=?,roaster=?,updated=?,version=version+1 WHERE id=?',
      coffee.name || name || '',coffee.roaster || roaster || '',Date.now(),id);
    if (roast_date && !current.roasted) this.sql.exec('UPDATE purchases SET roasted=? WHERE coffee=? AND number=?',roast_date,id,current.number);
    if (net_weight) this.sql.exec('INSERT OR IGNORE INTO bag_weights VALUES (?,?,?)',id,current.number,net_weight);
  }

  details(id) {
    const row = this.sql.exec('SELECT details FROM coffee_labels WHERE coffee=?',id).toArray()[0];
    return row ? JSON.parse(row.details) : {};
  }

  editDetails(id,number,values,weight) {
    const input = blankLabel();
    if (values !== undefined) input.coffee = {...input.coffee,...this.details(id),...values};
    if (weight !== undefined) input.bag.net_weight = weight;
    const {coffee,bag} = cleanLabel(input);
    if (values !== undefined) {
      const {name,roaster,...extra} = coffee;
      const saved = Object.fromEntries(Object.entries(extra).filter(([,value])=>value?.length));
      this.sql.exec('INSERT OR REPLACE INTO coffee_labels (coffee,details) VALUES (?,?)',id,JSON.stringify(saved));
    }
    if (weight !== undefined) {
      if (bag.net_weight) this.sql.exec('INSERT OR REPLACE INTO bag_weights VALUES (?,?,?)',id,number,bag.net_weight);
      else this.sql.exec('DELETE FROM bag_weights WHERE coffee=? AND number=?',id,number);
    }
  }

  pendingReviewOrJob(id) {
    const row = this.sql.exec('SELECT job,number,draft FROM label_jobs WHERE coffee=?',id).toArray()[0];
    if (!row) return null;
    const draft = JSON.parse(row.draft);
    return draft?.receipt ? null : {...row,draft};
  }

  forShelf(id) {
    return {label:this.details(id),labelJob:this.pendingReviewOrJob(id)};
  }
}
