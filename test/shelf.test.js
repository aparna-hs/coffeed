import test from 'node:test';
import assert from 'node:assert/strict';
import {unstable_dev} from 'wrangler';
import sharp from 'sharp';
import {parseGrind, predictedGrind, setting} from '../public/grind.js';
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

const roasterResult = {matched:true,url:'https://example.org/espresso',seasonal:false,story:'A cooperative lot.',
  recipe:{dose:19,yieldGrams:null,ratio:2,seconds:'28-32',temperatureC:'94-94.5'}};

async function researchShelf(t) {
  const {request,phoneA,phoneB,worker} = await pairedPhones(t);
  const ok = async promise => {
    const response = await promise;
    assert.equal(response.status,200);
    return response.json();
  };
  const household = (path,data)=>ok(request(path,phoneA,data));
  const {key} = await household('label-access',{action:'enable'});
  const muse = (path,data)=>request('muse/'+path,'',data,{authorization:'Bearer '+key});
  const toggle = enrichment=>household('label-access',{action:'enrichment',enrichment});
  const claim = ()=>ok(muse('enrichment/claim',{}));
  const submit = (job,data)=>muse('enrichment/'+job,data);
  const status = async ()=>(await ok(request('muse/status'))).pending;
  const uploadPhoto = (job,body)=>worker.fetch('/api/muse/jobs/'+job+'/shelf-photo',{
    method:'POST',body,headers:{authorization:'Bearer '+key,'content-type':'image/jpeg'}});
  return {ok,household,muse,toggle,claim,submit,status,request,phoneB,uploadPhoto};
}

test('new labels get their own lookup before the photo; predictions are not brews', async t => {
  const {ok,household,muse,claim,submit,status,uploadPhoto,request,phoneB} = await researchShelf(t);
  await household('label-access',{action:'auto',auto:true,hook:true});
  const base = {finished:false,clicks:null,roaster:'Sample',notes:'Private'};
  for (const [name,dose,yieldGrams,clicks,seconds] of [['One',18.5,37,152,28],['Two',17,42,128,29]]) {
    await household('bags',{...base,name,dose,yieldGrams,
      brew:{date:'2026-05-12',note:'Private brew',label:'Private label',clicks,seconds}});
  }
  const enable = await household('label-access',{action:'enrichment',enrichment:true,measurements:true});
  assert.equal(Object.hasOwn(enable,'canBackfill'),false);
  assert.equal((await request('label-access',phoneB,{action:'backfill'})).status,400);
  assert.equal(await status(),false);
  assert.deepEqual(await claim(),{job:null});
  const photo = 'data:image/jpeg;base64,/9j/AA==';
  const [target] = (await household('bags',{...base,photo,dose:17,yieldGrams:42})).bags;
  const label = await ok(muse('claim',{}));
  const scoped = afterLabel => ok(muse('enrichment/claim',{afterLabel}));
  assert.deepEqual(await scoped(label.job),{job:null});
  const details = blankLabel();
  details.coffee.name = 'New edition';
  await ok(muse('jobs/'+label.job+'/draft',details));
  await household('bags',{...base,name:'Other due bag',photo});
  assert.deepEqual(await claim(),{job:null,labelsPending:true});
  assert.deepEqual(await scoped('f'.repeat(32)),{job:null});
  const research = await scoped(label.job);
  assert.equal(research.coffee.name,'New edition');
  assert.deepEqual(research.grind,{target:{dose:17,yieldGrams:42},history:[
    {dose:17,yieldGrams:42,clicks:128,seconds:29},{dose:18.5,yieldGrams:37,clicks:152,seconds:28}
  ]});
  assert.equal(JSON.stringify(research).includes('Private'),false);
  assert.deepEqual(await scoped(label.job),{job:null});
  const prediction = {clicks:128,dose:17,yieldGrams:42,reason:'A similar shot took 29 s.'};
  for (const invalid of [{clicks:500},{clicks:'128'},{reason:''},{note:'private'}]) {
    assert.equal((await submit(research.job,{...roasterResult,prediction:{...prediction,...invalid}})).status,400);
  }
  await ok(submit(research.job,{...roasterResult,prediction}));
  const jpeg = await sharp({create:{width:1200,height:1560,channels:3,background:'white'}}).jpeg().toBuffer();
  assert.deepEqual(await ok(uploadPhoto(label.job,jpeg)),{stored:true});
  const get = async ()=>(await household('shelf')).bags.find(bag=>bag.id===target.id);
  const predicted = await get();
  assert.equal(setting(predictedGrind(predicted,predicted.purchases[0]).clicks),'1.2.8');
  assert.equal(predictedGrind(predicted,{dose:17,yieldGrams:34}),null);
  assert.deepEqual(predicted.history,[]);
  assert.equal(predicted.clicks,null);
  await household(`bags/${target.id}/brew`,{version:predicted.version,brew:{date:'2026-06-01',clicks:115,seconds:29,rating:'bad'}});
  const brewed = await get();
  assert.equal(predictedGrind(brewed,brewed.purchases[0]),null);
  assert.equal(brewed.history.length,1);
  assert.equal(brewed.history[0].clicks,115);
  assert.equal(brewed.history[0].rating,'bad');
  assert.deepEqual(brewed.purchases[0].enrichment,predicted.purchases[0].enrichment);
  const {key} = await household('library-access',{action:'create',name:'Reference reader'});
  const library = await ok(request(`library/coffees/${target.id}`,'',undefined,{authorization:'Bearer '+key}));
  assert.deepEqual(library.purchases[0].enrichment,predicted.purchases[0].enrichment);
  const other = await ok(muse('claim',{}));
  await ok(muse('jobs/'+other.job+'/draft',details));
  const otherLookup = await claim();
  await ok(submit(otherLookup.job,{matched:false}));
  assert.equal(await status(),false);
  assert.deepEqual(await claim(),{job:null});
});

test('enabling research skips existing bags, even after edits, but includes a new purchase',async t=>{
  const {household,claim,status,toggle} = await researchShelf(t);
  const old = {name:'Existing',roaster:'Sample',finished:false,clicks:null};
  const [first] = (await household('bags',old)).bags;
  const path = `bags/${first.id}/`;
  await household('label-access',{action:'auto',auto:true,hook:true});
  await toggle(true);
  assert.equal(await status(),false);
  const [finished] = (await household(path+'edit',{...old,version:first.version,finished:true,
    name:'Corrected',finishedOn:'2026-02-01'})).bags;
  assert.deepEqual(await claim(),{job:null});
  await household(path+'purchase',{version:finished.version,purchased:'2026-02-02',roasted:'2026-01-29'});
  assert.equal(await status(),true);
  assert.equal((await claim()).bag.roast_date,'2026-01-29');
  assert.deepEqual(await claim(),{job:null});
  await toggle(false);
  await toggle(true);
  assert.deepEqual(await claim(),{job:null});
});

test('roaster lookup protects user recipes on separate purchases and respects opt-out', async t => {
  const {ok,household,toggle,claim,submit,status,request,phoneB} = await researchShelf(t);
  const base = {name:'Garden',roaster:'Sample',finished:false,clicks:135,notes:'Private'};
  await household('label-access',{action:'auto',auto:true,hook:true});
  assert.equal(await status(),false);
  assert.deepEqual(await claim(),{job:null});
  await toggle(true);
  const [first] = (await household('bags',{...base,dose:18,roasted:'2026-01-04'})).bags;
  const path = `bags/${first.id}/`;
  const edit = async (bag,data)=>(await household(path+'edit',{...base,version:bag.version,...data})).bags[0];
  const finished = await edit(first,{finished:true,finishedOn:'2026-03-12'});
  let [current] = (await household(path+'purchase',{version:finished.version,purchased:'2026-04-01'})).bags;
  assert.equal((await request('muse/enrichment/claim',phoneB,{})).status,401);
  assert.equal((await request('label-access','',{action:'enrichment',enrichment:true})).status,401);
  assert.equal(await status(),true);
  const [a,b] = await Promise.all([claim(),claim()]);
  assert.ok(a.job && b.job && a.job !== b.job);
  const older = a.bag.roast_date ? a : b;
  const latest = older === a ? b : a;
  assert.deepEqual(older,{job:older.job,coffee:{name:'Garden',roaster:'Sample'},bag:{roast_date:'2026-01-04',printed:null}});
  assert.equal(latest.bag.printed,null);
  assert.deepEqual(await claim(),{job:null});
  assert.equal(await status(),false);
  await ok(submit(older.job,roasterResult));
  const latestRecipe = {...roasterResult,recipe:{...roasterResult.recipe,dose:17,yieldGrams:35,ratio:null}};
  const tag = (await request('shelf',phoneB)).headers.get('etag');
  for (const bad of [{url:'javascript:alert(1)'},{recipe:{...latestRecipe.recipe,dose:0}},{notes:'not allowed'},
    {url:'https://example.org:8443/'},{story:'z'.repeat(401)},{recipe:{...latestRecipe.recipe,seconds:'110-90'}}]) {
    assert.equal((await submit(latest.job,{...latestRecipe,...bad})).status,400);
  }
  await ok(submit(latest.job,latestRecipe));
  await ok(submit(latest.job,latestRecipe));
  assert.equal((await submit(latest.job,{matched:false})).status,409);
  const [enriched] = (await ok(request('shelf',phoneB,undefined,{'if-none-match':tag}))).bags;
  assert.deepEqual({...enriched,purchases:current.purchases},current);
  const [one,two] = enriched.purchases;
  assert.equal(one.dose,18);
  assert.equal(one.yieldGrams,undefined);
  assert.equal(one.fromRoaster,undefined);
  assert.equal(one.enrichment.recipe.yieldGrams,38);
  assert.equal(two.fromRoaster,true);
  assert.equal(two.dose,undefined);
  assert.equal(two.enrichment.recipe.yieldGrams,35);
  current = await edit(enriched,{dose:null,yieldGrams:null});
  assert.equal(current.purchases[1].fromRoaster,undefined);
  assert.deepEqual(current.purchases[1].enrichment,two.enrichment);
  current = await edit(current,{notes:'Edited'});
  assert.equal(current.purchases[1].fromRoaster,undefined);
  await toggle(false);
  await toggle(true);
  assert.deepEqual(await claim(),{job:null});
  assert.equal((await household('shelf')).bags[0].notes,'Edited');
});

test('printed details take priority; research claims are scoped, cancellable and duplicate safe', async t => {
  const {ok,household,muse,toggle,claim,submit,status} = await researchShelf(t);
  await household('label-access',{action:'auto',auto:true,hook:true});
  await toggle(true);
  const base = {name:'Spring',roaster:'Cafe',clicks:null,finished:false};
  const [old] = (await household('bags',base)).bags;
  const [photo] = (await household('bags',{clicks:null,finished:false,photo:'data:image/jpeg;base64,/9j/AA=='})).bags;
  assert.deepEqual(await claim(),{job:null,labelsPending:true});
  const label = await ok(muse('claim',{}));
  const lookup = await claim();
  assert.equal(lookup.coffee.name,'Spring');
  assert.equal((await muse('jobs/'+lookup.job+'/photo')).status,404);
  assert.equal((await submit(label.job,roasterResult)).status,404);
  const printed = blankLabel();
  Object.assign(printed.coffee,{name:'COVE',roaster:'COAST',origin:'KENYA'});
  await ok(muse('jobs/'+label.job+'/draft',printed));
  assert.equal(await status(),true);
  const cove = await claim();
  assert.equal(cove.bag.printed.origin,'Kenya');
  const [ready] = (await household('shelf')).bags;
  await household(`bags/${photo.id}/edit`,{...ready,dose:18,yieldGrams:36});
  await ok(submit(cove.job,roasterResult));
  const bag = (await household('shelf')).bags[0].purchases[0];
  assert.deepEqual([bag.dose,bag.yieldGrams,bag.fromRoaster],[18,36,undefined]);
  await household(`bags/${old.id}/edit`,{...old,name:'Corrected'});
  assert.equal((await submit(lookup.job,roasterResult)).status,404);
  const corrected = await claim();
  assert.equal(corrected.coffee.name,'Corrected');
  await toggle(false);
  assert.equal((await submit(corrected.job,roasterResult)).status,403);
  await toggle(true);
  assert.equal((await submit(corrected.job,roasterResult)).status,404);
  assert.deepEqual(await claim(),{job:null});
  await household('bags',{...base,name:'Next'});
  const next = await claim();
  await ok(submit(next.job,{matched:false}));
  assert.deepEqual(await claim(),{job:null});
  assert.equal(await status(),false);
  await household('bags',{...base,name:'Last'});
  const last = await claim();
  await household('label-access',{action:'revoke'});
  assert.equal((await submit(last.job,roasterResult)).status,401);
  assert.equal(await status(),false);
});

test('recipes stay with each purchase', async t => {
  const {request,phoneA} = await pairedPhones(t);
  const save = async (path,data) => {
    const response = await request(path,phoneA,data);
    assert.equal(response.status,200);
    return (await response.json()).bags[0];
  };
  const base = {name:'Test',clicks:null,finished:false};
  let bag = await save('bags',{...base,dose:18.5,yieldGrams:37});
  const path = `bags/${bag.id}/`;
  assert.equal((await request(path+'edit',phoneA,{...base,version:bag.version,dose:-1})).status,400);
  bag = await save(path+'edit',{...base,version:bag.version,finished:true,finishedOn:'2025-01-01'});
  bag = await save(path+'purchase',{version:bag.version,purchased:'2025-01-02',dose:17});
  assert.equal(bag.purchases[0].dose,18.5);
  assert.equal(bag.purchases[1].yieldGrams,undefined);
  bag = await save(path+'edit',{...base,version:bag.version,bagNumber:1,dose:null});
  assert.deepEqual(bag.purchases.map(p=>[p.dose,p.yieldGrams]),[[undefined,37],[17,undefined]]);
});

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
  const initial = {name:'Test coffee',roaster:'Test roaster',notes:'Shared',clicks:151,finished:false,
    purchased:'2026-01-03',roasted:'2025-12-27',photo:jpeg(1),brew:{clicks:151,date:'2026-01-04',goTo:true}};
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
  assert.equal(again.clicks,151);
  assert.equal(again.notes,'Shared');
  assert.deepEqual(again.history,coffee.history);
  assert.deepEqual(again.purchases,[
    {number:1,purchased:initial.purchased,roasted:initial.roasted,finishedOn:'2026-01-20',image:1,finalClicks:151},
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
  assert.equal(logged.purchases[0].finalClicks,151);
  const backdated = await one(await write('brew',{version:logged.version,
    brew:{id:logged.history[1].id,date:'2026-01-05',clicks:151,note:'First bag'}}));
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

test('optional brew seconds are validated, kept on omitted edits and cleared by null', async t => {
  const {request,phoneA} = await pairedPhones(t);
  const ok = async response => {
    assert.equal(response.status,200);
    return (await response.json()).bags[0];
  };
  const brew = {date:'2026-05-01',clicks:140,rating:'good',note:'',label:'',goTo:false};
  assert.equal((await request('bags',phoneA,{name:'Seconds',clicks:null,finished:false,brew:{...brew,seconds:'28'}})).status,400);
  let bag = await ok(await request('bags',phoneA,{name:'Seconds',clicks:null,finished:false,brew:{...brew,seconds:28.5}}));
  assert.equal(bag.history[0].seconds,28.5);
  const log = data => request('bags/'+bag.id+'/brew',phoneA,{version:bag.version,brew:data});
  for (const invalid of [0,-1,600.1,28.55,'28',true,[28]]) {
    assert.equal((await log({...brew,seconds:invalid})).status,400);
  }
  bag = await ok(await log({...brew,seconds:0.1}));
  bag = await ok(await log({...brew,seconds:600}));
  assert.deepEqual(bag.history.map(entry=>entry.seconds),[600,0.1,28.5]);
  const target = bag.history[0];
  bag = await ok(await log({...brew,id:target.id,note:'kept'}));
  assert.equal(bag.history[0].seconds,600);
  assert.equal(bag.history[0].note,'kept');
  assert.equal((await log({...brew,id:target.id,seconds:'600'})).status,400);
  bag = await ok(await log({...brew,id:target.id,seconds:null}));
  assert.equal('seconds' in bag.history[0],false);
  bag = await ok(await log({...brew,id:target.id}));
  assert.equal('seconds' in bag.history[0],false);
  assert.equal(bag.history[1].seconds,0.1);
  const shelf = await ok(await request('shelf',phoneA));
  assert.deepEqual(shelf.history,bag.history);
});

test('library agent keys are paired-only, read-only and independently revocable', async t => {
  const {request,phoneB} = await pairedPhones(t);
  const household = async (path,data)=>{
    const response = await request(path,phoneB,data);
    assert.equal(response.status,200);
    return response.json();
  };
  const bearer = key => ({authorization:'Bearer '+key});
  const read = (key,path='coffees') => request('library/'+path,'',undefined,bearer(key));
  const {key:museKey} = await household('label-access',{action:'enable'});
  assert.equal((await read(museKey)).status,403);
  assert.equal((await request('library-access','',{action:'create',name:'Reader'})).status,401);
  assert.equal((await request('label-access','',{action:'library',library:true})).status,401);
  await household('label-access',{action:'library',library:true});
  assert.equal((await read(museKey)).status,200);
  await household('bags',{name:'Library coffee',roaster:'Sample',finished:false,clicks:null});

  const reader = await household('library-access',{action:'create',name:'Reader one'});
  const duplicate = await request('library-access',phoneB,{action:'create',name:'  READER ONE '});
  assert.equal(duplicate.status,409);
  assert.equal('key' in await duplicate.json(),false);
  const other = await household('library-access',{action:'create',name:'Reader two'});
  assert.equal(typeof reader.key,'string');
  assert.ok(reader.key.length>40);
  assert.equal(typeof other.key,'string');
  const readerAgent = reader.agents.find(a=>a.name==='Reader one');
  const otherAgent = other.agents.find(a=>a.name==='Reader two');
  assert.ok(readerAgent && readerAgent.id);
  assert.equal(reader.id,readerAgent.id);
  assert.ok(otherAgent && otherAgent.id);
  for (const agent of other.agents) assert.deepEqual(Object.keys(agent).sort(),['id','name']);
  const blank = await request('library-access',phoneB,{action:'create',name:'   '});
  assert.equal(blank.ok,false);

  const shelf = await household('shelf');
  assert.ok(shelf.libraryAgents.some(a=>a.id===readerAgent.id));
  const shelfText = JSON.stringify(shelf);
  assert.equal(shelfText.includes(reader.key)||shelfText.includes(other.key),false);

  const listed = await read(reader.key);
  assert.equal(listed.status,200);
  const listBody = await listed.json();
  assert.ok('equipment' in listBody && 'coffees' in listBody && 'next' in listBody);
  const coffee = listBody.coffees[0];
  assert.ok(coffee && coffee.id, 'library lists an existing coffee');
  const detail = await read(reader.key,'coffees/'+encodeURIComponent(coffee.id));
  assert.equal(detail.status,200);
  const detailBody = await detail.json();
  assert.equal(detailBody.id,coffee.id);
  assert.equal(typeof detailBody.name,'string');

  const detailPath = 'coffees/'+encodeURIComponent(coffee.id);
  const unauthenticated = [
    request('library/coffees',phoneB),
    request('library/coffees'),
    request('library/'+detailPath,phoneB),
    request('library/'+detailPath),
  ];
  for (const response of unauthenticated) assert.equal((await response).status,401);

  const key = reader.key;
  const denied = [
    request('library/coffees','',{name:'x'},bearer(key)),
    request('muse/claim','',{},bearer(key)),
    request('muse/jobs/'+'0'.repeat(32)+'/photo','',undefined,bearer(key)),
    request('shelf','',undefined,bearer(key)),
    request('share','',{},bearer(key)),
    request('library-access','',{action:'create',name:'Escalate'},bearer(key)),
  ];
  for (const response of denied) assert.equal((await response).ok,false);

  await household('library-access',{action:'revoke',id:readerAgent.id});
  assert.equal((await read(reader.key)).status,401);
  assert.equal((await read(other.key)).status,200);

  await household('label-access',{action:'library',library:false});
  assert.equal((await read(museKey)).status,403);
  assert.equal((await read(other.key)).status,200);
  await household('label-access',{action:'library',library:true});
  assert.equal((await read(museKey)).status,200);

  await household('label-access',{action:'revoke'});
  assert.equal((await read(museKey)).status,401);
  assert.equal((await read(other.key)).status,200);
  const after = await household('shelf');
  assert.ok(after.libraryAgents.some(a=>a.id===otherAgent.id));
});

test('library separates saved settings, physical purchases, accepted labels and private brew notes', async t => {
  const {ok,household,muse,toggle,claim,submit,request} = await researchShelf(t);
  const {key} = await household('library-access',{action:'create',name:'Finder'});
  const get = path=>request('library/coffees'+path,'',undefined,{authorization:'Bearer '+key});
  await household('label-access',{action:'auto',auto:true,hook:true});
  await toggle(true);
  const original = {name:'First',roaster:'Sample',notes:'Personal coffee note',finished:false,
    dose:17,yieldGrams:34,clicks:131,photo:'data:image/jpeg;base64,/9j/AA==',
    brew:{clicks:131,seconds:27,goTo:true,rating:'good',label:'Saved label',note:'Personal brew note',date:'2026-04-10'}};
  const [first] = (await household('bags',original)).bags;
  const path = `bags/${first.id}/`;
  const {job} = await ok(muse('claim',{}));
  const draft = blankLabel();
  Object.assign(draft.coffee,{origin:'Region A',process:'Washed',roast_level:'Light',tasting_notes:['Citrus']});
  Object.assign(draft.bag,{roast_date:'2026-04-01',net_weight:'250 g'});
  await ok(muse('jobs/'+job+'/draft',draft));
  const lookup = await claim();
  await ok(submit(lookup.job,roasterResult));
  const [labelled] = (await household('shelf')).bags;
  const [finished] = (await household(path+'edit',{name:first.name,roaster:first.roaster,clicks:131,
    version:labelled.version,finished:true,notes:original.notes,finishedOn:'2026-04-15'})).bags;
  const [next] = (await household(path+'purchase',{version:finished.version,purchased:'2026-04-18',
    roasted:'2026-04-16',dose:19,yieldGrams:44})).bags;
  await household(path+'brew',{version:next.version,brew:{date:'2026-04-18',clicks:160,seconds:52,rating:'bad'}});
  const before = await household('shelf');
  const response = await get('');
  assert.match(response.headers.get('cache-control'),/no-store/);
  const {coffees,equipment,next:cursor} = await ok(response);
  assert.equal(cursor,null);
  assert.deepEqual(equipment,{machine:'Gaggia Classic E24',grinder:'1Zpresso J-Ultra'});
  assert.equal(coffees[0].bagCount,2);
  assert.deepEqual(coffees[0].grind,{bagNumber:1,clicks:131,setting:'1.3.1',goTo:true,
    dose:17,yieldGrams:34,seconds:27,rating:'good'});
  assert.doesNotMatch(JSON.stringify(coffees),/Personal|Saved label|history|purchases/);
  const detail = await ok(get('/'+first.id));
  assert.equal(detail.label.origin,'Region A');
  assert.equal(detail.purchases[0].printed.process,'Washed');
  assert.equal(detail.purchases[0].netWeight,'250 g');
  assert.equal(detail.purchases[0].finalClicks,131);
  assert.equal(detail.purchases[0].enrichment.url,roasterResult.url);
  assert.equal(detail.purchases[1].printed,null);
  assert.equal(detail.purchases[1].enrichment,null);
  assert.equal(detail.purchases[1].dose,19);
  assert.equal(detail.notes,original.notes);
  assert.equal(detail.history[0].bagNumber,2);
  assert.equal(detail.history[1].note,original.brew.note);
  assert.equal(detail.history[1].label,original.brew.label);
  assert.equal(detail.history[1].seconds,27);
  assert.equal(/photo|image|labelJob|draft|handle|libraryAgents|cfl_|cfd_|revision|version/i.test(JSON.stringify([coffees,detail])),false);
  assert.equal((await get('/'+first.id+'/photo')).status,404);
  assert.equal((await get('/999')).status,404);
  assert.equal((await get('?after=oops')).status,400);
  assert.equal((await household('shelf')).revision,before.revision);
});

test('named grind references use the library only with permission and never create brews', async t => {
  const {ok,household,claim,submit} = await researchShelf(t);
  const base = {roaster:'Example',finished:false,clicks:null};
  const [preferred] = (await household('bags',{...base,name:'Preferred',dose:16,yieldGrams:40,clicks:118,
    brew:{date:'2026-01-01',clicks:118,goTo:true,rating:'good',seconds:26,note:'Private'}})).bags;
  await household(`bags/${preferred.id}/brew`,{version:preferred.version,
    brew:{date:'2026-01-02',clicks:125,seconds:22}});
  await household('bags',{...base,name:'Sparse',clicks:143});
  await household('bags',{...base,name:'Rejected',clicks:102,dose:16,yieldGrams:40,
    brew:{date:'2026-01-04',clicks:102,goTo:true,rating:'bad'}});
  await household('label-access',{action:'enrichment',enrichment:true,measurements:true});
  await household('label-access',{action:'library',library:true});
  const target = {...base,name:'New',dose:16,yieldGrams:40};
  const [fresh] = (await household('bags',target)).bags;
  const research = await claim();
  assert.deepEqual(research.grind.history.map(h=>h.name),['Preferred','Sparse']);
  const [best,sparse] = research.grind.history;
  assert.deepEqual(best,{id:preferred.id,name:'Preferred',roaster:'Example',bagNumber:1,goTo:true,
    clicks:118,setting:'1.1.8',dose:16,yieldGrams:40,seconds:26,rating:'good'});
  assert.equal(sparse.dose,null);
  assert.equal(sparse.clicks,143);
  assert.equal(JSON.stringify(research).includes('Private'),false);
  const prediction = {clicks:119,dose:16,yieldGrams:40,reason:'A similar preferred recipe took 26 s.'};
  await ok(submit(research.job,{...roasterResult,prediction}));
  const [saved] = (await household('shelf')).bags;
  assert.equal(saved.id,fresh.id);
  assert.deepEqual(saved.history,[]);
  assert.equal(saved.clicks,null);
  assert.deepEqual(predictedGrind(saved,saved.purchases[0]),prediction);
  await household('label-access',{action:'library',library:false});
  await household('bags',{...target,name:'Second'});
  const anonymous = await claim();
  assert.ok(anonymous.grind.history.length);
  for (const sample of anonymous.grind.history) assert.deepEqual(Object.keys(sample).sort(),['clicks','dose','seconds','yieldGrams']);
});

test('library catalogue pages active and finished coffees and exposes only two reads in its schema',async t=>{
  const {request,household,ok} = await researchShelf(t);
  const spec = await ok(request('library/openapi.json'));
  assert.deepEqual(Object.keys(spec.paths),['/api/library/coffees','/api/library/coffees/{id}']);
  for (const operation of Object.values(spec.paths)) assert.deepEqual(Object.keys(operation),['get']);
  const {key} = await household('library-access',{action:'create',name:'Reader'});
  const list = (after='')=>ok(request('library/coffees'+after,'',undefined,{authorization:'Bearer '+key}));
  assert.deepEqual((await list()).coffees,[]);
  for (let i=0;i<21;i++) await household('bags',{name:`Sample ${i}`,roaster:'Example',finished:i===0,clicks:null});
  const first = await list();
  assert.equal(first.coffees.length,20);
  assert.equal(first.coffees[0].finished,true);
  assert.equal(first.coffees[0].grind,null);
  const last = await list('?after='+first.next);
  assert.deepEqual(last.coffees.map(c=>c.name),['Sample 20']);
  assert.equal(last.next,null);
});
