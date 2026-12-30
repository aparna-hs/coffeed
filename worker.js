import { DurableObject } from 'cloudflare:workers';
import { validClicks } from './public/grind.js';
import {day, fail, json, token} from './shelf-utils.js';
import {Labels} from './labels.js';
import {Library} from './library.js';
import {librarySpecification} from './library-api.js';
import {specification} from './label-api.js';

function text(data, key, max) {
  const value = data[key] ?? '';
  if (typeof value !== 'string' || value.length > max) fail(400, `Check the ${key} field.`);
  return value.trim();
}

function fields(data) {
  if (data.clicks !== null && !validClicks(data.clicks)) fail(400, 'Check the grind setting.');
  if (typeof data.finished !== 'boolean') fail(400, 'Check the bag status.');
  return [text(data,'name',100), text(data,'roaster',80), text(data,'notes',600), data.clicks, Number(data.finished)];
}

function jpeg(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || !value.startsWith('data:image/jpeg;base64,/9j/')) fail(400, 'Choose a JPEG photo.');
  let bytes;
  try {
    bytes = Uint8Array.from(atob(value.slice(23)), c => c.charCodeAt(0)).buffer;
  } catch { fail(400, 'Could not read this photo.'); }
  if (bytes.byteLength > 1_900_000) fail(413, 'Choose a smaller photo.');
  return bytes;
}

function historyFor(row) {
  if (!row) return [];
  const history = JSON.parse(row.history);
  // Older shelves only recorded {clicks, at}. Keep their IDs stable until the first write.
  const current = history.findIndex(entry => entry.clicks === row.clicks);
  return history.map((entry, i) => entry.id ? {bagNumber:1, ...entry} :
    {...entry, id:`legacy-${entry.at}-${i}`, goTo:i === current, bagNumber:1});
}

function validSeconds(value) {
  return typeof value === 'number' && value > 0 && value <= 600 && Number.isInteger(value * 10);
}

function recordBrew(history, brew, now, latest) {
  const {clicks, rating = '', goTo = false} = brew;
  if (!validClicks(clicks)) fail(400, 'Check the grind setting.');
  const date = day(brew.date,'brew',true);
  if (!['', 'good', 'bad'].includes(rating) || typeof goTo !== 'boolean') fail(400, 'Check the brew details.');
  if (brew.seconds != null && !validSeconds(brew.seconds)) fail(400, 'Check the brew time.');
  const index = history.findIndex(entry => entry.id === brew.id);
  if (brew.id !== undefined && index < 0) fail(404, 'Brew not found.');
  const previous = history[index];
  const seconds = brew.seconds === undefined ? previous?.seconds : brew.seconds;
  const bagNumber = brew.bagNumber ?? previous?.bagNumber ?? latest;
  if (!Number.isInteger(bagNumber) || bagNumber < 1 || bagNumber > latest) fail(400, 'Choose a bag for this brew.');
  const entry = {id:previous?.id ?? token(), at:previous?.at ?? now, clicks, date, rating, bagNumber,
    note:text(brew,'note',600), label:text(brew,'label',40), goTo, ...seconds != null && {seconds}};
  if (goTo) for (const other of history) other.goTo = false;
  if (previous) history[index] = entry;
  else history.unshift(entry);
}

export class CoffeeShelf extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS bags (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, roaster TEXT, notes TEXT, clicks INTEGER,
      finished INTEGER, photo BLOB, history TEXT, updated INTEGER, version INTEGER DEFAULT 1);
      CREATE TABLE IF NOT EXISTS devices (session TEXT PRIMARY KEY, expires INTEGER);
      CREATE TABLE IF NOT EXISTS purchases (
        coffee INTEGER NOT NULL REFERENCES bags(id) ON DELETE CASCADE, number INTEGER NOT NULL,
        purchased TEXT, roasted TEXT, finishedOn TEXT, finalClicks INTEGER, photo BLOB,
        PRIMARY KEY(coffee, number));
      CREATE TABLE IF NOT EXISTS recipes (
        coffee INTEGER NOT NULL, number INTEGER NOT NULL, dose REAL, yieldGrams REAL,
        PRIMARY KEY(coffee,number),
        FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS cleared_recipes (
        coffee INTEGER NOT NULL, number INTEGER NOT NULL, PRIMARY KEY(coffee,number),
        FOREIGN KEY(coffee,number) REFERENCES purchases(coffee,number) ON DELETE CASCADE);`);
    // Legacy coffee IDs and first photos stay in place. An edit timestamp isn't a purchase date.
    this.sql.exec(`INSERT INTO purchases (coffee,number,finalClicks)
      SELECT id,1,CASE WHEN finished THEN clicks END FROM bags
      WHERE NOT EXISTS (SELECT 1 FROM purchases WHERE coffee=bags.id)`);
    this.labels = new Labels(ctx.storage);
    this.library = new Library(this.sql);
    this.revision = token();
  }

  purchases(id) {
    return this.sql.exec(`SELECT p.number,p.purchased,p.roasted,p.finishedOn,p.finalClicks,w.weight,r.dose,r.yieldGrams,
      e.result,c.number AS cleared,
      CASE WHEN p.number=1 THEN b.photo IS NOT NULL ELSE p.photo IS NOT NULL END AS image
      FROM purchases p JOIN bags b ON b.id=p.coffee LEFT JOIN bag_weights w ON w.coffee=p.coffee AND w.number=p.number
      LEFT JOIN recipes r ON r.coffee=p.coffee AND r.number=p.number
      LEFT JOIN roaster_jobs e ON e.coffee=p.coffee AND e.number=p.number
      LEFT JOIN cleared_recipes c ON c.coffee=p.coffee AND c.number=p.number
      WHERE p.coffee=? ORDER BY p.number`, id).toArray().map(({weight,dose,yieldGrams,result,cleared,...p}) => {
        const enrichment = JSON.parse(result);
        return {...p, ...weight && {netWeight:weight}, ...dose && {dose}, ...yieldGrams && {yieldGrams},
          ...enrichment?.matched && {enrichment},
          ...enrichment?.recipe && !dose && !yieldGrams && !cleared && {fromRoaster:true}};
      });
  }

  saveRecipe(id, number, {dose, yieldGrams}, previous) {
    if (dose === undefined && yieldGrams === undefined) return;
    const grams = [dose === undefined ? previous?.dose ?? null : dose,
      yieldGrams === undefined ? previous?.yieldGrams ?? null : yieldGrams];
    if (grams.some(g => g !== null && (!Number.isFinite(g) || g <= 0 || g > 1000 || !Number.isInteger(g*10)))) {
      fail(400,'Use 0.1 to 1000 grams with at most one decimal place.');
    }
    this.sql.exec('INSERT OR REPLACE INTO recipes (coffee,number,dose,yieldGrams) VALUES (?,?,?,?)',id,number,...grams);
    // Older clients wrote two nulls on every save, even for untouched bags.
    if (grams.some(Boolean)) this.sql.exec('DELETE FROM cleared_recipes WHERE coffee=? AND number=?',id,number);
    else if (previous?.dose || previous?.yieldGrams || previous?.fromRoaster) {
      this.sql.exec('INSERT OR IGNORE INTO cleared_recipes VALUES (?,?)',id,number);
    }
  }

  photo(id,number,shelf = false) {
    if (!Number.isSafeInteger(number) || number < 1) fail(404, 'No photo.');
    const copy = shelf && this.sql.exec('SELECT photo FROM shelf_photos WHERE coffee=? AND number=?',id,number).toArray()[0];
    const row = copy || (number === 1 ? this.sql.exec('SELECT photo FROM bags WHERE id=?', id).toArray()[0]
      : this.sql.exec('SELECT photo FROM purchases WHERE coffee=? AND number=?',id,number).toArray()[0]);
    if (!row?.photo) fail(404, 'No photo.');
    return new Response(row.photo, {headers:{'content-type':'image/jpeg','Cache-Control':'private, no-store'}});
  }

  savePhoto(id, number, photo) {
    if (photo === undefined) return;
    this.labels.enrichment.invalidate(id,number);
    this.sql.exec('DELETE FROM purchase_print WHERE coffee=? AND number=?',id,number);
    this.sql.exec('DELETE FROM shelf_photos WHERE coffee=? AND number=?',id,number);
    if (number === 1) this.sql.exec('UPDATE bags SET photo=? WHERE id=?',jpeg(photo),id);
    else this.sql.exec('UPDATE purchases SET photo=? WHERE coffee=? AND number=?',jpeg(photo),id,number);
    this.labels.photoChanged(id,number,!!photo);
  }

  save(body, id, action) {
    const old = id && this.sql.exec('SELECT name,roaster,version,clicks,history,finished FROM bags WHERE id=?', id).toArray()[0];
    if (id && !old) fail(404, 'This coffee has been removed.');
    if (old && old.version !== body.version) fail(409, 'Another device changed this coffee. Close and reopen it before editing.');
    const purchases = old ? this.purchases(id) : [];
    const current = purchases.at(-1);
    const latest = current?.number ?? 1;
    const now = Date.now();
    if (action === 'label') return this.labels.household(id,body,current);
    if (action === 'purchase') {
      const purchased = day(body.purchased,'purchase',true);
      const roasted = day(body.roasted,'roast');
      if (!old.finished) fail(409,'Finish the current bag before adding another.');
      this.sql.exec('INSERT INTO purchases (coffee,number,purchased,roasted,photo) VALUES (?,?,?,?,?)',
        id, latest+1, purchased, roasted, jpeg(body.photo));
      this.sql.exec('UPDATE bags SET finished=0,updated=?,version=version+1 WHERE id=?',now,id);
      this.saveRecipe(id,latest+1,body);
      if (this.labels.access().enrichment) this.labels.enrichment.include(id,latest+1);
      this.labels.photoChanged(id,latest+1,!!body.photo);
      return;
    }
    const history = historyFor(old);
    if (action === 'brew') {
      if (body.remove !== undefined) {
        const index = history.findIndex(entry => entry.id === body.remove);
        if (index < 0) fail(404, 'Brew not found.');
        history.splice(index, 1);
      } else {
        recordBrew(history, body.brew, now, latest);
      }
      const clicks = history.find(entry => entry.goTo)?.clicks ?? null;
      this.sql.exec('UPDATE bags SET clicks=?,history=?,updated=?,version=version+1 WHERE id=?',
        clicks, JSON.stringify(history), now, id);
      return;
    }
    const values = fields(body);
    const number = body.bagNumber ?? latest;
    const selected = purchases.find(p => p.number === number);
    if (old ? !selected : number !== 1) fail(400,'Choose a valid bag.');
    const hasPhoto = purchases.some(p => p.image && (p.number !== number || body.photo === undefined));
    if (!values[0] && !body.photo && !hasPhoto) fail(400, 'Add a name or a photo first.');
    const purchased = day(body.purchased === undefined ? selected?.purchased : body.purchased,'purchase');
    const roasted = day(body.roasted === undefined ? selected?.roasted : body.roasted,'roast');
    const finishedOn = body.finished ? day(old?.finished ? current.finishedOn : body.finishedOn,'finish') : null;
    if (!old && body.brew) {
      recordBrew(history, body.brew, now, 1);
      if (body.clicks !== (history[0].goTo ? history[0].clicks : null)) fail(400, 'Check the go-to setting.');
    } else if (body.clicks !== old?.clicks) {
      for (const entry of history) entry.goTo = false;
      if (body.clicks !== null) history.unshift({id:token(), clicks:body.clicks, at:now, goTo:true, bagNumber:latest});
    }
    values.push(JSON.stringify(history), now);
    if (old) {
      if (values[0] !== old.name || values[1] !== old.roaster) {
        this.sql.exec('DELETE FROM roaster_jobs WHERE coffee=?',id);
      } else if (roasted !== selected.roasted || body.labelDetails !== undefined) {
        this.labels.enrichment.invalidate(id,number);
      }
      this.sql.exec(`UPDATE bags SET name=?,roaster=?,notes=?,clicks=?,finished=?,history=?,updated=?,version=version+1 WHERE id=?`, ...values, id);
      this.sql.exec('UPDATE purchases SET purchased=?,roasted=? WHERE coffee=? AND number=?',purchased,roasted,id,number);
      if (body.labelDetails !== undefined || body.netWeight !== undefined) {
        this.labels.editDetails(id,number,body.labelDetails,body.netWeight);
      }
    } else {
      id = this.sql.exec(`INSERT INTO bags (name,roaster,notes,clicks,finished,history,updated) VALUES (?,?,?,?,?,?,?) RETURNING id`, ...values).one().id;
      this.sql.exec('INSERT INTO purchases (coffee,number,purchased,roasted) VALUES (?,?,?,?)',id,1,purchased,roasted);
      if (this.labels.access().enrichment) this.labels.enrichment.include(id,1);
    }
    this.saveRecipe(id,number,body,selected);
    this.savePhoto(id,number,body.photo);
    if (body.finished !== !!old?.finished) {
      if (body.finished) this.labels.photoChanged(id,latest,false);
      this.sql.exec('UPDATE purchases SET finishedOn=?,finalClicks=? WHERE coffee=? AND number=?',
        finishedOn,body.finished ? body.clicks : null,id,latest);
    }
  }

  pair(code, preview) {
    const now = Date.now();
    const invite = this.ctx.storage.kv.get('invite');
    if (invite && code === invite.code && invite.until > now) {
      this.ctx.storage.kv.delete('invite');
    } else if (!this.env.HOUSEHOLD_CODE || code !== this.env.HOUSEHOLD_CODE) {
      fail(403, 'Incorrect or expired code. Check the code or request a new one.');
    }
    const session = token();
    this.sql.exec('DELETE FROM devices WHERE expires<=?', now);
    this.sql.exec('INSERT INTO devices VALUES (?,?)', session, now + 31536000000);
    return json({ paired:true }, 200, {
      'Set-Cookie': `doppio=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${preview ? '' : '; Secure'}`
    });
  }

  async fetch(req) {
    try {
      const url = new URL(req.url);
      const path = url.pathname;
      const post = req.method === 'POST';
      const preview = this.env.LOCAL_PREVIEW === 'yes';
      if (!post && req.method !== 'GET') fail(405, 'Unsupported method.');
      const upload = post && /^\/api\/muse\/jobs\/[a-f0-9]{32}\/shelf-photo$/.test(path);
      const contentType = req.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (post && contentType !== (upload ? 'image/jpeg' : 'application/json')) fail(415,upload ? 'Expected JPEG.' : 'Expected JSON.');
      if (post && Number(req.headers.get('content-length')) > 2_800_000) fail(413, 'Choose a smaller photo.');
      if (path.startsWith('/api/library/')) {
        if (post) fail(405,'The library is read-only.');
        await this.library.authorize(req,this.labels);
        if (path === '/api/library/coffees') return this.library.catalogue(url.searchParams.get('after') ?? '0');
        const detail = /^\/api\/library\/coffees\/([1-9]\d*)$/.exec(path);
        if (detail) return this.library.detail(Number(detail[1]),historyFor);
        fail(404,'Unknown library operation.');
      }
      if (path.startsWith('/api/muse/')) {
        if (!post && path === '/api/muse/status') return this.labels.status();
        const raw = upload ? await req.arrayBuffer() : post ? await req.text() : '';
        if (!upload && raw.length > 16000) fail(413,'Label draft too large.');
        await this.labels.authorize(req);
        const response = this.labels.connector(path,post,upload ? raw : post ? JSON.parse(raw) : null,(id,n)=>this.photo(id,n));
        if (post && path !== '/api/muse/enrichment/claim') this.revision = token();
        return response;
      }
      if (req.headers.has('authorization')) fail(403,'Use a paired device.');
      if (post && path === '/api/join') return this.pair((await req.json()).code, preview);

      if (!preview) {
        const session = req.headers.get('cookie')?.match(/(?:^|; )doppio=([a-f0-9]{32})/)?.[1];
        if (!session || !this.sql.exec('SELECT 1 FROM devices WHERE session=? AND expires>?', session, Date.now()).toArray().length) fail(401, 'Pair this phone.');
      }
      if (post && path === '/api/share') {
        const invite = {code:token().slice(0,12), until:Date.now() + 600000};
        this.ctx.storage.kv.put('invite', invite);
        return json({ ...invite, preview });
      }
      if (post && path === '/api/library-access') {
        const result = await this.library.configure(await req.json());
        this.revision = token();
        return json(result);
      }
      if (post && path === '/api/label-access') {
        const result = await this.labels.configure(await req.json());
        this.revision = token();
        return json({...result,...this.labels.access()});
      }
      const match = /^\/api\/bags\/([1-9]\d*)\/(photo|edit|purchase|brew|delete|label)$/.exec(path);
      const id = match && Number(match[1]);
      if (!post && match?.[2] === 'photo') {
        const requested = new URL(req.url).searchParams.get('bag');
        const number = requested === null ? this.purchases(id).findLast(p => p.image)?.number : Number(requested);
        return this.photo(id,number,new URL(req.url).searchParams.get('view') === 'shelf');
      }
      if (post && (path === '/api/bags' || ['edit','purchase','brew','delete','label'].includes(match?.[2]))) {
        const body = await req.json();
        if (match?.[2] === 'delete') {
          if (!this.sql.exec('DELETE FROM bags WHERE id=? AND version=?', id, body.version).rowsWritten) fail(409, 'Bag changed. Reopen it and try again.');
        } else {
          this.ctx.storage.transactionSync(() => this.save(body, id, match?.[2]));
        }
        this.revision = token();
      } else if (post || path !== '/api/shelf') fail(404, 'Not found.');
      if (req.headers.get('if-none-match') === `"${this.revision}"`) return new Response(null, {status:304});
      const bags = this.sql.exec(`SELECT id,name,roaster,notes,clicks,finished,
        history,updated,version FROM bags ORDER BY id DESC`).toArray().map(row => {
          const purchases = this.purchases(row.id);
          return {...row, purchases, ...this.labels.forShelf(row.id), image:Number(purchases.some(p => p.image)),
            finished: !!row.finished, history: historyFor(row)};
        });
      return json({ revision:this.revision, bags, preview, labelAccess:this.labels.access(),
        libraryAgents:this.library.agents() }, 200, {ETag:`"${this.revision}"`});
    } catch (error) {
      if (error instanceof Response) return error;
      if (error instanceof SyntaxError || error instanceof TypeError) return json({error:'Invalid request.'},400);
      throw error;
    }
  }
}

export default {
  fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', {status:404});
    if (url.pathname === '/api/muse/openapi.json' && req.method === 'GET') return json(specification(url.origin));
    if (url.pathname === '/api/library/openapi.json' && req.method === 'GET') return json(librarySpecification(url.origin));
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return json({error:'Unknown origin.'},403);
    return env.SHELF.getByName('household').fetch(req);
  }
};
