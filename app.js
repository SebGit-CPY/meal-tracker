const VERSION = 13; // same number as in sw.js
const GROUPS = ['Fats', 'Proteins', 'Starches', 'Fruits', 'Veggies'];
const ONE = ['fat', 'protein', 'starch', 'fruit', 'veggie'];
const START_LIMITS = [3, 3, 3, 3, 3]; // placeholders, set on the Limits page
const SIZES = [['Full', 1], ['Double', 2], ['¾', 3/4], ['⅔', 2/3], ['Half', 1/2], ['⅓', 1/3], ['¼', 1/4]];
const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks', 'Sides', 'Treats'];
const WEEK = 7 * 24 * 3600 * 1000;

// ---------- numbers ----------
const FRACTIONS = { '⅛':1/8, '⅙':1/6, '¼':1/4, '⅓':1/3, '⅜':3/8, '½':1/2, '⅝':5/8, '⅔':2/3, '¾':3/4, '⅚':5/6, '⅞':7/8, '⅕':1/5, '⅖':2/5, '⅗':3/5, '⅘':4/5 };
const FRACTION = new RegExp('[' + Object.keys(FRACTIONS).join('') + ']');
const clean = n => Math.round(n * 1e6) / 1e6;
function fmt(n) {
  const whole = Math.floor(n + 0.005), rest = n - whole;
  if (Math.abs(rest) < 0.005) return String(whole);
  const f = Object.keys(FRACTIONS).find(k => !'⅕⅖⅗⅘'.includes(k) && Math.abs(FRACTIONS[k] - rest) < 0.004);
  return f ? (whole || '') + f : String(Math.round(n * 100) / 100);
}
// Reads 2, 1.25, 1/3, 1 1/4, ½ and 1½. Anything else is NaN.
function readNumber(text) {
  let s = text.trim().replace(',', '.'), extra = 0;
  const f = s.match(FRACTION);
  if (f) { if (!s.endsWith(f[0])) return NaN; extra = FRACTIONS[f[0]]; s = s.slice(0, -1).trim(); if (!s) return extra; if (!/^\d+$/.test(s)) return NaN; }
  const m = s.match(/^(?:(\d+)\s+)?(\d+)\/([1-9]\d*)$/);
  return m && !f ? Number(m[1] || 0) + m[2] / m[3] : /^(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) + extra : NaN;
}
const parse = text => { const n = readNumber(text); return n <= 99 ? n : NaN; };
const times = (counts, m) => counts.map(c => clean(c * m));
const AMOUNT = new RegExp(`(?:\\d+\\s+)?\\d+/[1-9]\\d*|(?:\\d+\\s?)?${FRACTION.source}|\\d*\\.?\\d+`, 'g');
const amountFor = (text, m) => text.replace(AMOUNT, n => fmt(readNumber(n) * m));
const describe = counts => counts.map((c, i) => c ? `${fmt(c)} ${c > 1 ? GROUPS[i].toLowerCase() : ONE[i]}` : '').filter(Boolean).join(', ') || 'no boxes';
const timesCal = (cal, m) => cal == null ? null : Math.round(cal * m); // null means nobody entered calories
const describeAll = (counts, cal) => describe(counts) + (cal == null ? '' : ` · ${cal} calories`);

// ---------- dates ----------
const dateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => dateKey(new Date());
const toDate = key => { const [y, m, d] = key.split('-'); return new Date(y, m - 1, d, 12); };
const moveDay = (key, by) => { const d = toDate(key); d.setDate(d.getDate() + by); return dateKey(d); };
const showDate = key => toDate(key).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

// ---------- storage ----------
let db, S, day = today(), tab = 'Today', view = { q: '', only: 'All' };
const ask = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const finished = tx => new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = tx.onerror = () => no(tx.error || new Error('Could not save.')); });
const fresh = () => ({ limits: [{ from: today(), v: START_LIMITS }], days: {}, recipes: [], startedAt: Date.now(), changedAt: 0, backupAt: 0 });
const openDb = () => { const r = indexedDB.open('meal-tracker', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); return ask(r); };
const load = async () => await ask(db.transaction('kv').objectStore('kv').get('state')) || fresh();
const getPhoto = id => ask(db.transaction('kv').objectStore('kv').get('photo:' + id));

// Re-reads inside the transaction so a second open window cannot overwrite this one.
async function change(edit) {
  const tx = db.transaction('kv', 'readwrite'), store = tx.objectStore('kv'), end = finished(tx);
  end.catch(() => {});
  const s = await ask(store.get('state')) || fresh();
  s.changedAt = Date.now();
  let result;
  try { result = edit(s, store); store.put(s, 'state'); } catch (e) { tx.abort(); throw e; }
  await end;
  S = s; render();
  return result;
}
const limitsFor = (s, date) => s.limits.filter(l => l.from <= date).pop() || s.limits[0];
const totals = (s, date) => GROUPS.map((_, i) => clean((s.days[date] || []).reduce((t, e) => t + e.counts[i], 0)));

const calUsed = list => list.reduce((t, e) => t + (e.cal ?? 0), 0);
// One full serving goes over nothing. A recipe with no calories entered is judged on its boxes.
function fits(s, r, date) {
  const used = totals(s, date), limit = limitsFor(s, date);
  return r.counts.every((c, i) => !c || used[i] + c <= limit.v[i] + 0.005) && (limit.cal == null || r.cal == null || calUsed(s.days[date] || []) + r.cal <= limit.cal);
}
function putEntry(s, date, entry, at) {
  const r = entry.recipeId && s.recipes.find(r => r.id === entry.recipeId);
  entry.tookOff = r ? Math.min(r.prepped, entry.size) : 0;
  if (r) r.prepped = clean(r.prepped - entry.tookOff);
  const list = s.days[date] ||= [];
  list.splice(at ?? list.length, 0, entry);
}
function dropEntry(s, date, id) {
  const list = s.days[date] || [], at = list.findIndex(e => e.id === id);
  if (at < 0) return;
  const [entry] = list.splice(at, 1), r = s.recipes.find(r => r.id === entry.recipeId);
  if (r) r.prepped = clean(r.prepped + entry.tookOff);
  return { entry, at };
}
async function eat(date, entry) {
  entry.id = crypto.randomUUID();
  await change(s => putEntry(s, date, entry));
  toast(`Added ${entry.name}`, () => change(s => dropEntry(s, date, entry.id)));
}
async function removeEntry(date, id) {
  const gone = await change(s => dropEntry(s, date, id));
  if (gone) toast(`Removed ${gone.entry.name}`, () => change(s => putEntry(s, date, gone.entry, gone.at)));
}

// ---------- page building ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) el[k] = v; else if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}
const btn = (text, onclick, cls) => h('button', { type: 'button', class: cls, onclick: async () => { try { await onclick(); } catch (e) { toast(problem(e)); } } }, text);
const problem = e => e.name === 'QuotaExceededError' ? 'The tablet is out of space, so that was not saved.' : e.message || 'Something went wrong. That was not saved.';
let guideOpen; // the weekly guide being looked at, or the newest
let toastTimer;
function toast(text, undo) {
  const box = document.querySelector('#toast');
  clearTimeout(toastTimer);
  box.replaceChildren(h('span', { class: 'grow' }, text), ...(undo ? [btn('Undo', async () => { box.replaceChildren(); await undo(); })] : []));
  toastTimer = setTimeout(() => box.replaceChildren(), 8000);
}
// actions: [text, handler, class]. A handler that throws keeps the window open and shows why.
function popup(title, body, actions = [], closeText = 'Cancel') {
  const err = h('p', { class: 'err', role: 'alert' });
  const d = h('dialog', { 'aria-label': title }, h('h2', { tabindex: -1, autofocus: true }, title), body, err);
  const buttons = actions.map(([text, run, cls]) => h('button', { type: 'button', class: cls, onclick: async () => {
    buttons.forEach(b => b.disabled = true); err.textContent = '';
    try { await run(); d.close(); } catch (e) { err.textContent = problem(e); err.scrollIntoView({ block: 'nearest' }); }
    buttons.forEach(b => b.disabled = false);
  } }, text));
  d.append(h('div', { class: 'row acts' }, ...buttons, h('button', { type: 'button', onclick: () => d.close() }, closeText)));
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  return d;
}
function stepper(name, value, step = 0.25) {
  const input = h('input', { 'aria-label': name, value: value == null ? '' : fmt(value), class: value == null && 'check', placeholder: '?', autocomplete: 'off', onfocus: () => input.select() });
  const move = by => { input.value = fmt(clean(Math.min(99, Math.max(0, (parse(input.value) || 0) + by)))); };
  const el = h('div', { class: 'step' }, h('span', {}, name),
    h('button', { type: 'button', 'aria-label': `Less ${name}`, onclick: () => move(-step) }, '–'), input,
    h('button', { type: 'button', 'aria-label': `More ${name}`, onclick: () => move(step) }, '+'));
  el.read = () => { const n = parse(input.value); if (Number.isNaN(n)) { input.focus(); throw new Error(`${name}: please enter a number like 2, 1.5 or 1/3.`); } return clean(n); };
  return el;
}
const steppers = values => GROUPS.map((g, i) => stepper(g, values[i]));
function calorieField(label, value) {
  const input = h('input', { inputmode: 'numeric', autocomplete: 'off', value });
  const el = h('label', {}, `${label} (optional)`, input);
  el.read = () => {
    const t = input.value.trim();
    if (!t) return null;
    if (!/^\d{1,4}(\.\d+)?$/.test(t)) { input.focus(); throw new Error('Calories: please enter a number like 350, or leave it blank.'); }
    return Math.round(t);
  };
  return el;
}
function sizePicker(onpick) {
  const el = h('div', { class: 'sizes', role: 'group', 'aria-label': 'Serving size' });
  const pick = i => { el.size = SIZES[i]; [...el.children].forEach((b, j) => b.setAttribute('aria-pressed', i === j)); onpick(SIZES[i][1]); };
  el.append(...SIZES.map(([text], i) => h('button', { type: 'button', onclick: () => pick(i) }, text)));
  pick(0);
  return el;
}
function picker(title, draw, extra) {
  const list = h('div');
  const input = h('input', { type: 'search', 'aria-label': 'Search', placeholder: 'Search', oninput: () => list.replaceChildren(...draw(input.value.trim().toLowerCase(), () => d.close())) });
  const d = popup(title, h('div', {}, input, list), extra);
  list.append(...draw('', () => d.close()));
}
const none = text => h('p', { class: 'soft' }, text);

// ---------- adding food ----------
function pickFood() {
  const date = day;
  picker('Single food', (q, close) => {
    const section = (title, color, foods) => {
      const hits = foods.filter(f => f.name.toLowerCase().includes(q));
      return hits.length ? [h('h3', { class: 'pickhead', style: `--c:${color}` }, title), ...hits.map(f =>
        h('button', { type: 'button', class: 'pick', onclick: () => { close(); foodSize(f, date); } }, f.name, h('small', {}, `${f.amount} = ${describeAll(f.counts, f.cal)}`)))] : [];
    };
    const out = [...section('My foods', 'var(--main)', byName(S.foods || []).filter(f => f.group == null)),
      ...GROUPS.flatMap((g, i) => section(g, `var(--g${i})`, (S.foods || []).filter(f => f.group === i)))];
    return out.length ? out : [none(S.foods?.length ? 'No food by that name. Add it to your list below, or use Quick add for a one-time food.' : 'Your food list is empty. Import your food file on the Backup page, or add foods one at a time below.')];
  }, [['Add a new food', () => editFood(null, date), 'go']]);
}
function foodSize(f, date) {
  const info = h('p', { 'aria-live': 'polite' }), cal = calorieField('Calories for this amount');
  const size = sizePicker(m => {
    info.replaceChildren(h('b', {}, amountFor(f.amount, m)), ` checks off ${describe(times(f.counts, m))}`);
    if (f.cal != null) cal.querySelector('input').value = timesCal(f.cal, m);
  });
  const d = popup(f.name, h('div', {}, size, info, cal, f.id && h('div', { class: 'row' }, btn('Edit food', () => { d.close(); editFood(f, date); }), btn('Delete food', async () => { await deleteFood(f.id); d.close(); }, 'bad'))),
    [['Add', () => eat(date, { name: f.name, cal: cal.read(), size: size.size[1], label: `${size.size[0]}, ${amountFor(f.amount, size.size[1])}`, counts: times(f.counts, size.size[1]) }), 'go']]);
}
function editFood(f, date) {
  const name = h('input', { maxlength: 80, value: f?.name }), amount = h('input', { maxlength: 40, value: f?.amount, placeholder: '1 cup' });
  const steps = steppers(f?.counts || [0, 0, 0, 0, 0]), cal = calorieField('Calories for that amount', f?.cal);
  popup(f ? 'Edit food' : 'Add a new food', h('div', {}, h('label', {}, 'Name', name), h('label', {}, 'Full amount, like 1 cup or 3 oz', amount), h('h3', {}, 'Boxes for that amount'), steps, cal), [['Save', async () => {
    const next = { ...f, id: f?.id || crypto.randomUUID(), name: name.value.trim(), amount: amount.value.trim(), counts: steps.map(s => s.read()), cal: cal.read() };
    if (!next.name) { name.focus(); throw new Error('Give the food a name.'); }
    if (!next.amount) { amount.focus(); throw new Error('Enter the amount, like 1 cup.'); }
    await change(s => { s.foods ||= []; const at = s.foods.findIndex(x => x.id === next.id); s.foods.splice(at < 0 ? s.foods.length : at, 1, next); });
    foodSize(next, date);
  }, 'go']]);
}
async function deleteFood(id) {
  const gone = await change(s => { const x = (s.foods || []).find(x => x.id === id); s.foods = (s.foods || []).filter(x => x.id !== id); return x; });
  if (gone) toast(`Deleted ${gone.name}`, () => change(s => { s.foods.push(gone); }));
}
// Everything eaten in the last week, newest first, each different thing once.
function recent() {
  const seen = new Map();
  for (let i = 0; i <= 7; i++) for (const { name, recipeId, size, label, counts, cal } of [...(S.days[moveDay(today(), -i)] || [])].reverse()) {
    const key = JSON.stringify([name, label, counts, cal ?? null]);
    if (!seen.has(key)) seen.set(key, { name, recipeId, size, label, counts, cal });
  }
  return [...seen.values()];
}
function eatAgain() {
  const date = day;
  picker('Eat it again', (q, close) => {
    const hits = recent().filter(e => e.name.toLowerCase().includes(q));
    return hits.length ? hits.map(e => h('button', { type: 'button', class: 'pick', onclick: () => { close(); eat(date, { ...e }).catch(x => toast(problem(x))); } }, e.name + (e.label ? `, ${e.label}` : ''), h('small', {}, describeAll(e.counts, e.cal))))
      : [none(q ? 'Nothing by that name in the last week.' : 'Nothing recorded in the last week.')];
  });
}
function quickAdd() {
  const date = day, name = h('input', { maxlength: 80, placeholder: 'Burger and fries' }), steps = steppers([0, 0, 0, 0, 0]), calField = calorieField('Calories');
  popup('Quick add', h('div', {}, h('label', {}, 'What was it? (optional)', name), steps, calField, none('Counts for this day only. It is not saved as a recipe.')), [['Add', () => {
    const counts = steps.map(s => s.read()), cal = calField.read();
    if (!counts.some(Boolean) && !cal) throw new Error('Set at least one box or enter calories first.');
    return eat(date, { name: name.value.trim() || 'Quick add', size: 1, label: '', counts, cal });
  }, 'go']]);
}
const byName = list => [...list].sort((a, b) => a.name.localeCompare(b.name));
const FITS = 'Fits what’s left';
// Her own groups exist for as long as a recipe is in them.
const allGroups = () => [...MEALS, ...[...new Set(S.recipes.flatMap(r => r.groups || []))].filter(g => !MEALS.includes(g)).sort((a, b) => a.localeCompare(b))];
// view keeps the search and the chosen group: { q, only }
function recipeList(view, date, onpick) {
  const list = h('div'), has = m => S.recipes.some(r => r.groups?.includes(m));
  const chips = ['All', FITS, ...allGroups().filter(has)].map(name => h('button', { type: 'button', onclick: () => { view.only = name; draw(); } }, name));
  function draw() {
    if (!chips.some(c => c.textContent === view.only)) view.only = 'All';
    chips.forEach(c => c.setAttribute('aria-pressed', c.textContent === view.only));
    const q = view.q.trim().toLowerCase();
    const hits = byName(S.recipes).filter(r => r.name.toLowerCase().includes(q) && (view.only === 'All' || (view.only === FITS ? fits(S, r, date) : r.groups?.includes(view.only))));
    list.replaceChildren(...(hits.length ? hits.map(r => h('button', { type: 'button', class: 'pick', onclick: () => onpick(r) }, r.name,
      h('small', {}, describeAll(r.counts, r.cal) + (r.prepped ? ` · ${fmt(r.prepped)} prepped` : '')))) : [none(!S.recipes.length ? 'No recipes yet.' : q ? 'No recipe by that name here.' : 'No full serving fits in what’s left.')]));
  }
  draw();
  return h('div', {}, h('p', {}, h('input', { type: 'search', 'aria-label': 'Search recipes', placeholder: 'Search recipes', value: view.q, oninput: e => { view.q = e.target.value; draw(); } })),
    h('div', { class: 'sizes', role: 'group', 'aria-label': 'Show' }, chips), list);
}
function chooseRecipe(title, date, onpick) {
  const d = popup(title, recipeList({ q: '', only: 'All' }, date, r => { d.close(); onpick(r); }), S.recipes.length ? [] : [['Add a recipe', () => editRecipe(), 'go']]);
}
const pickRecipe = () => { const date = day; chooseRecipe('Choose a recipe', date, r => showRecipe(r, date).catch(e => toast(problem(e)))); };

// ---------- recipes ----------
async function showRecipe(r, date) {
  const photo = r.photo && await getPhoto(r.id);
  const info = h('p', { 'aria-live': 'polite' });
  const size = sizePicker(m => info.replaceChildren(`Checks off ${describeAll(times(r.counts, m), timesCal(r.cal, m))}`));
  const d = popup(r.name, h('div', {}, size, info, photo && h('img', { src: photo, alt: `Recipe card for ${r.name}` }), r.notes && h('p', { class: 'notes' }, r.notes),
    h('div', { class: 'row' }, btn('Edit', () => { d.close(); editRecipe(r, photo); }), btn('Delete', async () => { await deleteRecipe(r.id); d.close(); }, 'bad'))),
    [[date === today() ? 'Add to today' : `Add to ${showDate(date)}`, () => eat(date, { name: r.name, recipeId: r.id, size: size.size[1], label: size.size[0], counts: times(r.counts, size.size[1]), cal: timesCal(r.cal, size.size[1]) }), 'go']], 'Close');
}
async function deleteRecipe(id) {
  const photo = await getPhoto(id);
  const gone = await change((s, store) => { const at = s.recipes.findIndex(r => r.id === id); store.delete('photo:' + id); return at < 0 ? null : s.recipes.splice(at, 1)[0]; });
  if (gone) toast(`Deleted ${gone.name}`, () => change((s, store) => { s.recipes.push(gone); if (photo) store.put(photo, 'photo:' + id); }));
}
// scan: { crop, left, next } when checking a card that was read by scan.js
function editRecipe(r, photo, scan) {
  const name = h('input', { maxlength: 80, value: r?.name }), notes = h('textarea', { rows: 5 }), steps = steppers(r?.counts || [0, 0, 0, 0, 0]), cal = calorieField('Calories for one serving', r?.cal);
  notes.value = r?.notes || '';
  const area = h('div'), file = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': 'Choose a picture' });
  const names = allGroups(), newGroup = h('input', { maxlength: 30, autocomplete: 'off', placeholder: 'Soups' });
  const groups = names.map(m => h('button', { type: 'button', 'aria-pressed': String(!!r?.groups?.includes(m)), onclick: e => e.target.setAttribute('aria-pressed', e.target.getAttribute('aria-pressed') !== 'true') }, m));
  const setPhoto = p => { photo = p; area.replaceChildren(...(p ? [h('img', { src: p, alt: 'Recipe card' })] : []),
    h('div', { class: 'row' }, btn(p ? 'Retake photo' : 'Take a photo', () => takePhoto(setPhoto)), btn('Choose a picture', () => file.click()), ...(p ? [btn('Remove photo', () => setPhoto(null), 'bad')] : []))); };
  const fileErr = h('p', { class: 'err', role: 'alert' });
  file.onchange = async () => {
    fileErr.textContent = '';
    try { if (file.files[0]) setPhoto(shrink(await createImageBitmap(file.files[0]))); } catch { fileErr.textContent = 'That picture could not be opened. Try a JPG or PNG.'; }
    file.value = '';
  };
  setPhoto(photo);
  const same = scan && S.recipes.some(x => x.name.toLowerCase() === r.name.toLowerCase()), unread = scan ? GROUPS.filter((_, i) => r.counts[i] == null) : [];
  const d = popup(scan ? `Check this card (${scan.left} to go)` : r ? 'Edit recipe' : 'Add recipe', h('div', {},
    same && h('p', { class: 'err' }, 'You already have a recipe with this name. Skip it if it is the same one.'), h('label', {}, 'Name', name), h('h3', {}, 'Groups (pick any that apply)'), h('div', { class: 'sizes', role: 'group', 'aria-label': 'Groups' }, groups), h('label', {}, 'Or make a new group (optional)', newGroup), h('h3', {}, 'Boxes for one serving'),
    scan && h('p', {}, 'Compare every number with the card.', unread.length > 0 && h('b', { class: 'err' }, ` Could not read ${unread.join(', ').toLowerCase()}. Please fill in.`), r.cal == null && h('b', { class: 'err' }, ' No calories found.')),
    scan?.crop && h('img', { class: 'strip', src: scan.crop, alt: 'The box numbers and calories on the card' }), steps, cal,
    h('h3', {}, 'Recipe card'), area, file, fileErr, h('label', { style: 'margin-top:18px' }, 'Notes, ingredients or steps (optional)', notes)), [[scan ? 'Save and next' : 'Save', async () => {
    const next = { name: name.value.trim(), counts: steps.map(s => s.read()), cal: cal.read(), notes: notes.value.trim(), groups: names.filter((_, i) => groups[i].getAttribute('aria-pressed') === 'true'), photo: !!photo };
    if (!next.name) { name.focus(); throw new Error('Give the recipe a name.'); }
    const typed = newGroup.value.trim(), group = names.find(g => g.toLowerCase() === typed.toLowerCase()) || typed;
    if (['All', FITS].includes(group)) { newGroup.focus(); throw new Error('That name is already used by a button. Pick another group name.'); }
    if (group && !next.groups.includes(group)) next.groups.push(group);
    await change((s, store) => {
      let old = r && s.recipes.find(x => x.id === r.id);
      if (!old) s.recipes.push(old = { id: r?.id || crypto.randomUUID(), prepped: 0 });
      Object.assign(old, next);
      if (photo) store.put(photo, 'photo:' + old.id); else store.delete('photo:' + old.id);
    });
    toast(`Saved ${next.name}`);
    scan?.next();
  }, 'go'], ...(scan ? [['Skip this card', scan.next]] : [])], scan ? 'Stop for now' : 'Cancel');
  if (scan) d.addEventListener('close', render);
}
function shrink(source, max = 1800) {
  const w = source.videoWidth || source.width, ht = source.videoHeight || source.height, k = Math.min(1, max / Math.max(w, ht));
  const c = h('canvas', { width: Math.round(w * k), height: Math.round(ht * k) });
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
async function takePhoto(use) {
  let stream, cams = [], at = 0;
  const video = h('video', { autoplay: true, playsinline: true });
  video.muted = true;
  const stop = () => stream?.getTracks().forEach(t => t.stop());
  const start = async pick => { stop(); stream = await navigator.mediaDevices.getUserMedia({ video: { ...pick, width: { ideal: 1920 }, height: { ideal: 1080 } } }); video.srcObject = stream; };
  const cannot = 'The camera could not be opened. Take the picture with the Camera app, then use "Choose a picture".';
  const status = h('p', { class: 'err', role: 'alert' }), more = h('div');
  const d = popup('Take a photo', h('div', {}, video, status, more), [['Take photo', () => { if (!video.videoWidth) throw new Error('The camera is not ready yet.'); use(shrink(video)); }, 'go']]);
  d.addEventListener('close', stop);
  try {
    await start({ facingMode: 'environment' });
    if (!d.open) return stop();
    cams = (await navigator.mediaDevices.enumerateDevices()).filter(c => c.kind === 'videoinput');
    at = cams.findIndex(c => c.deviceId === stream.getVideoTracks()[0].getSettings().deviceId);
    if (cams.length > 1) more.append(btn('Switch camera', async () => { at = (at + 1) % cams.length; try { await start({ deviceId: { exact: cams[at].deviceId } }); status.textContent = ''; } catch { status.textContent = cannot; } }));
  } catch { status.textContent = cannot; }
}

// ---------- weekly guide ----------
const guideKey = (g, i) => `photo:${g.id}:${i}`;
const guidePhotos = g => Promise.all(Array.from({ length: g.pages }, (_, i) => ask(db.transaction('kv').objectStore('kv').get(guideKey(g, i)))));
function putGuide(s, store, g, photos) {
  const old = (s.guides ||= []).findIndex(x => x.id === g.id);
  if (old >= 0) for (let i = 0; i < s.guides[old].pages; i++) store.delete(guideKey(g, i));
  s.guides.splice(old < 0 ? s.guides.length : old, 1, { ...g, pages: photos.length });
  photos.forEach((p, i) => store.put(p, guideKey(g, i)));
}
function editGuide(g, photos = []) {
  const name = h('input', { maxlength: 80, value: g?.name || `Week of ${toDate(today()).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}` });
  const list = h('div'), status = h('p', { class: 'err', role: 'alert' });
  const file = h('input', { type: 'file', multiple: true, accept: 'image/*,application/pdf,.pdf', hidden: true, 'aria-label': 'Guide pages', onchange: async () => {
    const files = [...file.files]; file.value = ''; status.textContent = 'Opening…';
    try { photos.push(...await pictures(files)); status.textContent = ''; } catch (e) { status.textContent = e.message; }
    draw();
  } });
  const draw = () => list.replaceChildren(...photos.map((p, i) => h('div', {}, h('img', { class: 'strip', src: p, alt: `Page ${i + 1}` }), h('div', { class: 'row', style: 'margin-bottom:18px' },
    btn('Turn', async () => { const image = new Image(); image.src = p; await image.decode(); photos[i] = shrink(turned(image, 90), 2200); draw(); }), btn('Remove page', () => { photos.splice(i, 1); draw(); }, 'bad')))));
  draw();
  popup(g ? 'Edit weekly guide' : 'Add weekly guide', h('div', {}, h('label', {}, 'Name', name), h('div', { class: 'row', style: 'margin-bottom:18px' }, btn('Take a photo', () => takePhoto(p => { photos.push(p); draw(); })), btn('Choose scans or pictures', () => file.click())), file, status, list), [['Save', async () => {
    if (!name.value.trim()) { name.focus(); throw new Error('Give it a name, like the week it is for.'); }
    if (!photos.length) throw new Error('Add at least one page first.');
    const next = { id: g?.id || crypto.randomUUID(), name: name.value.trim(), added: g?.added || Date.now() };
    guideOpen = next.id;
    await change((s, store) => putGuide(s, store, next, photos));
    toast(`Saved ${next.name}`);
  }, 'go']]);
}
async function deleteGuide(g) {
  const photos = await guidePhotos(g);
  await change((s, store) => { s.guides = s.guides.filter(x => x.id !== g.id); photos.forEach((_, i) => store.delete(guideKey(g, i))); });
  toast(`Deleted ${g.name}`, () => change((s, store) => putGuide(s, store, g, photos)));
}

// ---------- prepped ----------
function setPrepped(r, adding) {
  const step = stepper(adding ? 'Portions made' : 'Portions left', adding ? 1 : r.prepped, 1);
  popup(r.name, step, [['Save', () => { const n = step.read(); return change(s => { const x = s.recipes.find(x => x.id === r.id); if (x) x.prepped = clean(adding ? x.prepped + n : n); }); }, 'go']]);
}

// ---------- backup ----------
async function saveBackup() {
  const store = db.transaction('kv').objectStore('kv');
  const [keys, values] = await Promise.all([ask(store.getAllKeys()), ask(store.getAll())]);
  const photos = {};
  keys.forEach((k, i) => { if (k.startsWith('photo:')) photos[k.slice(6)] = values[i]; });
  const url = URL.createObjectURL(new Blob([JSON.stringify({ app: 'meal-tracker', version: 1, state: values[keys.indexOf('state')] || S, photos })], { type: 'application/json' }));
  h('a', { href: url, download: `Meal Tracker backup ${today()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  await change(s => { s.backupAt = s.changedAt; });
  toast('Backup saved to Downloads');
}
const nums = v => Array.isArray(v) && v.length === 5 && v.every(n => Number.isFinite(n) && n >= 0), text = t => typeof t === 'string';
const cal = c => c == null || (Number.isFinite(c) && c >= 0); // backups from before calories have none
const isGroups = g => Array.isArray(g) && g.every(text);
const isPhoto = p => text(p) && p.startsWith('data:image/');
const isFood = f => text(f?.name) && text(f.amount) && nums(f.counts) && cal(f.cal) && (f.group == null || GROUPS[f.group] !== undefined);
function checkBackup(b) {
  const date = d => /^\d{4}-\d\d-\d\d$/.test(d);
  const s = b?.state;
  const ok = b?.app === 'meal-tracker' && b.version === 1 && s && b.photos && typeof b.photos === 'object'
    && Array.isArray(s.limits) && s.limits.length && s.limits.every(l => date(l?.from) && nums(l.v) && cal(l.cal))
    && (s.foods == null || Array.isArray(s.foods) && s.foods.every(f => isFood(f) && text(f.id)))
    && (s.guides == null || Array.isArray(s.guides) && s.guides.every(g => text(g?.id) && text(g.name) && Number.isFinite(g.added) && Number.isInteger(g.pages) && g.pages >= 0 && g.pages < 100))
    && Array.isArray(s.recipes) && s.recipes.every(r => text(r?.id) && text(r.name) && text(r.notes) && nums(r.counts) && cal(r.cal) && (r.groups == null || isGroups(r.groups)) && Number.isFinite(r.prepped))
    && s.days && typeof s.days === 'object' && Object.entries(s.days).every(([d, list]) => date(d) && Array.isArray(list) && list.every(e => text(e?.id) && text(e.name) && text(e.label) && nums(e.counts) && cal(e.cal) && Number.isFinite(e.size) && Number.isFinite(e.tookOff)))
    && Object.values(b.photos).every(isPhoto);
  if (!ok) throw new Error('That is not a Meal Tracker backup, or it is damaged. Nothing was changed.');
  return b;
}
const readJson = async file => { try { return JSON.parse(await file.text()); } catch { return null; } };
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// Adds foods and recipes from an import file, or from a backup made on another device. Never replaces or removes anything.
async function importFile(file) {
  let b = await readJson(file), guides = [], photos;
  if (b?.state) {
    checkBackup(b);
    photos = b.photos;
    guides = (b.state.guides || []).filter(g => !(S.guides || []).some(x => x.id === g.id)).sort((x, y) => x.added - y.added);
    b = { app: b.app, kind: 'import', version: 1, foods: b.state.foods || [], recipes: b.state.recipes.map(r => ({ ...r, groups: r.groups || [], photo: b.photos[r.id] })) };
  }
  if (!(b?.app === 'meal-tracker' && b.kind === 'import' && b.version === 1 && Array.isArray(b.foods) && b.foods.every(isFood) && Array.isArray(b.recipes)
    && b.recipes.every(r => text(r?.name) && text(r.notes) && nums(r.counts) && cal(r.cal) && isGroups(r.groups) && (r.photo == null || isPhoto(r.photo)))))
    throw new Error('That is not a Meal Tracker import file, or it is damaged. Nothing was added.');
  const known = (list, x) => (list || []).some(y => y.name.toLowerCase() === x.name.toLowerCase());
  const foods = b.foods.filter(f => !known(S.foods, f)), skipped = b.foods.length - foods.length;
  const ticks = b.recipes.map(r => h('input', { type: 'checkbox', class: 'tick', 'aria-label': `Add ${r.name}`, checked: !known(S.recipes, r) }));
  popup('Import', h('div', {}, b.foods.length > 0 && h('p', {}, `${count(foods.length, 'new food')} for your food list.${skipped ? ` ${skipped} already there will be skipped.` : ''}`),
    guides.length > 0 && h('p', {}, `${count(guides.length, 'weekly guide')}: ${guides.map(g => g.name).join(', ')}`),
    b.recipes.length > 0 && h('p', {}, 'Check each recipe against its card, and untick any you do not want.'),
    h('ul', {}, b.recipes.map((r, i) => h('li', {}, ticks[i], h('div', { class: 'grow' }, r.name, h('small', {}, describeAll(r.counts, r.cal)), known(S.recipes, r) && h('small', { class: 'err' }, 'You already have a recipe with this name.'),
      r.photo && h('details', {}, h('summary', {}, 'See the card'), h('img', { src: r.photo, alt: `Recipe card for ${r.name}` }))))))), [['Add', async () => {
    const chosen = b.recipes.filter((_, i) => ticks[i].checked);
    if (!foods.length && !chosen.length && !guides.length) throw new Error('There is nothing new to add.');
    await change((s, store) => {
      s.foods = [...(s.foods || []), ...foods.map(({ name, amount, counts, cal, group }) => ({ id: crypto.randomUUID(), name, amount, counts, cal, group }))];
      for (const g of guides) putGuide(s, store, { id: g.id, name: g.name, added: g.added }, Array.from({ length: g.pages }, (_, i) => photos[`${g.id}:${i}`]).filter(Boolean));
      for (const { name, counts, cal, notes, groups, photo } of chosen) {
        const id = crypto.randomUUID();
        s.recipes.push({ id, name, counts, cal, notes, groups, photo: !!photo, prepped: 0 });
        if (photo) store.put(photo, 'photo:' + id);
      }
    });
    toast(`Added ${count(foods.length, 'food')} and ${count(chosen.length, 'recipe')}${guides.length ? `, plus ${count(guides.length, 'weekly guide')}` : ''}`);
  }, 'go']]);
}
async function restore(file) {
  const b = checkBackup(await readJson(file));
  popup('Restore this backup?', h('p', {}, `It has ${count(b.state.recipes.length, 'recipe')} and ${count(Object.keys(b.state.days).length, 'day')}. Everything in the app now will be replaced, and this cannot be undone.`),
    [['Replace everything', async () => {
      await change((s, store) => {
        store.clear();
        for (const k of Object.keys(s)) delete s[k];
        Object.assign(s, b.state, { changedAt: Date.now() });
        s.backupAt = s.changedAt; s.startedAt ||= s.changedAt;
        for (const [id, p] of Object.entries(b.photos)) store.put(p, 'photo:' + id);
      });
      toast('Backup restored');
    }, 'bad']]);
}
const backupDue = s => s.changedAt > s.backupAt && Date.now() - (s.backupAt || s.startedAt) > WEEK;

// ---------- pages ----------
function boxes(used, limit, i) {
  const out = [], total = Math.min(30, Math.ceil(Math.max(used, limit) - 0.005));
  const add = (width, fill, over) => out.push(h('span', { class: over ? 'box x' : 'box', style: `width:${Math.max(8, 32 * width)}px` }, h('i', { style: `width:${100 * fill}%` })));
  for (let n = 0; n < total; n++) {
    const inside = Math.min(1, limit - n);
    if (inside > 0.005) add(inside, Math.min(1, Math.max(0, used - n) / inside));
    const from = Math.max(n, limit), extra = Math.min(n + 1, used) - from;
    if (extra > 0.005) add(extra, 1, true);
  }
  return h('div', { class: 'boxes', 'aria-hidden': 'true', style: `--c:var(--g${i})` }, out);
}
function calorieRow(list, limit) {
  const known = list.filter(e => e.cal != null), missing = list.length - known.length;
  if (limit == null && !known.length) return null;
  const used = calUsed(list), left = limit - used;
  return h('div', { class: 'group' }, h('div', { class: 'row' }, h('b', {}, 'Calories'), h('span', {}, limit == null ? String(used) : `${used} of ${limit}`),
    limit != null && h('span', { class: left < 0 ? 'left over' : 'left' }, left < 0 ? `${-left} over` : left ? `${left} left` : 'Done')),
    missing > 0 && h('small', { class: 'soft' }, `Not counting ${missing} ${missing === 1 ? 'item' : 'items'} with no calories entered.`));
}
const PAGES = {
  Today() {
    const used = totals(S, day), { v: limits, cal: calLimit } = limitsFor(S, day), list = S.days[day] || [], now = day === today();
    return [
      h('div', { class: 'row top' }, h('div', {}, h('h1', {}, now ? 'Today' : showDate(day)), h('div', { class: 'soft' }, now ? showDate(day) : 'Looking at a past day')),
        h('div', { class: 'row' }, btn('‹ Day before', () => { day = moveDay(day, -1); render(); }), !now && btn('Day after ›', () => { day = moveDay(day, 1); render(); }), !now && btn('Back to today', () => { day = today(); render(); }, 'go'))),
      backupDue(S) && h('div', { class: 'panel row' }, h('span', { class: 'grow' }, 'It has been over a week since the last backup.'), btn('Save a backup', saveBackup, 'go')),
      h('div', { class: 'cols' },
        h('section', { class: 'panel', 'aria-label': 'Boxes' }, GROUPS.map((g, i) => {
          const left = clean(limits[i] - used[i]), done = Math.abs(left) < 0.005;
          return h('div', { class: 'group' }, h('div', { class: 'row' }, h('b', {}, g), h('span', {}, `${fmt(used[i])} of ${fmt(limits[i])}`),
            h('span', { class: !done && left < 0 ? 'left over' : 'left' }, done ? 'Done' : left > 0 ? `${fmt(left)} left` : `${fmt(-left)} over`)), boxes(used[i], limits[i], i));
        }), calorieRow(list, calLimit)),
        h('div', {}, h('div', { class: 'adds' }, btn('Recipe', pickRecipe, 'go'), btn('Single food', pickFood, 'go'), btn('Quick add', quickAdd, 'go'), btn('Eat it again', eatAgain, 'go')),
          h('section', { class: 'panel' }, h('h2', {}, now ? 'Eaten today' : 'Eaten that day'), list.length ? h('ul', {}, list.map(e => h('li', {},
            h('div', { class: 'grow' }, e.name + (e.label ? `, ${e.label}` : ''), h('small', {}, describeAll(e.counts, e.cal))),
            h('button', { type: 'button', 'aria-label': `Remove ${e.name}`, onclick: () => removeEntry(day, e.id).catch(x => toast(problem(x))) }, 'Remove')))) : none('Nothing yet.'))))];
  },
  Recipes() {
    return [h('div', { class: 'row top' }, h('h1', {}, 'Recipes'), h('div', { class: 'row' }, scanButtons(), btn('Add recipe', () => editRecipe(), 'go'))),
      h('div', { class: 'panel' }, recipeList(view, today(), r => showRecipe(r, today()).catch(e => toast(problem(e)))))];
  },
  Guide() {
    const guides = [...(S.guides || [])].sort((a, b) => b.added - a.added), g = guides.find(g => g.id === guideOpen) || guides[0], pages = h('div');
    if (g) guidePhotos(g).then(photos => pages.replaceChildren(...photos.filter(Boolean).map((p, i) => h('img', { class: 'strip', src: p, alt: `${g.name}, page ${i + 1}` })))).catch(e => toast(problem(e)));
    return [h('div', { class: 'row top' }, h('h1', {}, 'Weekly guide'), btn('Add weekly guide', () => editGuide(), 'go')),
      h('div', { class: 'panel' }, g ? [h('div', { class: 'row top' }, h('h2', {}, g.name), h('div', { class: 'row' }, btn('Edit', async () => editGuide(g, await guidePhotos(g))), btn('Delete', () => deleteGuide(g), 'bad'))), pages] : none('Nothing here yet. Add a photo or scan of this week’s guide.')),
      guides.length > 1 && h('div', { class: 'panel' }, h('h2', {}, 'Other weeks'), guides.filter(x => x !== g).map(x => h('button', { type: 'button', class: 'pick', onclick: () => { guideOpen = x.id; render(); scrollTo(0, 0); } }, x.name)))];
  },
  Week() {
    const days = Array.from({ length: 7 }, (_, i) => moveDay(today(), -i)).map(date => {
      const list = S.days[date] || [], used = totals(S, date), limit = limitsFor(S, date);
      const over = GROUPS.filter((_, i) => used[i] > limit.v[i] + 0.005);
      if (limit.cal != null && calUsed(list) > limit.cal) over.push('Calories');
      return { date, list, over, text: GROUPS.map((g, i) => `${g} ${fmt(used[i])} of ${fmt(limit.v[i])}`).join(' · ') + (list.some(e => e.cal != null) ? ` · Calories ${calUsed(list)}${limit.cal == null ? '' : ` of ${limit.cal}`}` : '') };
    });
    const kept = days.filter(d => d.list.length);
    return [h('div', { class: 'row top' }, h('div', {}, h('h1', {}, 'Last 7 days'), h('div', { class: 'soft' }, kept.length ? `Within limits on ${kept.filter(d => !d.over.length).length} of ${kept.length} recorded ${kept.length === 1 ? 'day' : 'days'}` : 'Nothing recorded yet'))),
      h('div', { class: 'panel' }, h('ul', {}, days.map(d => h('li', {}, h('div', { class: 'grow' }, h('b', {}, d.date === today() ? 'Today' : showDate(d.date)), ' ',
        d.list.length > 0 && h('span', { class: d.over.length ? 'left over' : 'left' }, d.over.length ? `Over on ${d.over.join(', ').toLowerCase()}` : 'Within limits'), h('small', {}, d.list.length ? d.text : 'Nothing recorded')),
        h('button', { type: 'button', 'aria-label': `Open ${showDate(d.date)}`, onclick: () => { day = d.date; tab = 'Today'; render(); scrollTo(0, 0); } }, 'Open')))))];
  },
  Prepped() {
    const list = byName(S.recipes).filter(r => r.prepped > 0.005);
    return [h('div', { class: 'row top' }, h('h1', {}, 'Prepped meals'), btn('I made a batch', () => chooseRecipe('Which recipe?', today(), r => setPrepped(r, true)), 'go')),
      h('div', { class: 'panel' }, list.length ? h('ul', {}, list.map(r => h('li', {}, h('div', { class: 'grow' }, h('b', {}, r.name), h('small', {}, `${fmt(r.prepped)} left`)),
        btn('Ate one', () => eat(today(), { name: r.name, recipeId: r.id, size: 1, label: 'Full', counts: times(r.counts, 1), cal: r.cal }), 'go'), btn('Change', () => setPrepped(r))))) : none('No prepped portions right now. Recipes need to be added on the Recipes page first.'))];
  },
  Limits() {
    const old = limitsFor(S, today()), steps = steppers(old.v), calField = calorieField('Calories a day', old.cal);
    return [h('div', { class: 'row top' }, h('h1', {}, 'Daily limits')), h('div', { class: 'panel' }, none('Changes start today and stay until you change them again. Past days keep the limits they had.'), steps, calField,
      btn('Save limits', async () => {
        const v = steps.map(s => s.read()), cal = calField.read(), from = today();
        await change(s => { s.limits = [...s.limits.filter(l => l.from < from), { from, v, cal }]; });
        toast('Limits saved');
      }, 'go'))];
  },
  Backup() {
    // Without a list, Android offers the camera and recorder. The extra types keep a mislabelled file selectable.
    const chooser = (label, use) => { const file = h('input', { type: 'file', accept: '.json,application/json,text/plain,application/octet-stream', hidden: true, 'aria-label': label, onchange: async () => { const f = file.files[0]; file.value = ''; if (f) try { await use(f); } catch (e) { toast(problem(e)); } } }); return file; };
    const file = chooser('Backup file', restore), add = chooser('Import file', importFile);
    return [h('div', { class: 'row top' }, h('h1', {}, 'Backup')),
      h('div', { class: 'panel' }, h('h2', {}, 'Save a backup'), h('p', {}, 'Recipes and history are kept only on this tablet. A backup is one file with everything in it, photos included. Keep a copy off the tablet, such as in your email. It is not password protected, so only share it with people you trust.'),
        none(S.backupAt ? `Last backup: ${new Date(S.backupAt).toLocaleDateString(undefined, { dateStyle: 'long' })}` : 'No backup yet.'), btn('Save a backup', saveBackup, 'go')),
      h('div', { class: 'panel' }, h('h2', {}, 'Restore a backup'), h('p', {}, 'Brings back everything from a backup file and replaces what is in the app now.'), btn('Choose a backup file', () => file.click()), file),
      h('div', { class: 'panel' }, h('h2', {}, 'Import foods or recipes'), h('p', {}, 'Adds the recipes, foods and weekly guides from an import file, or from a backup made on another device. Everything you already have stays. You can check it first.'), btn('Choose an import file', () => add.click(), 'go'), add), none(`Version ${VERSION}`)];
  },
};
function render() {
  document.querySelector('main').replaceChildren(...PAGES[tab]().filter(Boolean));
  document.querySelector('nav').replaceChildren(...Object.keys(PAGES).map(p => h('button', { type: 'button', 'aria-current': p === tab && 'page', onclick: () => { tab = p; day = today(); guideOpen = null; view = { q: '', only: 'All' }; render(); scrollTo(0, 0); } }, p)));
}

// ---------- start ----------
let lastToday = today();
// Waits for open windows to close, so food being added at midnight lands on the day she started it.
async function refresh() {
  if (document.hidden || document.querySelector('dialog')) return;
  const s = await load(), now = today();
  if (s.changedAt === S.changedAt && now === lastToday) return;
  if (day === lastToday) day = now;
  lastToday = now; S = s; render();
}
(async () => {
  try {
    db = await openDb(); S = await load(); render();
    navigator.storage?.persist?.().catch(() => {});
    let worker;
    navigator.serviceWorker?.register('sw.js').then(r => { worker = r; }).catch(() => {});
    navigator.serviceWorker?.addEventListener('controllerchange', () => {
      if (!document.querySelector('#update')) document.querySelector('main').before(h('div', { id: 'update', role: 'status' }, h('span', { class: 'grow' }, 'A new version is ready.'), btn('Update now', () => location.reload())));
    });
    const again = () => { if (!document.hidden) worker?.update().catch(() => {}); refresh().catch(e => toast(problem(e))); };
    setInterval(() => refresh().catch(e => toast(problem(e))), 20000); addEventListener('focus', again); document.addEventListener('visibilitychange', again);
  } catch (e) {
    document.querySelector('main').replaceChildren(h('div', { class: 'panel' }, h('h1', {}, 'The tracker could not open its saved data'), h('p', {}, 'Close every window of it and open it again. It does not work in a private or incognito window.'), none(String(e.message || e))));
  }
})();
