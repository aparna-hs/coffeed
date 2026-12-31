import {createIcons, Users, Camera, Images, Trash2, Coffee, Plus, Minus, X, Settings2, ChevronRight, Bean, Archive, RotateCcw, ThumbsUp, ThumbsDown, Star, CalendarDays, Tag, BookOpen} from 'lucide';
import QRCode from 'qrcode';
import {parseGrind, predictedGrind, setting} from './grind.js';
import {compress} from './photo.js';
import {labelControls} from './labels.js';
import {libraryControls} from './library.js';
import {labelCase} from './label-fields.js';

const $ = id => document.getElementById(id);
const icons = () => createIcons({icons: {Users, Camera, Images, Trash2, Coffee, Plus, Minus, X, Settings2, ChevronRight, Bean, Archive, RotateCcw, ThumbsUp, ThumbsDown, Star, CalendarDays, Tag, BookOpen}});
let shelf, editing, photo, toastTimer, syncing = false, saving = false, allCoffees = false;
let journalId, brewing, currentBrew, buying, selectedBag;
let photoVersion = 0;
const photoURL = (coffee,number) => `/api/bags/${coffee.id}/photo?v=${coffee.version}${number ? '&bag='+number : ''}`;
const coffeeName = coffee => labelCase('name',coffee.name) || `Coffee #${coffee.id}`;
const labels = labelControls({request,showShelf,coffeeName,photoURL,localDate,copy});
const library = libraryControls({request,showShelf,copy});

async function copy(value,message,status='copyStatus') {
  try {
    await navigator.clipboard.writeText(value);
    $(status).textContent = message;
  } catch {
    $(status).textContent = 'Allow clipboard access for Coffeed and try again.';
  }
}

function toast(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => $('toast').hidden = true, 2400);
}

async function request(path, data, headers = {}) {
  const res = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: data ? {'Content-Type':'application/json'} : headers,
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  if (res.status === 304) return;
  const result = await res.json();
  if (!res.ok) throw Object.assign(new Error(result.error), {status:res.status});
  return result;
}

function showShelf(next) {
  $('join').hidden = true;
  $('home').hidden = $('sync').hidden = $('share').hidden = false;
  $('network').hidden = true;
  $('sync').innerHTML = `<span></span>${(next ?? shelf).preview ? 'Local preview' : 'Synced'}`;
  if (next) {
    shelf = next;
    labels.update(shelf);
    library.update(shelf);
    render();
    if ($('journal').open) openJournal(journalId);
  }
}

async function sync() {
  if (syncing || saving) return;
  syncing = true;
  const before = shelf;
  try {
    const next = await request('shelf', null, shelf ? {'If-None-Match':`"${shelf.revision}"`} : {});
    if (!saving && shelf === before) showShelf(next);
  } catch (e) {
    if (e.status === 401) {
      shelf = undefined;
      $('home').hidden = $('share').hidden = $('sync').hidden = $('network').hidden = true;
      $('join').hidden = false;
    } else {
      $('network').hidden = false;
      $('sync').textContent = 'Offline';
    }
  } finally {
    syncing = false;
  }
}

function localDate(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset()*60000).toISOString().slice(0,10);
}

function brewDay(entry) {
  return entry.date ?? localDate(new Date(entry.at));
}

function dateLabel(day) {
  return new Date(day+'T12:00:00').toLocaleDateString([], {day:'numeric',month:'short',year:'numeric'});
}

function roastAge(roasted) {
  // Subtract calendar days, not local midnights that can be 23 or 25 hours apart.
  const days = (Date.parse(localDate()) - Date.parse(roasted)) / 86400000;
  if (days < 0) return `Roasted ${dateLabel(roasted)}`;
  return days === 0 ? 'Roasted today' : days === 1 ? 'Roasted yesterday' : `Roasted ${days} days ago`;
}

function shelfSetting(bag) {
  if (bag.clicks !== null) return bag.clicks;
  const latest = bag.history.reduce((best, row) => !best || brewDay(row) > brewDay(best) ? row : best, null);
  return latest?.clicks ?? null;
}

function thumbnail(target, coffee, purchase) {
  target.dataset.color = coffee.id % 3;
  if (!(purchase ?? coffee).image) {
    target.innerHTML = '<i data-lucide="bean"></i>';
    return;
  }
  const img = new Image();
  img.alt = '';
  img.loading = 'lazy';
  const original = photoURL(coffee,purchase?.number);
  img.onerror = () => {
    img.onerror = null;
    img.src = original;
  };
  // A delayed Muse photo changes the shelf revision without changing the coffee version.
  img.src = `${original}&view=shelf&rev=${encodeURIComponent(shelf.revision)}`;
  target.replaceChildren(img);
}

function render() {
  const active = shelf.bags.filter(b => !b.finished);
  const visible = allCoffees ? shelf.bags : active;
  for (const [id, state] of [['openTab',false],['allTab',true]]) {
    $(id).setAttribute('aria-pressed', String(allCoffees === state));
    $(id).querySelector('span').textContent = state ? shelf.bags.length : active.length;
  }
  $('home').classList.toggle('populated', shelf.bags.length > 0);
  $('intro').textContent = shelf.bags.length ?
    'Your beans, grind settings and notes in one place.' : 'Keep every bag and its grind setting handy, no matter who’s brewing.';
  $('cards').replaceChildren();
  if (!visible.length) {
    $('cards').innerHTML = shelf.bags.length ?
      `<div class="empty"><i data-lucide="archive"></i><div><b>Ready for fresh beans?</b><p>Find a favourite in All coffees and tap Bought again, or add a new coffee.</p></div></div>` :
      `<div class="empty"><i data-lucide="bean"></i><div><b>Start with your first coffee</b><p>Snap a photo or type a name. Add a grind setting whenever you’re ready.</p></div></div>`;
  }
  for (const bag of visible) {
    const card = document.createElement('button');
    card.className = 'card';
    const clicks = shelfSetting(bag);
    card.innerHTML = `<span class="thumb"></span>
      <span class="text"><small></small><b></b><span class="note"></span></span>
      <span class="value"><small class="kicker">${bag.clicks !== null ? 'GO-TO' : clicks === null ? 'GRIND' : 'LAST'}</small><strong>${clicks === null ? 'Set +' : setting(clicks)}</strong></span>
      <i data-lucide="chevron-right"></i>`;
    thumbnail(card.querySelector('.thumb'), bag);
    card.querySelector('.text small').textContent = labelCase('roaster',bag.roaster);
    const processing = bag.labelJob && !bag.labelJob.draft;
    card.querySelector('b').textContent = processing && !bag.name ? 'New coffee' : coffeeName(bag);
    const count = bag.purchases.length;
    const note = card.querySelector('.note');
    note.textContent = allCoffees ? `${bag.finished ? 'Finished' : 'On the shelf'} · ${count} ${count === 1 ? 'bag' : 'bags'}` : bag.notes;
    if (allCoffees && !bag.finished) note.classList.add('active');
    if (processing) {
      note.textContent = shelf.labelAccess.hook ? 'Processing…' : 'Waiting for Muse';
      note.classList.add('processing');
    } else if (bag.labelJob?.draft) {
      note.textContent = 'Label ready to review';
      note.classList.add('active');
    }
    card.onclick = () => openJournal(bag.id);
    $('cards').append(card);
  }
  icons();
}

function weights(purchase) {
  return purchase?.fromRoaster ? purchase.enrichment.recipe : purchase;
}

function recipe({dose,yieldGrams}) {
  return [dose && `${dose} g in`, yieldGrams && `${yieldGrams} g out`].filter(Boolean).join(' → ');
}

function showRoaster(panel, purchase) {
  const info = purchase?.enrichment;
  panel.hidden = !info;
  const content = panel.querySelector('div');
  content.replaceChildren();
  if (!info) return;
  const add = (tag,text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    content.append(el);
    return el;
  };
  if (info.recipe) {
    const {ratio,seconds,temperatureC} = info.recipe;
    add('b',recipe(info.recipe));
    const specs = [ratio && `1:${ratio} (yield calculated)`,seconds && `${seconds} sec`,
      temperatureC && `${temperatureC} °C`].filter(Boolean);
    if (specs.length) add('span',specs.join(' · '));
  }
  if (info.story) add('p',info.story);
  if (info.seasonal) add('small','Seasonal blend · Components may change between bags.');
  const link = add('a',`View on ${new URL(info.url).hostname.replace(/^www\./,'')} ↗`);
  link.href = info.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
}

function showPrediction(panel, guess, startingPoint = false) {
  panel.hidden = !guess;
  if (!guess) {
    panel.open = false;
    return;
  }
  const fromJournal = guess.source === 'journal';
  panel.querySelector('summary span').textContent = startingPoint ? 'Predicted grind' :
    fromJournal ? 'Grind suggestion' : 'Original grind suggestion';
  const grind = setting(guess.clicks);
  const badge = panel.querySelector('summary strong');
  badge.hidden = !startingPoint;
  badge.textContent = grind;
  panel.querySelector('p b').textContent = `${grind} · ${recipe(guess)}`;
  const source = fromJournal ? 'Journal estimate' : 'Muse estimate';
  panel.querySelector('p span').textContent = `${source} · Low confidence. ${guess.reason} Not a logged brew.`;
}

function showPurchases(coffee) {
  const current = coffee.purchases.at(-1);
  const brewed = new Set(coffee.history.map(brew => brew.bagNumber));
  const count = current.number;
  const finished = current.finishedOn ? `Finished ${dateLabel(current.finishedOn)}` : 'Finished';
  const title = coffee.finished ? finished : current.roasted ? roastAge(current.roasted) : 'On the shelf';
  $('bagStatus').textContent = count > 1 ? `Bag ${count} · ${title}` : title;
  const showRoasterWeights = current.fromRoaster && !brewed.has(count);
  $('bagDates').textContent = recipe(showRoasterWeights ? weights(current) : current) || (current.purchased ? `Bought ${dateLabel(current.purchased)}` :
    count > 1 ? 'View bag history' : 'Bag dates & photo');
  if (showRoasterWeights) {
    const source = document.createElement('span');
    source.textContent = 'From roaster';
    $('bagDates').append(source);
  }
  showRoaster($('roasterDetails'),current);
  const startingPoint = predictedGrind(coffee,weights(current));
  const panel = $('prediction');
  const location = $(startingPoint ? 'firstGrind' : 'coffeeDetails');
  if (panel.parentElement !== location) {
    panel.open = false;
    location.append(panel);
  }
  showPrediction(panel, current.enrichment?.prediction, !!startingPoint);
  $('bagHistory').replaceChildren();
  for (const purchase of [...coffee.purchases].reverse()) {
    const row = document.createElement('button');
    row.innerHTML = '<span class="thumb"></span><span><b></b><small></small></span><i data-lucide="chevron-right"></i>';
    thumbnail(row.querySelector('.thumb'),coffee,purchase);
    const active = purchase === current && !coffee.finished;
    const grind = active ? coffee.clicks : purchase.finalClicks;
    const useRoasterWeights = purchase.fromRoaster && !brewed.has(purchase.number);
    row.querySelector('b').textContent = `Bag ${purchase.number} · ${active ? 'On the shelf' : 'Finished'}${grind == null ? '' : ' · '+setting(grind)}`;
    row.querySelector('small').textContent = [
      purchase.purchased && `Purchased ${dateLabel(purchase.purchased)}`,
      purchase.roasted && `Roasted ${dateLabel(purchase.roasted)}`,
      labelCase('net_weight',purchase.netWeight),
      useRoasterWeights ? `${recipe(weights(purchase))} · From roaster` : recipe(purchase),
      purchase.finishedOn && `Finished ${dateLabel(purchase.finishedOn)}`
    ].filter(Boolean).join('\n') || 'Edit dates & photo';
    row.onclick = () => edit(coffee,null,{purchase});
    $('bagHistory').append(row);
  }
}

function finishLabel(finished) {
  return finished ? '<i data-lucide="rotate-ccw"></i>Undo finish' : '<i data-lucide="archive"></i>Finished this bag';
}

async function toggleFinished(coffee) {
  if (saving) return;
  const {id,version,name,roaster,notes,clicks,finished} = coffee;
  saving = true;
  $('journal').inert = true;
  $('journalError').textContent = '';
  $('journalFinish').textContent = 'Saving…';
  try {
    const next = await request(`bags/${id}/edit`, {
      version,name,roaster,notes,clicks,finished:!finished,finishedOn:finished ? null : localDate()
    });
    showShelf(next);
  } catch (e) {
    $('journalFinish').innerHTML = finishLabel(finished);
    icons();
    $('journalError').textContent = e.status ? e.message : 'Not saved. Check your connection and try again.';
  } finally {
    saving = false;
    $('journal').inert = false;
  }
}

$('journal').oncancel = e => { if (saving) e.preventDefault(); };

function openJournal(id) {
  const bag = shelf?.bags.find(b => b.id === id);
  if (!bag) return $('journal').close();
  if (journalId !== id) $('purchases').open = false;
  const opening = !$('journal').open || journalId !== id;
  for (const panel of [$('aboutCoffee'), $('roasterDetails'), $('prediction')]) {
    if (opening || panel.hidden) panel.open = false;
  }
  journalId = id;
  thumbnail($('beanPhoto'), bag);
  $('beanTitle').textContent = coffeeName(bag);
  $('beanRoaster').textContent = labelCase('roaster',bag.roaster);
  $('beanNotes').textContent = bag.notes;
  $('editBag').onclick = () => edit(bag);
  $('journalFinish').innerHTML = finishLabel(bag.finished);
  $('journalFinish').onclick = () => toggleFinished(bag);
  $('logBrew').onclick = () => edit(bag, {clicks:shelfSetting(bag)});
  $('logBrew').className = bag.finished ? 'plain' : 'primary';
  $(bag.finished ? 'brewHeading' : 'journalActions').append($('logBrew'));
  $('buyAgain').hidden = !bag.finished;
  $('buyAgain').onclick = () => edit(bag,null,{buy:true});
  showPurchases(bag);
  labels.showLabel(bag);
  const entries = [...bag.history].sort((a,b) => brewDay(b).localeCompare(brewDay(a)));
  $('brewCount').textContent = entries.length;
  $('settings').replaceChildren();
  $('history').replaceChildren();
  if (!entries.length) {
    $('history').innerHTML = '<p>Log your first grind setting here. Each brew gets its own date, rating and notes.</p>';
  }
  for (const entry of entries) {
    if (entry.label || entry.goTo) {
      const chip = document.createElement('button');
      chip.innerHTML = '<span></span><strong></strong>';
      chip.querySelector('span').textContent = entry.label || 'Go-to';
      chip.querySelector('strong').textContent = setting(entry.clicks);
      if (entry.goTo) {
        chip.className = 'goTo';
        chip.insertAdjacentHTML('afterbegin','<i data-lucide="star"></i>');
      }
      chip.setAttribute('aria-label', `Log a brew with ${entry.label || 'go-to'} ${setting(entry.clicks)}`);
      chip.onclick = () => edit(bag, {clicks:entry.clicks});
      if (entry.goTo) $('settings').prepend(chip);
      else $('settings').append(chip);
    }
    const row = document.createElement('button');
    row.className = 'brewRow';
    row.innerHTML = `<strong>${setting(entry.clicks)}</strong><time></time><span class="verdict"></span>
      <i data-lucide="chevron-right"></i><b></b><span class="brewText"></span>`;
    const day = brewDay(entry);
    const time = row.querySelector('time');
    time.dateTime = day;
    time.textContent = dateLabel(day);
    if (entry.rating) {
      const verdict = row.querySelector('.verdict');
      verdict.dataset.rating = entry.rating;
      verdict.innerHTML = entry.rating === 'good' ? '<i data-lucide="thumbs-up"></i>Good' : '<i data-lucide="thumbs-down"></i>Bad';
    }
    row.querySelector('b').textContent = [entry.seconds && `${entry.seconds} s`,bag.purchases.length > 1 && `Bag ${entry.bagNumber}`,entry.goTo && 'Go-to',entry.label].filter(Boolean).join(' · ');
    row.querySelector('.brewText').textContent = entry.note || '';
    row.onclick = () => edit(bag, entry);
    $('history').append(row);
  }
  $('saved').hidden = !$('settings').childElementCount;
  icons();
  if (!$('journal').open) {
    $('journalError').textContent = '';
    $('journal').showModal();
    $('journal').querySelector('.body').scrollTop = 0;
  }
}

function preview(src) {
  photoVersion++;
  $('preview').hidden = $('removePhoto').hidden = !src;
  $('optionalName').hidden = !src && !otherBagHasPhoto();
  $('placeholder').hidden = !!src;
  if (src) $('preview').src = src;
  else $('preview').removeAttribute('src');
}

function otherBagHasPhoto() {
  return editing?.purchases.some(p => p !== selectedBag && p.image);
}

function updateGrind() {
  const clicks = parseGrind($('grind').value);
  $('brewDetails').hidden = !brewing && (clicks === null || !!editing);
  $('brewDate').required = !$('brewDetails').hidden;
  $('brewSeconds').disabled = $('brewDetails').hidden;
  const invalid = Number.isNaN(clicks);
  $('hint').textContent = invalid ? 'Enter 0–499 clicks' : clicks === null ?
    'Type 135 for 1.3.5' : `${clicks} click${clicks === 1 ? '' : 's'} from zero`;
  $('grind').setCustomValidity(invalid ? 'Use clicks (135) or a setting (1.3.5).' : '');
  $('minus').disabled = invalid || clicks === null || clicks <= 0;
  $('plus').disabled = invalid || clicks === null || clicks >= 499;
}
function setGrind(clicks) {
  $('grind').value = clicks === null ? '' : setting(clicks);
  updateGrind();
}
$('grind').oninput = updateGrind;
$('grind').onfocus = () => $('grind').select();
$('grind').onblur = () => {
  const clicks = parseGrind($('grind').value);
  if (!Number.isNaN(clicks)) setGrind(clicks);
};
$('minus').onclick = () => setGrind(parseGrind($('grind').value)-1);
$('plus').onclick = () => setGrind(parseGrind($('grind').value)+1);

function setRating(value) {
  for (const button of $('rating').children) button.setAttribute('aria-pressed',String(button.dataset.rating === value));
}
for (const button of $('rating').children) {
  button.onclick = () => setRating(button.getAttribute('aria-pressed') === 'true' ? '' : button.dataset.rating);
}

const weightFields = ['dose','yieldGrams'];
function optionalNumber(key) {
  return $(key).value === '' ? null : $(key).valueAsNumber;
}
function weightsChanged() {
  const initial = weights(selectedBag);
  return weightFields.some(key => optionalNumber(key) !== (initial?.[key] ?? null));
}
for (const key of weightFields) {
  $(key).oninput = () => $('recipeSource').hidden = !selectedBag?.fromRoaster || weightsChanged();
}

function edit(bag, entry, {buy = false, purchase} = {}) {
  $('journal').close();
  editing = bag;
  brewing = !!entry;
  buying = buy;
  const latest = bag?.purchases.at(-1);
  selectedBag = buy ? null : purchase ?? latest;
  const datesOnly = buy || !!purchase;
  currentBrew = entry?.id;
  photo = undefined;
  $('title').textContent = brewing ? (currentBrew ? 'Edit brew' : 'Log a brew') :
    buy ? 'Bought again' : purchase ? `Edit bag ${purchase.number}` : bag ? 'Edit coffee' : 'Add coffee';
  $('bagForm').reset();
  $('bagForm').classList.toggle('quickAdd',!bag);
  $('moreDetails').hidden = !!bag;
  showDetails(false);
  $('bagError').textContent = '';
  $('bagDetails').hidden = brewing;
  $('bagDetails').classList.toggle('datesOnly',datesOnly);
  $('purchaseTitle').hidden = !datesOnly;
  $('purchaseTitle').textContent = datesOnly ? `${coffeeName(bag)}${buy ? ' · Bag '+(latest.number+1) : ''}` : '';
  $('purchased').required = buy;
  for (const key of weightFields) $(key).value = weights(selectedBag)?.[key] ?? '';
  $('recipeSource').hidden = !selectedBag?.fromRoaster;
  $('bagRoaster').open = false;
  showRoaster($('bagRoaster'),purchase);
  $('bagPrediction').open = false;
  showPrediction($('bagPrediction'),purchase?.enrichment?.prediction);
  $('purchased').max = $('roasted').max = localDate();
  $('purchased').value = buy || !bag ? localDate() : selectedBag.purchased ?? '';
  $('roasted').value = selectedBag?.roasted ?? '';
  $('grinder').hidden = !!bag && !brewing;
  $('grind').required = brewing;
  $('bagChoice').hidden = !brewing || bag.purchases.length < 2;
  $('brewBag').replaceChildren();
  if (!$('bagChoice').hidden) {
    for (const p of [...bag.purchases].reverse()) {
      const date = p.purchased ? ` · ${dateLabel(p.purchased)}` : '';
      $('brewBag').add(new Option(`Bag ${p.number}${date}`, p.number));
    }
    $('brewBag').value = entry.bagNumber ?? latest.number;
  }
  $('brewDate').value = currentBrew ? brewDay(entry) : localDate();
  $('brewSeconds').value = currentBrew ? entry.seconds ?? '' : '';
  $('brewNote').value = entry?.note ?? '';
  $('brewLabel').value = entry?.label ?? '';
  $('goTo').checked = entry?.goTo ?? false;
  setRating(entry?.rating);
  $('brewActions').hidden = !currentBrew;
  for (const name of ['name','roaster','notes']) $(name).value = bag?.[name] ?? '';
  labels.editFields(bag,selectedBag,datesOnly,brewing);
  setGrind(entry?.clicks ?? null);
  preview(!brewing && selectedBag?.image ? photoURL(bag,selectedBag.number) : null);
  $('management').hidden = !bag || brewing || datesOnly;
  $('finish').innerHTML = finishLabel(bag?.finished);
  $('save').textContent = brewing ? 'Save brew' : buy ? 'Add to shelf' : bag ? 'Save changes' : 'Save coffee';
  $('save').disabled = false;
  icons();
  $('editor').showModal();
  $('editor').querySelector('.body').scrollTop = 0;
}

async function save(action = 'save') {
  if (saving || $('save').disabled) return;
  const bag = editing;
  const deleting = action === 'delete';
  if (!deleting && !$('bagForm').reportValidity()) return;
  if (!deleting && !brewing && !buying && !$('name').value.trim() && $('preview').hidden && !otherBagHasPhoto()) {
    if (!bag) showDetails(true);
    $('bagError').textContent = 'Add a name or a photo first.';
    if ($('bagDetails').classList.contains('datesOnly')) $('bagPhoto').focus();
    else $('name').focus();
    return;
  }
  if (deleting && !confirm(brewing ? 'Delete this brew for both of you?' : 'Delete this coffee, all its bags and the entire brew log for both of you?')) return;
  const data = {version:bag?.version};
  if (!deleting && !$('brewDetails').hidden) {
    data.brew = {id:currentBrew, clicks:parseGrind($('grind').value), date:$('brewDate').value,
      bagNumber:Number($('brewBag').value) || undefined,
      seconds:optionalNumber('brewSeconds'),
      note:$('brewNote').value, label:$('brewLabel').value, goTo:$('goTo').checked,
      rating:$('rating').querySelector('[aria-pressed=true]')?.dataset.rating ?? ''};
  }
  if (brewing && deleting) data.remove = currentBrew;
  if (!brewing && !deleting) {
    Object.assign(data,{purchased:$('purchased').value,roasted:$('roasted').value,photo});
    if (weightsChanged()) {
      for (const key of weightFields) data[key] = optionalNumber(key);
    }
    if (bag && !buying) labels.collectEdits(data);
    if (!buying) Object.assign(data, {name:$('name').value, roaster:$('roaster').value, notes:$('notes').value,
      bagNumber:selectedBag?.number, finishedOn:action === 'move' ? localDate() : undefined,
      clicks:bag ? bag.clicks : data.brew?.goTo ? data.brew.clicks : null,
      finished:action === 'move' ? !bag.finished : bag?.finished ?? false});
  }
  const saveLabel = $('save').textContent;
  saving = true;
  $('bagForm').inert = true;
  $('save').textContent = 'Saving…';
  try {
    const method = brewing ? 'brew' : deleting ? 'delete' : buying ? 'purchase' : 'edit';
    const next = await request(bag ? `bags/${bag.id}/${method}` : 'bags', data);
    if (!bag || buying || (action === 'move' && !data.finished)) allCoffees = false;
    if ((deleting && !brewing) || action === 'move') editing = null;
    showShelf(next);
    $('editor').close();
    if (!editing) toast(deleting ? 'Coffee deleted' : data.finished ? 'Finished · Saved in All coffees' : 'Saved to shelf');
  } catch (e) {
    $('bagError').textContent = e.status ? e.message : 'Not saved. Check your connection and try again.';
    $('bagError').scrollIntoView({block:'nearest'});
  } finally {
    saving = false;
    $('bagForm').inert = false;
    $('save').textContent = saveLabel;
  }
}

$('editor').oncancel = e => { if (saving) e.preventDefault(); };
$('editor').onclose = () => {
  photoVersion++;
  photo = undefined;
  $('preview').removeAttribute('src');
  if (editing) openJournal(editing.id);
};
function showDetails(open) {
  $('moreDetails').setAttribute('aria-expanded',String(open));
  $('moreDetails').querySelector('span').textContent = open ? 'Hide details' : 'Add details';
}
$('moreDetails').onclick = () => showDetails($('moreDetails').getAttribute('aria-expanded') !== 'true');
$('bagForm').addEventListener('invalid',()=>{ if (!editing) showDetails(true); },true);
$('bagForm').onsubmit = e => { e.preventDefault(); save(); };
$('finish').onclick = () => save('move');
$('deleteBag').onclick = () => save('delete');
$('deleteBrew').onclick = () => save('delete');
$('repeat').onclick = () => edit(editing, {clicks:editing.history.find(b => b.id === currentBrew).clicks});
$('add').onclick = () => edit();
$('bagPhoto').onclick = () => $('photoPicker').showModal();
$('choose').onclick = () => { $('photoPicker').close(); $('file').click(); };
$('snap').onclick = () => { $('photoPicker').close(); $('camera').click(); };
$('removePhoto').onclick = () => {
  $('photoPicker').close();
  photo = null;
  preview(null);
  $('save').disabled = false;
};
for (const input of [$('file'), $('camera')]) {
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    const version = ++photoVersion;
    $('save').disabled = true;
    $('bagError').textContent = '';
    try {
      const compressed = await compress(file);
      if (version !== photoVersion) return;
      photo = compressed;
      $('save').disabled = false;
      preview(photo);
    } catch {
      if (version !== photoVersion) return;
      $('save').disabled = false;
      $('bagError').textContent = 'Could not open this image. Try a JPG or PNG.';
    }
  };
}

$('openTab').onclick = () => { allCoffees = false; render(); };
$('allTab').onclick = () => { allCoffees = true; render(); };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$('share').onclick = async () => {
  const body = $('shareBody');
  $('sharing').showModal();
  if (shelf.preview) {
    body.textContent = 'This is a local preview. After cloud setup, open this menu to pair another phone with a one-time QR code.';
    return;
  }
  body.textContent = 'Creating a one-time code…';
  try {
    const {code} = await request('share', {});
    const qr = await QRCode.toDataURL(`${location.origin}/#pair=${code}`, {width:360, margin:2});
    body.innerHTML = `<p>Scan with the other phone, or enter this code there. It gives full access to your shelf.</p>
      <img alt="One-time pairing QR code"><b></b>
      <p>Valid once for 10 minutes. Opening Share shelf again replaces this code.</p>`;
    body.querySelector('img').src = qr;
    body.querySelector('b').textContent = code;
  } catch { body.textContent = 'Could not create a code. Check your connection.'; }
};
$('sharing').onclose = () => $('shareBody').replaceChildren();
$('pair').onsubmit = async e => {
  e.preventDefault();
  try {
    await request('join', {code:$('code').value.trim()});
    $('code').value = $('joinError').textContent = '';
    await sync();
  } catch (err) {
    $('joinError').textContent = err.status ? err.message : 'Could not connect. Try again.';
  }
};
$('sync').onclick = $('retry').onclick = () => sync();
document.onvisibilitychange = () => { if (!document.hidden) sync(); };
setInterval(() => { if (!document.hidden && shelf) sync(); }, 5000);
icons();
if (location.hash.startsWith('#pair=')) {
  $('code').value = location.hash.slice(6);
  history.replaceState(null, '', '/');
  $('join').hidden = false;
  $('pair').requestSubmit();
} else sync();
