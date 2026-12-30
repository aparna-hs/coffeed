import test from 'node:test';
import assert from 'node:assert/strict';
import {unstable_dev} from 'wrangler';
import sharp from 'sharp';
import {parseGrind, setting} from '../public/grind.js';
import {blankLabel} from '../public/label-fields.js';

test('J-Ultra notation and click boundaries', () => {
  assert.equal(parseGrind(''), null);
  assert.equal(parseGrind('135'), 135);
  assert.equal(parseGrind('1.3.5'), 135);
  assert.equal(parseGrind('1.35'), 135);
  assert.equal(setting(parseGrind('1.9.9')+1), '2.0.0');
  assert.equal(setting(parseGrind('1.0.0')-1), '0.9.9');
  assert.equal(setting(0), '0.0.0');
  assert.equal(setting(499), '4.9.9');
  for (const bad of ['-1','500','1.0.0.0','1.99.9','abc']) assert.ok(Number.isNaN(parseGrind(bad)));
});

async function pairedPhones(t) {
  const secret = crypto.randomUUID();
  const worker = await unstable_dev('worker.js', {
    local:true, persist:false, port:0, inspectorPort:0, vars:{HOUSEHOLD_CODE:secret},
    experimental:{disableExperimentalWarning:true, disableDevRegistry:true, watch:false}
  });
  t.after(() => worker.stop());
  const request = (path, cookie = '', data, extra = {}) => worker.fetch('/api/'+path, {
    method:data ? 'POST' : 'GET', body:data && JSON.stringify(data),
    headers:{cookie,'content-type':'application/json',...extra}
  });
  async function join(code) {
    const r = await request('join','',{code});
    assert.equal(r.status,200);
    assert.match(r.headers.get('set-cookie'), /Secure/);
    return r.headers.get('set-cookie').split(';')[0];
  }
  assert.equal((await request('shelf')).status,401);
  const phoneA = await join(secret);
  const {code} = await (await request('share',phoneA,{})).json();
  const phoneB = await join(code);
  assert.notEqual(phoneA,phoneB);
  assert.equal((await request('join','',{code})).status,403);
  return {request,phoneA,phoneB,worker};
}

test('two paired phones share bags; edits cannot silently overwrite each other', async t => {
  const {request,phoneA,phoneB} = await pairedPhones(t);
  const bag = {clicks:135,finished:false};
  assert.equal((await request('bags',phoneA,bag)).status,400);
  assert.equal((await request('bags',phoneA,{...bag,name:'Test',clicks:-1})).status,400);
  const jpeg = [255,216,255,224,1,2,3,255,217];
  const photo = 'data:image/jpeg;base64,'+Buffer.from(jpeg).toString('base64');
  const {bags:[created]} = await (await request('bags',phoneA,{...bag,photo})).json();
  const endpoint = 'bags/'+created.id;
  assert.equal((await request(endpoint+'/photo')).status,401);
  assert.deepEqual([...new Uint8Array(await (await request(endpoint+'/photo',phoneB)).arrayBuffer())], jpeg);
  const r = await request('shelf',phoneB);
  assert.equal((await r.json()).bags[0].clicks,135);
  const etag = {'if-none-match':r.headers.get('etag')};
  assert.equal((await request('shelf',phoneA,undefined,etag)).status,304);
  const edit = { ...created, clicks:134, name:'Serra Alta' };
  assert.equal((await request(endpoint+'/edit',phoneB,edit)).status,200);
  assert.equal((await request(endpoint+'/edit',phoneA,created)).status,409);
  const {bags:[updated]} = await (await request('shelf',phoneA,undefined,etag)).json();
  assert.equal(updated.name,'Serra Alta');
  assert.deepEqual(updated.history.map(log=>log.clicks),[134,135]);
  assert.equal(updated.image,1);
  const brew = {clicks:134, date:'2026-09-20', rating:'good', note:'Smooth', label:'Everyday', goTo:true};
  const log = (data, version = updated.version) => request(endpoint+'/brew',phoneA,{version,...data});
  assert.equal((await request(endpoint+'/brew','',{brew,version:updated.version})).status,401);
  for (const invalid of [{date:'2026-02-30'},{date:''},{rating:'maybe'},{note:'x'.repeat(601)},
    {clicks:500},{clicks:null},{label:'x'.repeat(41)},{goTo:1}]) {
    assert.equal((await log({brew:{...brew,...invalid}})).status,400);
  }
  const readBag = async response => {
    assert.equal(response.status,200);
    return (await response.json()).bags[0];
  };
  const everyday = await readBag(await log({brew}));
  assert.equal(everyday.history.length,3);
  assert.equal((await log({brew})).status,409);
  const strong = {...brew,clicks:131,label:'Stronger',goTo:false,date:'2026-09-19'};
  const both = await readBag(await log({brew:strong},everyday.version));
  assert.equal(both.clicks,134);
  assert.equal(both.history[0].date,strong.date);
  assert.deepEqual(both.history.slice(0,2).map(b=>b.label),['Stronger','Everyday']);
  const trial = {clicks:131, date:brew.date, rating:'bad', note:'Bitter'};
  const tried = await readBag(await log({brew:trial},both.version));
  assert.equal(tried.clicks,134);
  assert.equal(tried.history[0].note,'Bitter');
  assert.equal(tried.history[0].rating,'bad');
  const picked = await readBag(await log({brew:{...both.history[0],goTo:true,note:'Great with milk'}},tried.version));
  assert.equal(picked.clicks,131);
  assert.equal(picked.history.length,5);
  assert.equal(picked.history.filter(b=>b.goTo).length,1);
  assert.equal(picked.history[1].note,'Great with milk');
  assert.equal(picked.history[2].label,'Everyday');
  const removed = await readBag(await log({remove:tried.history[0].id},picked.version));
  assert.deepEqual(removed.history,picked.history.slice(1));
  assert.equal((await log({remove:'missing'},removed.version)).status,404);
  let latest = removed;
  for (let i=0; i<31; i++) latest = await readBag(await log({brew:trial},latest.version));
  assert.equal(latest.history.length,35);
  assert.equal(latest.clicks,131);
  const archived = await readBag(await request(endpoint+'/edit',phoneB,{...latest,finished:true,notes:'Bag notes'}));
  assert.deepEqual(archived.history,latest.history);
  assert.deepEqual(await readBag(await request('shelf',phoneA)),archived);
  assert.deepEqual([...new Uint8Array(await (await request(endpoint+'/photo',phoneB)).arrayBuffer())], jpeg);
  const first = await readBag(await request('bags',phoneB,{...bag,name:'Second bag',clicks:null,brew:trial}));
  assert.equal(first.clicks,null);
  assert.equal(first.history[0].clicks,131);
  assert.equal((await request(endpoint+'/delete',phoneA,archived)).status,200);
  assert.deepEqual((await (await request('shelf',phoneB)).json()).bags.map(b=>b.name), ['Second bag']);
});

test('label access is separate from pairing and limited to one queued original and draft', async t => {
  const {request,phoneA,phoneB} = await pairedPhones(t);
  const spec = await (await request('muse/openapi.json')).json();
  assert.deepEqual(Object.values(spec.paths).flatMap(path=>Object.values(path).map(op=>op.operationId)),
    ['list_pending_bags','claim_next_bag','get_bag_photo','submit_shelf_photo','submit_bag_details']);
  const ok = async response => {
    assert.equal(response.status,200);
    return response.json();
  };
  const config = action => request('label-access',phoneA,{action});
  assert.equal((await request('label-access','',{action:'enable'})).status,401);
  assert.deepEqual((await ok(await request('shelf',phoneA))).labelAccess,{enabled:false,auto:false,hook:false});
  const {key} = await ok(await config('enable'));
  assert.ok(key && key.length>40);
  assert.equal((await config('enable')).status,409);
  const auth = {authorization:'Bearer '+key};
  const agent = (path,body)=>request('muse/'+path,'',body,auth);
  const pending = async () => (await ok(await agent('pending'))).pending;
  assert.equal((await request('muse/pending',phoneA)).status,401);
  assert.equal((await request('muse/pending','',undefined,{authorization:'Bearer cfd_'+'0'.repeat(64)})).status,401);
  for(const route of ['shelf','bags/1/photo']) assert.equal((await request(route,'',undefined,auth)).status,403);
  assert.equal((await request('label-access','',{action:'enable'},auth)).status,403);
  const picture = n => 'data:image/jpeg;base64,'+Buffer.from([255,216,255,224,n,255,217]).toString('base64');
  const original = {clicks:136,finished:false,notes:'Private note',photo:picture(1),roaster:'Already set',
    brew:{date:'2026-02-02',clicks:136,note:'Private brew',goTo:true}};
  const {bags:[first]} = await ok(await request('bags',phoneA,original));
  const path = `bags/${first.id}/`;
  const household = (action,extra={}) => request(path+'label',phoneA,{version:first.version,action,...extra});
  assert.deepEqual(await pending(),[]);
  const queued = (await ok(await household('queue'))).bags[0];
  const job = queued.labelJob.job;
  assert.deepEqual(await pending(),[job]);
  const target = `jobs/${job}/`;
  assert.equal((await household('queue')).status,409);
  const photo = await agent(target+'photo');
  assert.equal(photo.headers.get('content-type'),'image/jpeg');
  assert.equal('data:image/jpeg;base64,'+Buffer.from(await photo.arrayBuffer()).toString('base64'),original.photo);
  const details = blankLabel();
  Object.assign(details.coffee,{name:'Hill',roaster:'Different',coffee_type:'Single Origin',tasting_notes:['pear','plum'],origin:'Peru'});
  Object.assign(details.bag,{roast_date:'2026-01-30',net_weight:'250 g'});
  const submit = value => agent(target+'draft',value);
  for(const bad of [{},null,{...details,clicks:1},{...details,bag:{...details.bag,roast_date:'2026-02-30'}},
    {...details,bag:{...details.bag,purchased:'2026-01-01'}},{...details,coffee:{...details.coffee,notes:'no'}},
    {...details,coffee:{...details.coffee,tasting_notes:'no'}},{...details,coffee:{...details.coffee,name:'x'.repeat(101)}}]) {
    const response = await submit(bad);
    assert.equal(response.status,bad===null?404:400);
  }
  const initialShelf = await request('shelf',phoneB);
  assert.ok(!(await initialShelf.text()).includes(key));
  assert.deepEqual(await ok(await submit(details)),{submitted:true});
  assert.deepEqual(await pending(),[]);
  assert.equal((await agent(target+'photo')).status,409);
  assert.deepEqual(await ok(await submit(details)),{submitted:true});
  assert.equal((await submit(blankLabel())).status,409);
  const {bags:[review]} = await ok(await request('shelf',phoneB,undefined,{'if-none-match':initialShelf.headers.get('etag')}));
  assert.deepEqual(review.labelJob.draft,details);
  assert.equal(review.name,'');
  assert.equal(review.purchases[0].roasted,null);
  assert.equal((await household('cancel',{job})).status,409);
  const corrected = structuredClone(details);
  corrected.coffee.name = 'Hilltop';
  const saved = (await ok(await household('apply',{job,details:corrected}))).bags[0];
  assert.equal(saved.name,'Hilltop');
  assert.equal(saved.roaster,original.roaster);
  assert.equal(saved.notes,original.notes);
  assert.deepEqual(saved.history,first.history);
  assert.equal(saved.clicks,136);
  assert.deepEqual(saved.label,{coffee_type:'Single Origin',origin:'Peru',tasting_notes:['pear','plum']});
  assert.equal(saved.purchases[0].netWeight,'250 g');
  assert.equal(saved.purchases[0].roasted,'2026-01-30');
  assert.equal(saved.labelJob,null);
  assert.equal((await household('apply',{job,details})).status,409);
  assert.equal((await submit(details)).status,404);
});

test('opt-in label requests follow physical photos, never an inherited cover', async t => {
  const {request,phoneA} = await pairedPhones(t);
  const household = async (path,body) => {
    const r = await request(path,phoneA,body);
    assert.equal(r.status,200);
    return r.json();
  };
  const {key} = await household('label-access',{action:'enable'});
  const agent = (path,data)=>request('muse/'+path,'',data,{authorization:'Bearer '+key});
  await household('label-access',{action:'auto',auto:true});
  const photo = 'data:image/jpeg;base64,/9j/4AE=';
  const {bags:[initial]} = await household('bags',{name:'Sample',photo,finished:false,clicks:null});
  const path = `bags/${initial.id}/`;
  const edit = async (bag,change) => (await household(path+'edit',{...bag,...change})).bags[0];
  const replacement = await edit(initial,{photo:'data:image/jpeg;base64,/9j/4AI='});
  assert.notEqual(replacement.labelJob.job,initial.labelJob.job);
  assert.equal((await agent('jobs/'+initial.labelJob.job+'/draft',blankLabel())).status,404);
  const finished = await edit(replacement,{finished:true});
  assert.equal(finished.labelJob,null);
  const buy = async (bag,extra={}) => (await household(path+'purchase',{version:bag.version,purchased:'2026-09-01',...extra})).bags[0];
  const inherited = await buy(finished);
  assert.equal(inherited.image,1);
  assert.equal(inherited.labelJob,null);
  assert.equal((await request(path+'label',phoneA,{action:'queue',version:inherited.version})).status,409);
  const third = await buy(await edit(inherited,{finished:true}),{photo});
  assert.equal(third.labelJob.number,3);
  const job = third.labelJob.job;
  assert.equal((await agent('jobs/'+job+'/draft',blankLabel())).status,200);
  const autoFilled = (await household('shelf')).bags.find(bag=>bag.id===third.id);
  assert.equal(autoFilled.labelJob,null);
  await household('label-access',{action:'auto',auto:false});
  const queued = await household(path+'label',{action:'queue',version:autoFilled.version});
  const current = queued.bags[0].labelJob.job;
  const cancelled = await household(path+'label',{action:'cancel',version:queued.bags[0].version,job:current});
  assert.equal((await agent('jobs/'+current+'/photo')).status,404);
  await household(path+'label',{action:'queue',version:cancelled.bags[0].version});
  await household('label-access',{action:'revoke'});
  assert.equal((await agent('pending')).status,401);
  assert.equal((await household('shelf')).bags[0].labelJob,null);
  await household('label-access',{action:'enable'});
  assert.equal((await agent('pending')).status,401);
});

test('Muse status and claims reveal work only through private authenticated handles', async t => {
  const {request,phoneA} = await pairedPhones(t);
  const ok = async response => {
    assert.equal(response.status,200);
    return response.json();
  };
  const picture = n => 'data:image/jpeg;base64,'+Buffer.from([255,216,255,224,n,255,217]).toString('base64');
  const status = async () => {
    const response = await request('muse/status');
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/\bno-store\b/);
    return response.json();
  };
  const {key} = await ok(await request('label-access',phoneA,{action:'enable'}));
  const auth = {authorization:'Bearer '+key};
  const agent = (path,body)=>request('muse/'+path,'',body,auth);
  const claim = () => agent('claim',{});
  const shelfBag = async name => {
    const {bags} = await ok(await request('shelf',phoneA));
    return bags.find(bag=>bag.name===name);
  };
  const saveBag = async (name,n) => {
    await ok(await request('bags',phoneA,{name,clicks:null,finished:false,photo:picture(n)}));
    return shelfBag(name);
  };
  assert.deepEqual(await status(),{pending:false});
  await ok(await request('label-access',phoneA,{action:'auto',auto:true}));
  const first = await saveBag('Before hook',1);
  assert.deepEqual(await status(),{pending:false});
  await ok(await request('label-access',phoneA,{action:'auto',auto:true,hook:true}));
  assert.deepEqual(await status(),{pending:true});
  const claims = await Promise.all([claim(),claim()].map(p=>p.then(ok)));
  const won = claims.map(c=>c.job).filter(job=>typeof job==='string');
  assert.equal(won.length,1);
  assert.ok(claims.some(c=>c.job===null));
  const [job] = won;
  assert.match(job,/^[a-f0-9]{32}$/);
  assert.deepEqual(await status(),{pending:false});
  assert.equal((await agent('jobs/'+first.labelJob.job+'/photo')).status,404);
  await saveBag('Third',3);
  assert.deepEqual(await status(),{pending:true});
  const thirdJob = (await ok(await claim())).job;
  assert.match(thirdJob,/^[a-f0-9]{32}$/);
  assert.deepEqual(await status(),{pending:false});
  const photo = await agent('jobs/'+job+'/photo');
  assert.equal(photo.status,200);
  assert.equal(photo.headers.get('content-type'),'image/jpeg');
  assert.equal('data:image/jpeg;base64,'+Buffer.from(await photo.arrayBuffer()).toString('base64'),picture(1));
  const details = blankLabel();
  Object.assign(details.coffee,{name:'Hill',coffee_type:'Single Origin',origin:'Peru'});
  const submit = () => agent('jobs/'+job+'/draft',details);
  assert.deepEqual(await ok(await submit()),{submitted:true});
  const applied = await shelfBag('Before hook');
  assert.equal(applied.label.origin,'Peru');
  assert.equal(applied.labelJob,null);
  assert.equal(applied.name,'Before hook');
  const settled = JSON.stringify(applied);
  assert.deepEqual(await ok(await submit()),{submitted:true});
  assert.equal(JSON.stringify(await shelfBag('Before hook')),settled);
  const third = await shelfBag('Third');
  assert.notEqual(third.labelJob.job,thirdJob);
  const cancelled = await request('bags/'+third.id+'/label',phoneA,{version:third.version,action:'cancel',job:third.labelJob.job});
  assert.equal(cancelled.status,200);
  assert.equal((await agent('jobs/'+thirdJob+'/photo')).status,404);
  assert.equal((await agent('jobs/'+thirdJob+'/draft',details)).status,404);
  assert.equal((await request('muse/claim','',{})).status,401);
  assert.equal((await request('muse/claim',phoneA,{})).status,401);
  await saveBag('New photo',4);
  assert.deepEqual(await status(),{pending:true});
  await ok(await request('label-access',phoneA,{action:'revoke'}));
  assert.deepEqual(await status(),{pending:false});
  assert.equal((await claim()).status,401);
  assert.equal((await request('muse/claim','',{},{authorization:'Bearer cfd_'+'0'.repeat(64)})).status,401);
});

test('claimed shelf JPEG stays separate from its original and follows only that purchase', async t => {
  const {request,phoneA,phoneB,worker} = await pairedPhones(t);
  const ok = async r => {
    const result = await r;
    assert.equal(result.status,200);
    return result.json();
  };
  const household = (path,data)=>ok(request(path,phoneA,data));
  const {key} = await household('label-access',{action:'enable'});
  const auth = {authorization:'Bearer '+key};
  await household('label-access',{action:'auto',auto:true,hook:true});
  const image = (width,height,background)=>sharp({create:{width,height,channels:3,background}}).jpeg().toBuffer();
  const original = await image(450,600,'green');
  const copy = await image(1200,1560,'beige');
  const data = bytes=>'data:image/jpeg;base64,'+bytes.toString('base64');
  const {bags:[bag]} = await household('bags',{photo:data(original),clicks:null,finished:false});
  const path = 'bags/'+bag.id+'/';
  const agent = (route,body)=>request('muse/'+route,'',body,auth);
  const upload = (job,body,headers=auth)=>worker.fetch('/api/muse/jobs/'+job+'/shelf-photo',{
    method:'POST',headers:{...headers,'content-type':'image/jpeg'},body
  });
  const check = async (response,expected)=>{
    const r = await response;
    assert.equal(r.status,200);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),expected);
  };
  const display = (query='')=>request(path+'photo?view=shelf'+query,phoneB);
  await check(display(),original);
  assert.equal((await upload(bag.labelJob.job,copy)).status,409);
  const {job} = await ok(agent('claim',{}));
  assert.equal((await upload(job,copy,{cookie:phoneA})).status,401);
  assert.equal((await upload(job,original)).status,400);
  assert.equal((await upload(job,Buffer.alloc(1900001))).status,413);
  assert.equal((await upload(job,copy.subarray(0,80))).status,400);
  assert.deepEqual(await ok(upload(job,copy)),{stored:true});
  assert.deepEqual(await ok(upload(job,copy)),{stored:true});
  await check(agent('jobs/'+job+'/photo'),original);
  await check(display(),copy);
  await check(request(path+'photo',phoneB),original);
  assert.equal((await request(path+'photo?view=shelf')).status,401);
  const details = blankLabel();
  details.coffee.name = 'Test';
  await ok(agent('jobs/'+job+'/draft',details));
  assert.equal((await upload(job,copy)).status,409);
  const [saved] = (await household('shelf')).bags;
  assert.equal(saved.labelJob,null);
  assert.equal(saved.name,'Test');
  const [finished] = (await household(path+'edit',{...saved,finished:true})).bags;
  await household(path+'purchase',{version:finished.version,purchased:'2026-12-01',photo:data(original)});
  await check(display('&bag=1'),copy);
  await check(display(),original);
  const next = await ok(agent('claim',{}));
  const submit = ()=>ok(agent('jobs/'+next.job+'/draft',details));
  await check(agent('jobs/'+next.job+'/photo'),original);
  details.bag.net_weight = '250 g';
  await submit();
  const [labeled] = (await household('shelf')).bags;
  assert.equal(labeled.purchases[1].netWeight,'250 g');
  assert.equal(labeled.labelJob,null);
  assert.deepEqual(await ok(request('muse/status')),{pending:false});
  assert.equal((await ok(agent('claim',{}))).job,null);
  assert.equal((await agent('jobs/'+next.job+'/photo')).status,409);
  await check(display(),original);
  const [corrected] = (await household(path+'edit',{...labeled,name:'My correction'})).bags;
  const beforeCopy = await request('shelf',phoneB);
  const tag = beforeCopy.headers.get('etag');
  await ok(upload(next.job,copy));
  assert.equal((await request('shelf',phoneB,undefined,{'if-none-match':tag})).status,200);
  await check(display(),copy);
  await check(request(path+'photo',phoneB),original);
  await submit();
  assert.equal((await upload(next.job,original)).status,409);
  assert.deepEqual((await household('shelf')).bags[0],corrected);
  await household(path+'edit',{...corrected,photo:data(original)});
  await check(display(),original);
  assert.equal((await upload(next.job,copy)).status,404);
  await check(display('&bag=1'),copy);
  const late = await ok(agent('claim',{}));
  await ok(agent('jobs/'+late.job+'/draft',details));
  const [latest] = (await household('shelf')).bags;
  await household(path+'edit',{...latest,photo:data(original)});
  assert.equal((await upload(late.job,copy)).status,404);
  await check(display(),original);

  const manual = await ok(agent('claim',{}));
  await household('label-access',{action:'auto',auto:false});
  await ok(agent('jobs/'+manual.job+'/draft',details));
  const [review] = (await household('shelf')).bags;
  await household(path+'label',{version:review.version,action:'apply',job:review.labelJob.job,details});
  assert.equal((await agent('jobs/'+manual.job+'/photo')).status,404);
  await ok(upload(manual.job,copy));
  await check(display(),copy);
  assert.equal((await upload(manual.job,copy)).status,404);
});

test('physical bags keep separate photos, dates and brews in one coffee journal', async t => {
  const {request,phoneA,phoneB} = await pairedPhones(t);
  const jpeg = n => 'data:image/jpeg;base64,'+Buffer.from([255,216,255,224,n,255,217]).toString('base64');
  const initial = {name:'Test coffee',roaster:'Test roaster',notes:'Shared',clicks:145,finished:false,
    purchased:'2026-01-03',roasted:'2025-12-27',photo:jpeg(1),brew:{clicks:145,date:'2026-01-04',goTo:true}};
  const one = async response => {
    assert.equal(response.status,200);
    const {bags} = await response.json();
    assert.equal(bags.length,1);
    return bags[0];
  };
  const coffee = await one(await request('bags',phoneA,initial));
  const path = `bags/${coffee.id}/`;
  const write = (action,body) => request(path+action,phoneB,body);
  const readPhoto = async (query, expected) => {
    const result = await request(path+'photo'+query,phoneA);
    assert.equal(result.status,200);
    assert.equal('data:image/jpeg;base64,'+Buffer.from(await result.arrayBuffer()).toString('base64'),jpeg(expected));
  };
  assert.equal(coffee.history[0].bagNumber,1);
  const newBag = {purchased:'2026-03-15',roasted:'2026-03-10',photo:jpeg(2)};
  assert.equal((await write('purchase',{...newBag,version:coffee.version})).status,409);
  const finished = await one(await write('edit',{...coffee,finished:true,finishedOn:'2026-01-20'}));
  assert.equal(finished.purchases[0].finishedOn,'2026-01-20');
  const buy = data => write('purchase',{...newBag,version:finished.version,...data});
  assert.equal((await request(path+'purchase','',newBag)).status,401);
  for (const invalid of [{purchased:''},{purchased:'not a date'},{roasted:'2026-02-29'},{photo:'no'}]) {
    assert.equal((await buy(invalid)).status,400);
  }
  const again = await one(await buy());
  assert.equal((await buy()).status,409);
  assert.equal(again.finished,false);
  assert.equal(again.id,coffee.id);
  assert.equal(again.clicks,145);
  assert.equal(again.notes,'Shared');
  assert.deepEqual(again.history,coffee.history);
  assert.deepEqual(again.purchases,[
    {number:1,purchased:initial.purchased,roasted:initial.roasted,finishedOn:'2026-01-20',image:1,finalClicks:145},
    {number:2,purchased:newBag.purchased,roasted:newBag.roasted,finishedOn:null,image:1,finalClicks:null}
  ]);
  assert.equal((await request(path+'photo?bag=2')).status,401);
  await readPhoto('?bag=1',1);
  await readPhoto('?bag=2',2);
  await readPhoto('',2);
  const trial = {date:'2026-03-19',clicks:143,goTo:true};
  assert.equal((await write('brew',{version:again.version,brew:{...trial,bagNumber:3}})).status,400);
  const logged = await one(await write('brew',{version:again.version,brew:trial}));
  assert.equal(logged.clicks,143);
  assert.deepEqual(logged.history.map(b=>b.bagNumber),[2,1]);
  assert.equal(logged.purchases[0].finalClicks,145);
  const backdated = await one(await write('brew',{version:logged.version,
    brew:{id:logged.history[1].id,date:'2026-01-05',clicks:145,note:'First bag'}}));
  assert.equal(backdated.history[1].bagNumber,1);
  const fixed = await one(await write('edit',{...backdated,bagNumber:1,roasted:'2025-12-26',photo:jpeg(3)}));
  assert.equal(fixed.purchases[0].roasted,'2025-12-26');
  assert.deepEqual(fixed.purchases[1],again.purchases[1]);
  await readPhoto('?bag=1',3);
  await readPhoto('',2);
  const empty = await one(await write('edit',{...fixed,photo:null,finished:true,finishedOn:'2026-04-10'}));
  assert.equal((await request(path+'photo?bag=2',phoneA)).status,404);
  await readPhoto('',3);
  const third = await one(await write('purchase',{version:empty.version,purchased:'2026-06-01'}));
  assert.equal(third.purchases.length,3);
  assert.equal(third.purchases[2].roasted,null);
  assert.equal(third.purchases[2].image,0);
  assert.equal(third.image,1);
  assert.equal(third.history.length,2);
  assert.equal(third.clicks,143);
  assert.equal((await write('edit',{...third,photo:'broken',name:'Wrong'})).status,400);
  assert.deepEqual(await one(await request('shelf',phoneA)),third);
  assert.equal((await write('delete',{version:third.version})).status,200);
  assert.equal((await request(path+'photo?bag=1',phoneA)).status,404);
});

test('photo-only auto label fills blanks only and retries leave the bag unchanged', async t => {
  const {request,phoneA} = await pairedPhones(t);
  const ok = async response => {
    assert.equal(response.status,200);
    return response.json();
  };
  const shelf = async () => (await ok(await request('shelf',phoneA))).bags;
  const {key} = await ok(await request('label-access',phoneA,{action:'enable'}));
  await ok(await request('label-access',phoneA,{action:'auto',auto:true}));
  const agent = (path,body)=>request('muse/'+path,'',body,{authorization:'Bearer '+key});
  const picture = n => 'data:image/jpeg;base64,'+Buffer.from([255,216,255,224,n,255,217]).toString('base64');
  const saveNew = async data => {
    const before = new Set((await shelf()).map(bag=>bag.id));
    await ok(await request('bags',phoneA,data));
    const added = (await shelf()).filter(bag=>!before.has(bag.id));
    assert.equal(added.length,1);
    return added[0];
  };
  const submitDraft = (bag,details) => agent('jobs/'+bag.labelJob.job+'/draft',details);
  const chimney = blankLabel();
  Object.assign(chimney.coffee,{name:'GUATEMALA',roaster:'CHIMNEY FIRE COFFEE',coffee_type:'SINGLE ORIGIN',
    origin:'GUATEMALA',roast_level:'3/5',tasting_notes:['DARK CHOCOLATE','ORANGE','SMOOTH']});

  const photoOnly = await saveNew({clicks:null,finished:false,photo:picture(7)});
  assert.equal(photoOnly.name,'');
  assert.deepEqual(await ok(await submitDraft(photoOnly,chimney)),{submitted:true});
  const filled = (await shelf()).find(bag=>bag.id===photoOnly.id);
  assert.equal(filled.labelJob,null);
  assert.equal(filled.name,'Guatemala');
  assert.equal(filled.roaster,'Chimney Fire Coffee');
  assert.deepEqual(filled.label,{coffee_type:'Single origin',origin:'Guatemala',roast_level:'3/5',
    tasting_notes:['Dark chocolate','Orange','Smooth']});
  const settled = JSON.stringify(filled);
  assert.deepEqual(await ok(await submitDraft(photoOnly,chimney)),{submitted:true});
  assert.equal(JSON.stringify((await shelf()).find(bag=>bag.id===photoOnly.id)),settled);
  const edit = change => request('bags/'+filled.id+'/edit',phoneA,{...filled,...change});
  const {bags:[edited]} = await ok(await edit({labelDetails:{origin:'Huehuetenango',roast_level:null},netWeight:'250 g'}));
  assert.equal(edited.label.origin,'Huehuetenango');
  assert.equal(edited.label.roast_level,undefined);
  assert.deepEqual(edited.label.tasting_notes,filled.label.tasting_notes);
  assert.equal(edited.purchases[0].netWeight,'250 g');
  assert.equal((await edit({labelDetails:{origin:'Stale'}})).status,409);
  await ok(await submitDraft(photoOnly,chimney));
  assert.deepEqual((await shelf())[0],edited);

  const brew = {clicks:140,date:'2026-04-01',rating:'good',note:'Keep',goTo:true};
  const existing = await saveNew({name:'Keep me',roaster:'Existing roaster',notes:'Mine',clicks:140,
    finished:false,photo:picture(8),brew});
  assert.deepEqual(await ok(await submitDraft(existing,chimney)),{submitted:true});
  const kept = (await shelf()).find(bag=>bag.id===existing.id);
  assert.equal(kept.name,'Keep me');
  assert.equal(kept.roaster,'Existing roaster');
  assert.equal(kept.notes,'Mine');
  assert.equal(kept.clicks,140);
  assert.deepEqual(kept.history,existing.history);
  assert.equal(kept.label.origin,'Guatemala');
  assert.equal(kept.labelJob,null);
});
