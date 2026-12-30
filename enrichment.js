import {acceptedPrint, fail, json, token} from './shelf-utils.js';
import {references} from './library.js';
import {validClicks} from './public/grind.js';

function fields(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value,key))) {
    fail(400,'Use the documented roaster fields.');
  }
}

function range(value, max) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{1,3}(\.\d)?([–-]\d{1,3}(\.\d)?)?$/.test(value)) fail(400,'Check the brewing range.');
  const [low,high = low] = value.split(/[–-]/).map(Number);
  if (!low || high < low || high > max) fail(400,'Check the brewing range.');
  return value.replace('-','–');
}

function recipe(input) {
  if (input === null) return null;
  fields(input,['dose','yieldGrams','ratio','seconds','temperatureC']);
  const {dose,yieldGrams,ratio,seconds,temperatureC} = input;
  const grams = n => Number.isFinite(n) && n > 0 && n <= 1000 && Number.isInteger(n*10);
  if (!grams(dose) || (yieldGrams === null ? !Number.isFinite(ratio) || ratio <= 0 || ratio > 20 :
      !grams(yieldGrams) || ratio !== null)) fail(400,'Use a dose and either a yield or a ratio.');
  const out = yieldGrams ?? Math.round(dose*ratio*10)/10;
  if (!grams(out)) fail(400,'Check the espresso yield.');
  return {dose,yieldGrams:out,ratio,seconds:range(seconds,600),temperatureC:range(temperatureC,110)};
}

function prediction(input) {
  fields(input,['clicks','dose','yieldGrams','reason']);
  const {clicks,dose,yieldGrams,reason} = input;
  if (!validClicks(clicks) || clicks === 0 ||
      ![dose,yieldGrams].every(n=>Number.isFinite(n) && n > 0 && n <= 1000 && Number.isInteger(n*10)) ||
      typeof reason !== 'string' || !reason.trim() || reason.length > 180 || /[\x00-\x1f]/.test(reason)) {
    fail(400,'Check the predicted setting and its target recipe.');
  }
  return {clicks,dose,yieldGrams,reason:reason.trim()};
}

function resultFor(input,measurements) {
  if (input?.matched === false) {
    fields(input,['matched']);
    return {matched:false};
  }
  const keys = ['matched','url','story','seasonal','recipe'];
  if (measurements && input?.prediction !== undefined) keys.push('prediction');
  fields(input,keys);
  const {matched,url,story,seasonal} = input;
  if (matched !== true || ![true,false,null].includes(seasonal) ||
      (story !== null && (typeof story !== 'string' || !story.trim() || story.length > 400 || /[\x00-\x1f]/.test(story)))) {
    fail(400,'Check the roaster details.');
  }
  if (typeof url !== 'string' || url.length > 600 || !URL.canParse(url)) fail(400,'Use the official product URL.');
  const source = new URL(url);
  if (source.protocol !== 'https:' || source.username || source.password || source.port || !source.hostname.includes('.')) {
    fail(400,'Use the official HTTPS product URL.');
  }
  return {matched:true,url:source.href,story:story?.trim() ?? null,seasonal,recipe:recipe(input.recipe),
    ...input.prediction != null && {prediction:prediction(input.prediction)}};
}

export class Enrichment {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS roaster_jobs (
      coffee INTEGER NOT NULL, number INTEGER NOT NULL, handle TEXT UNIQUE NOT NULL,
      attempt INTEGER NOT NULL, retryAt INTEGER, result TEXT, PRIMARY KEY(coffee,number),
      FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS purchase_print (
      coffee INTEGER NOT NULL, number INTEGER NOT NULL, details TEXT NOT NULL, PRIMARY KEY(coffee,number),
      FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS research_purchases (
      coffee INTEGER NOT NULL, number INTEGER NOT NULL, PRIMARY KEY(coffee,number),
      FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);`);
  }

  // Eligibility belongs to a physical purchase, not a reused cover or an edit.
  include(coffee,number) {
    this.sql.exec('INSERT OR IGNORE INTO research_purchases (coffee,number) VALUES (?,?)',coffee,number);
  }

  cancel() {
    this.sql.exec('DELETE FROM roaster_jobs WHERE result IS NULL');
    this.sql.exec('DELETE FROM research_purchases');
  }

  invalidate(id,number) {
    this.sql.exec('DELETE FROM roaster_jobs WHERE coffee=? AND number=?',id,number);
  }

  recordPrint(id,number,details) {
    this.invalidate(id,number);
    this.sql.exec('INSERT OR REPLACE INTO purchase_print VALUES (?,?,?)',id,number,JSON.stringify(details));
  }

  due(now,afterLabel=null) {
    return this.sql.exec(`SELECT p.coffee,p.number,coalesce(r.attempt,0) AS attempt
      FROM research_purchases p JOIN bags b ON b.id=p.coffee
      LEFT JOIN roaster_jobs r ON r.coffee=p.coffee AND r.number=p.number
      LEFT JOIN label_jobs j ON j.coffee=p.coffee AND j.number=p.number
      WHERE b.name<>'' AND b.roaster<>'' AND (j.job IS NULL OR json_extract(j.draft,'$.receipt') IS NOT NULL)
        AND r.result IS NULL AND (r.handle IS NULL OR r.retryAt<=?)
        AND (? IS NULL OR j.job=(SELECT job FROM label_claims WHERE handle=?))
      ORDER BY b.finished,b.id DESC,p.number DESC LIMIT 1`,now,afterLabel,afterLabel).toArray()[0];
  }

  grindContext(coffee,number,library) {
    const target = this.sql.exec(`SELECT r.dose,r.yieldGrams FROM bags b
      LEFT JOIN recipes r ON r.coffee=b.id AND r.number=?
      WHERE b.id=? AND b.finished=0 AND b.clicks IS NULL AND json_array_length(b.history)=0
        AND NOT EXISTS (SELECT 1 FROM cleared_recipes WHERE coffee=b.id AND number=?)`,
      number,coffee,number).toArray()[0];
    if (!target || (target.dose == null) !== (target.yieldGrams == null)) return null;
    // Measurement-only consent must not include previous coffee identities.
    const history = library ? references(this.sql,coffee,target) : this.sql.exec(`SELECT json_extract(h.value,'$.clicks') AS clicks,
        r.dose,r.yieldGrams,json_extract(h.value,'$.seconds') AS seconds
      FROM bags b JOIN json_each(b.history) h
      JOIN recipes r ON r.coffee=b.id AND r.number=coalesce(json_extract(h.value,'$.bagNumber'),1)
      WHERE b.id<>? AND r.dose IS NOT NULL AND r.yieldGrams IS NOT NULL
        AND json_extract(h.value,'$.rating') IS NOT 'bad'
      ORDER BY abs(r.dose-?),abs(r.yieldGrams-?),seconds IS NULL,
        json_extract(h.value,'$.at') DESC LIMIT 8`,coffee,target.dose,target.yieldGrams).toArray();
    return history.length ? {target,history} : null;
  }

  claim(afterLabel,measurements=false,library=false) {
    return this.storage.transactionSync(() => {
      const now = Date.now();
      const next = this.due(now,afterLabel);
      if (!next) return {job:null};
      const {coffee,number,attempt} = next;
      const job = token();
      const delay = [30,120][attempt];
      this.sql.exec(`INSERT OR REPLACE INTO roaster_jobs (coffee,number,handle,attempt,retryAt)
        VALUES (?,?,?,?,?)`,coffee,number,job,attempt+1,delay ? now+delay*60000 : null);
      const row = this.sql.exec(`SELECT b.name,b.roaster,p.roasted,c.details AS shared,s.details AS printed,j.draft
        FROM purchases p JOIN bags b ON b.id=p.coffee
        LEFT JOIN coffee_labels c ON c.coffee=p.coffee
        LEFT JOIN purchase_print s ON s.coffee=p.coffee AND s.number=p.number
        LEFT JOIN label_jobs j ON j.coffee=p.coffee AND j.number=p.number
        WHERE p.coffee=? AND p.number=?`,coffee,number).toArray()[0];
      const printed = acceptedPrint(row.printed,row.draft);
      const grind = measurements && this.grindContext(coffee,number,library);
      return {job,...grind && {grind},coffee:{name:row.name,roaster:row.roaster,...JSON.parse(row.shared)},
        bag:{roast_date:row.roasted,printed}};
    });
  }

  submit(handle,input,measurements=false) {
    const row = this.sql.exec('SELECT result FROM roaster_jobs WHERE handle=?',handle).toArray()[0];
    if (!row) fail(404,'Lookup no longer available.');
    const result = JSON.stringify(resultFor(input,measurements));
    if (row.result && row.result !== result) fail(409,'Lookup already completed.');
    if (!row.result) this.sql.exec('UPDATE roaster_jobs SET result=? WHERE handle=?',result,handle);
    return json({submitted:true});
  }
}
