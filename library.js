import {acceptedPrint, digest, fail, json, token} from './shelf-utils.js';
import {setting} from './public/grind.js';

const equipment = {machine:'Gaggia Classic E24',grinder:'1Zpresso J-Ultra'};
const pageSize = 20;

// The go-to can belong to an older bag. Never pair it with a newer bag's weights.
const brews = `SELECT b.id,coalesce(json_extract(h.value,'$.bagNumber'),1) AS bagNumber,
    json_extract(h.value,'$.clicks') AS clicks,r.dose,r.yieldGrams,
    json_extract(h.value,'$.seconds') AS seconds,json_extract(h.value,'$.rating') AS rating,
    coalesce(json_extract(h.value,'$.goTo'),b.clicks=json_extract(h.value,'$.clicks'),0) AS goTo,
    coalesce(json_extract(h.value,'$.date'),date(json_extract(h.value,'$.at')/1000,'unixepoch')) AS day,
    json_extract(h.value,'$.at') AS logged
  FROM bags b JOIN json_each(b.history) h
  LEFT JOIN recipes r ON r.coffee=b.id AND r.number=coalesce(json_extract(h.value,'$.bagNumber'),1)`;

function grind({bagNumber,clicks,goTo,dose,yieldGrams,seconds,rating}) {
  return {bagNumber,clicks,setting:setting(clicks),goTo:!!goTo,dose,yieldGrams,seconds,rating:rating || null};
}

export function references(sql,coffee,target) {
  // One reference per coffee keeps a single dial-in session from filling the sample.
  return sql.exec(`WITH samples AS (${brews} WHERE b.id<>? AND json_extract(h.value,'$.rating') IS NOT 'bad'),
    ranked AS (SELECT *,row_number() OVER (PARTITION BY id ORDER BY goTo DESC,day DESC,logged DESC) AS rank
      FROM samples WHERE clicks>0)
    SELECT s.*,b.name,b.roaster,c.details FROM ranked s JOIN bags b ON b.id=s.id
      LEFT JOIN coffee_labels c ON c.coffee=s.id WHERE rank=1
      ORDER BY (dose IS NULL OR yieldGrams IS NULL),abs(dose-?),abs(yieldGrams-?),goTo DESC,day DESC,logged DESC LIMIT 8`,
    coffee,target.dose,target.yieldGrams).toArray().map(row=>{
      const {origin,process,roast_level} = JSON.parse(row.details) ?? {};
      return {id:row.id,name:row.name,roaster:row.roaster,origin,process,roast_level,...grind(row)};
    });
}

export class Library {
  constructor(sql) {
    this.sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS library_agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, hash BLOB NOT NULL UNIQUE)`);
  }

  agents() {
    return this.sql.exec('SELECT id,name FROM library_agents ORDER BY id').toArray();
  }

  async configure({action,name,id}) {
    if (action === 'create') {
      if (typeof name !== 'string' || !name.trim() || name.length > 40 || /[\x00-\x1f]/.test(name)) {
        fail(400,'Enter an agent name up to 40 characters.');
      }
      const key = 'cfl_'+token()+token();
      const hash = await digest(key);
      // Even an ignored insert can write to SQLite's autoincrement sequence.
      const [created] = this.sql.exec(`INSERT INTO library_agents (name,hash) VALUES (?,?)
        ON CONFLICT(name) DO NOTHING RETURNING id`,name.trim(),hash).toArray();
      if (!created) fail(409,'That name is already in use. Choose a different name.');
      return {key,id:created.id,agents:this.agents()};
    }
    if (action === 'revoke' && Number.isSafeInteger(id)) {
      if (!this.sql.exec('DELETE FROM library_agents WHERE id=?',id).rowsWritten) fail(404,'Access already removed.');
      return {agents:this.agents()};
    }
    fail(400,'Check library access.');
  }

  async authorize(req,labels) {
    const header = req.headers.get('authorization') ?? '';
    if (/^Bearer cfd_/i.test(header)) {
      await labels.authorize(req);
      if (!labels.access().library) fail(403,'Library access is off.');
      return;
    }
    const key = header.match(/^Bearer (cfl_[a-f0-9]{64})$/i)?.[1];
    if (!key || !this.sql.exec('SELECT 1 FROM library_agents WHERE hash=?',await digest(key)).toArray().length) {
      fail(401,'Library key required.');
    }
  }

  catalogue(after) {
    if (!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) fail(400,'Check the library cursor.');
    const rows = this.sql.exec(`WITH page AS (SELECT id,name,roaster,finished FROM bags WHERE id>? ORDER BY id LIMIT ?),
      samples AS (${brews} WHERE b.id IN (SELECT id FROM page)),
      ranked AS (SELECT *,row_number() OVER (PARTITION BY id ORDER BY goTo DESC,day DESC,logged DESC) AS rank FROM samples)
      SELECT b.id,b.name,b.roaster,b.finished,c.details,(SELECT count(*) FROM purchases WHERE coffee=b.id) AS bagCount,
        r.clicks,r.bagNumber,r.goTo,r.dose,r.yieldGrams,r.seconds,r.rating
      FROM page b LEFT JOIN coffee_labels c ON c.coffee=b.id
      LEFT JOIN ranked r ON r.id=b.id AND r.rank=1 ORDER BY b.id`,Number(after),pageSize+1).toArray();
    const coffees = rows.slice(0,pageSize).map(row=>{
      const {id,name,roaster,finished,bagCount} = row;
      const {origin,process,roast_level,tasting_notes} = JSON.parse(row.details) ?? {};
      return {id,name,roaster,finished:!!finished,bagCount,origin,process,roast_level,tasting_notes,
        grind:row.clicks == null ? null : grind(row)};
    });
    return json({equipment,coffees,next:rows.length>pageSize ? coffees.at(-1).id : null});
  }

  detail(id,historyFor) {
    if (!Number.isSafeInteger(id)) fail(400,'Check the coffee ID.');
    const row = this.sql.exec(`SELECT b.id,b.name,b.roaster,b.finished,b.clicks,b.notes,b.history,c.details
      FROM bags b LEFT JOIN coffee_labels c ON c.coffee=b.id WHERE b.id=?`,id).toArray()[0];
    if (!row) fail(404,'Coffee not found.');
    const purchases = this.sql.exec(`SELECT p.number,p.purchased,p.roasted,p.finishedOn,p.finalClicks,w.weight AS netWeight,
        r.dose,r.yieldGrams,e.result,s.details AS printed,j.draft
      FROM purchases p LEFT JOIN bag_weights w ON w.coffee=p.coffee AND w.number=p.number
      LEFT JOIN recipes r ON r.coffee=p.coffee AND r.number=p.number
      LEFT JOIN roaster_jobs e ON e.coffee=p.coffee AND e.number=p.number
      LEFT JOIN purchase_print s ON s.coffee=p.coffee AND s.number=p.number
      LEFT JOIN label_jobs j ON j.coffee=p.coffee AND j.number=p.number
      WHERE p.coffee=? ORDER BY p.number`,id).toArray().map(({printed,draft,result,...bag})=>{
        const enrichment = JSON.parse(result);
        return {...bag,printed:acceptedPrint(printed,draft),enrichment:enrichment?.matched ? enrichment : null};
      });
    const history = historyFor(row).map(({bagNumber,at,date,clicks,seconds,rating,goTo,label,note})=>
      ({bagNumber,at,date,clicks,seconds,rating,goTo,label,note}));
    return json({id,name:row.name,roaster:row.roaster,finished:!!row.finished,clicks:row.clicks,
      notes:row.notes,label:JSON.parse(row.details) ?? {},purchases,history});
  }
}
