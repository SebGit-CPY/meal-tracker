// Drives the real app in a browser. Needs Playwright. Run: node test.js [folder for screenshots]
const { chromium } = require('playwright');
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const shots = process.argv[2], tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meal-'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

(async () => {
  // Served from a subfolder, the way GitHub Pages does it
  let newer = false;
  assert.equal(fs.readFileSync(path.join(__dirname, 'sw.js'), 'utf8').match(/'meal-tracker-(\d+)'/)[1], fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').match(/VERSION = (\d+)/)[1], 'version numbers differ');
  const server = require('http').createServer((q, a) => {
    const f = path.join(__dirname, path.normalize(new URL(q.url, 'http://x').pathname.replace(/\/$/, '/index.html')).replace('/app/', '/'));
    if (!q.url.startsWith('/app/') || !fs.existsSync(f)) return a.writeHead(404).end();
    const body = fs.readFileSync(f);
    a.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'text/plain' }).end(newer && f.endsWith('sw.js') ? String(body).replace(/meal-tracker-\d+'/, "meal-tracker-999'") : body);
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}/app/`;
  const opts = { viewport: { width: 1280, height: 800 }, hasTouch: true, permissions: ['camera'], args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] };
  const ctx = await chromium.launchPersistentContext(path.join(tmp, 'a'), opts);
  const errors = [], p = await ctx.newPage();
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => m.type() === 'error' && errors.push(m.text()));
  ctx.on('request', q => { if (!/^(data|blob):/.test(q.url()) && !q.url().startsWith(url)) errors.push('outside request: ' + q.url()); });
  await p.clock.install({ time: new Date(2026, 11, 23, 23, 50) });
  await p.goto(url);
  const tap = (name, scope = p) => scope.getByRole('button', { name, exact: true }).click();
  const box = () => p.locator('dialog').last();
  const closed = () => p.locator('dialog').waitFor({ state: 'detached' });
  const group = i => p.locator('.group .row').nth(i).innerText().then(t => t.replace(/\s+/g, ' '));
  const until = async (ok, what) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 30)); } assert.fail('never saw: ' + what); };
  const shows = (i, text) => until(async () => await group(i) === text, text);
  const shot = async n => shots && p.screenshot({ path: path.join(shots, n + '.png') });
  const page = n => tap(n, p.locator('nav'));

  // Numbers, as written on the cards
  const nums = await p.evaluate(() => ['1/3', '1 1/4', '½', '1½', '1 ½', '1.25', '1,5', '.5', '2', '', 'abc', '-1', '1/0', '1e9', '½½', '1.5½'].map(parse));
  assert.deepEqual(nums.map(n => Number.isNaN(n) ? 'bad' : Math.round(n * 1000) / 1000), [.333, 1.25, .5, 1.5, 1.5, 1.25, 1.5, .5, 2, 'bad', 'bad', 'bad', 'bad', 'bad', 'bad', 'bad']);
  assert.deepEqual(await p.evaluate(() => [0, 1, .5, 1.25, 1 / 3, 2 / 3, .999999, 2.87, .625].map(fmt)), ['0', '1', '½', '1¼', '⅓', '⅔', '1', '2.87', '⅝']);
  assert.equal(await p.evaluate(() => amountFor('½ cup (90 g)', .5)), '¼ cup (45 g)');

  // Import: made-up foods and recipes, damaged files refused, repeats skipped
  const pack = { app: 'meal-tracker', kind: 'import', version: 1, recipes: [], foods: [['Sample beans', '½ cup', [0, .5, .5, 0, 0], 2], ['Sample banana', '½ banana', [0, 0, 0, 1, 0], 3], ['Sample kiwi', '1 kiwi', [0, 0, 0, 1, 0], 3], ['Sample oil', '1 Tbsp', [1, 0, 0, 0, 0], 0]].map(([name, amount, counts, group]) => ({ name, amount, counts, group })) };
  const give = (q, label, data) => q.getByLabel(label).setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)) });
  await tap('Single food'); assert.match(await box().innerText(), /food list is empty/); await tap('Cancel', box()); await closed();
  await p.evaluate(() => change(s => { s.limits[0].v = [5, 3, 1.5, 1, 6]; }));
  await page('Backup');
  for (const bad of ['nope', '{}', { ...pack, foods: [{ name: 'x' }] }, { ...pack, recipes: [{ name: 'x', notes: '', counts: [0, 0, 0, 0, 0], groups: [], photo: 'https://x.test/a.png' }] }]) {
    await give(p, 'Import file', bad); await p.getByText('Nothing was added').waitFor(); await p.evaluate(() => document.querySelector('#toast').replaceChildren());
  }
  await give(p, 'Import file', pack); assert.match(await box().innerText(), /4 new foods/); await tap('Add', box()); await closed();
  await give(p, 'Import file', pack); await box().getByText('4 already there will be skipped').waitFor(); await tap('Add', box()); await box().getByText('nothing new to add').waitFor(); await tap('Cancel', box()); await closed();
  await page('Today');

  // Single food, two-group food, undo
  await shows(0, 'Fats 0 of 5 5 left');
  await shows(2, 'Starches 0 of 1½ 1½ left');
  await tap('Single food'); await box().getByRole('searchbox').fill('beans');
  await box().getByRole('button', { name: /Sample beans/ }).click(); await tap('Double', box()); await tap('Add', box()); await closed();
  await shows(1, 'Proteins 1 of 3 2 left'); await shows(2, 'Starches 1 of 1½ ½ left');
  await tap('Remove Sample beans'); await shows(1, 'Proteins 0 of 3 3 left');
  await tap('Undo'); await shows(1, 'Proteins 1 of 3 2 left');

  // Opening a list must not pop up the on-screen keyboard
  await tap('Single food'); assert.equal(await p.evaluate(() => document.activeElement.tagName), 'H2'); assert.match(await box().innerText(), /1 Tbsp = 1 fat\n/); await tap('Cancel', box()); await closed();

  // Thirds reach exactly Done
  for (let i = 0; i < 3; i++) { await tap('Single food'); await box().getByRole('button', { name: /^Sample banana/ }).click(); await tap('⅓', box()); await tap('Add', box()); await closed(); }
  await shows(3, 'Fruits 1 of 1 Done');

  // Quick add: empty refused, over the limit shown
  await tap('Quick add'); await tap('Add', box()); assert.match(await box().innerText(), /at least one box or enter calories/);
  await box().getByLabel('What was it?').fill('<b>Burger</b>');
  await box().getByRole('textbox', { name: 'Starches', exact: true }).fill('2'); await tap('More Fats', box());
  await shot('quick'); await tap('Add', box()); await closed();
  await shows(2, 'Starches 3 of 1½ 1½ over'); await shows(0, 'Fats ¼ of 5 4¾ left');
  assert.match(await p.locator('main').innerText(), /<b>Burger<\/b>/);

  // Recipe: bad number refused, camera, chosen picture
  await page('Recipes'); await tap('Add recipe'); await box().getByLabel('Name').fill('Turkey chili');
  const field = n => box().getByRole('textbox', { name: n, exact: true });
  await field('Fats').fill('lots'); await tap('Save', box()); assert.match(await box().innerText(), /Fats: please enter a number/);
  await field('Fats').fill('1/2'); await field('Proteins').fill('1 1/4'); await field('Starches').fill('¼'); await field('Veggies').fill('2');
  await box().getByLabel(/Notes/).fill('Brown the turkey.\nSimmer 40 minutes.');
  await tap('Take a photo', box()); await p.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
  await tap('Take photo', box()); await p.waitForFunction(() => document.querySelectorAll('dialog').length === 1);
  assert.equal(await box().locator('img').count(), 1);
  await box().locator('input[type=file]').setInputFiles({ name: 'x.txt', mimeType: 'image/png', buffer: Buffer.from('no') });
  await box().getByText('could not be opened').waitFor();
  await box().locator('input[type=file]').setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: PNG });
  await box().getByText('could not be opened').waitFor({ state: 'detached' }).catch(() => {});
  await shot('recipe'); await tap('Save', box()); await closed();

  // Prepped: eating takes away, removing gives back, never below 0
  await page('Prepped'); await tap('I made a batch'); await box().getByRole('button', { name: /Turkey chili/ }).click();
  await field('Portions made').fill('1.5'); await tap('Save', box()); await closed();
  const main = () => p.locator('main').innerText();
  await tap('Ate one'); await until(async () => /½ left/.test(await main()), String(/½ left/));
  await tap('Ate one'); await until(async () => /No prepped/.test(await main()), String(/No prepped/));
  await page('Today'); await p.getByRole('button', { name: 'Remove Turkey chili' }).last().click();
  await page('Prepped'); await until(async () => /½ left/.test(await main()), String(/½ left/));
  await page('Today'); await shows(1, 'Proteins 2¼ of 3 ¾ left'); await shot('today');

  // Editing and deleting a recipe leaves the day alone; undo brings back the photo
  await page('Recipes'); await p.getByRole('button', { name: /Turkey chili/ }).click(); await tap('Edit', box());
  await p.waitForFunction(() => document.querySelectorAll('dialog').length === 1);
  await field('Proteins').fill('3'); await tap('Save', box()); await closed();
  await p.getByRole('button', { name: /Turkey chili/ }).click(); await tap('Delete', box()); await closed();
  await until(async () => /No recipes yet/.test(await main()), String(/No recipes yet/)); await tap('Undo');
  await p.getByRole('button', { name: /Turkey chili/ }).click(); await box().getByAltText('Recipe card for Turkey chili').waitFor();
  await tap('Close', box()); await closed();
  await page('Today'); await shows(1, 'Proteins 2¼ of 3 ¾ left');

  // Two windows: both changes survive
  const p2 = await ctx.newPage(); await p2.clock.install({ time: new Date(2026, 11, 23, 23, 52) }); await p2.goto(url); await p2.locator('nav button').first().waitFor();
  const add = (q, name) => q.evaluate(name => eat(today(), { name, size: 1, label: '', counts: [0, 0, 0, 0, 1] }), name);
  await add(p, 'One'); await add(p2, 'Two'); await add(p, 'Three');
  assert.deepEqual(await p.evaluate(async () => (await load()).days[today()].slice(-3).map(e => e.name)), ['One', 'Two', 'Three']);
  await p2.close();

  // Midnight, then new limits: yesterday keeps its own
  await p.clock.runFor(15 * 60 * 1000);
  await p.getByText('Thursday, December 24').waitFor();
  await shows(1, 'Proteins 0 of 3 3 left');
  await page('Limits'); await p.getByRole('textbox', { name: 'Proteins', exact: true }).fill('5'); await shot('limits'); await tap('Save limits');
  await p.getByText('Limits saved').waitFor();
  await page('Today'); await shows(1, 'Proteins 0 of 5 5 left');
  await tap('‹ Day before'); await shows(1, 'Proteins 2¼ of 3 ¾ left'); await tap('Back to today');

  // Calories: hidden until used, scaled by serving, blanks reported, old data untouched
  assert.equal(await p.getByText('Calories', { exact: true }).count(), 0);
  await page('Recipes'); await p.getByRole('button', { name: /Turkey chili/ }).click(); await tap('Edit', box()); await p.waitForFunction(() => document.querySelectorAll('dialog').length === 1);
  await box().getByLabel(/Calories/).fill('lots'); await tap('Save', box()); assert.match(await box().innerText(), /Calories: please enter/);
  await box().getByLabel(/Calories/).fill('325'); await tap('Save', box()); await closed();
  await p.getByRole('button', { name: /Turkey chili.*325 calories/s }).click(); await tap('Half', box()); await tap('Add to today', box()); await closed();
  await page('Today'); await shows(5, 'Calories 163');
  await tap('Quick add'); await box().getByLabel(/Calories/).fill('900'); await tap('Add', box()); await closed(); await shows(5, 'Calories 1063');
  await tap('Single food'); await box().getByRole('button', { name: /^Sample kiwi/ }).click(); await tap('Add', box()); await closed();
  await p.getByText('Not counting 1 item with no calories entered.').waitFor();
  await page('Limits'); await p.getByLabel(/Calories a day/).fill('1000'); await tap('Save limits'); await p.getByText('Limits saved').waitFor();
  await page('Today'); await shows(5, 'Calories 1063 of 1000 63 over'); await shot('calories');
  await tap('‹ Day before'); assert.equal(await p.getByText('Calories', { exact: true }).count(), 0); await tap('Back to today');

  // Amounts typed by hand scale properly
  assert.deepEqual(await p.evaluate(() => [['1/2 cup', 2], ['1 1/2 cups', 2], ['1½ cups', .5], ['150 g', .5], ['2.25 oz', 2]].map(a => amountFor(...a))), ['1 cup', '3 cups', '¾ cups', '75 g', '4½ oz']);

  // Her own food: checked, kept on the list, calories follow the size
  await tap('Single food'); await tap('Add a new food', box()); await box().getByLabel('Name').fill('Protein bar'); await tap('Save', box());
  assert.match(await box().innerText(), /Enter the amount/);
  await box().getByLabel(/Full amount/).fill('1 bar'); await box().getByRole('textbox', { name: 'Proteins', exact: true }).fill('1'); await box().getByLabel(/Calories/).fill('200'); await tap('Save', box());
  await tap('Half', box()); assert.equal(await box().getByLabel(/Calories/).inputValue(), '100'); await tap('Add', box()); await closed(); await shows(1, 'Proteins 2 of 5 3 left');
  await tap('Single food'); await box().getByRole('button', { name: /Protein bar/ }).click(); await tap('Delete food', box()); await closed(); await tap('Undo');
  await until(async () => (await p.evaluate(() => S.foods.length)) === 5, 'food back');

  // Eat it again: one tap, same numbers, on the day being looked at
  await tap('Eat it again'); await shot('again'); await box().getByRole('button', { name: /Protein bar, Half/ }).click(); await closed(); await shows(1, 'Proteins 2½ of 5 2½ left');
  await tap('Undo'); await shows(1, 'Proteins 2 of 5 3 left');

  // Groups, and what fits: chili needs 3 proteins and 325 calories
  await p.evaluate(() => change(s => { s.recipes.push({ id: 'egg', name: 'Egg cups', counts: [0, 1, 0, 0, 0], cal: null, notes: '', photo: false, prepped: 0 }); }));
  await page('Recipes'); await p.getByRole('button', { name: /Turkey chili/ }).click(); await tap('Edit', box()); await p.waitForFunction(() => document.querySelectorAll('dialog').length === 1);
  await tap('Dinner', box()); await tap('Lunch', box()); await tap('Save', box()); await closed();
  const names = () => p.locator('main .pick').evaluateAll(b => b.map(x => x.firstChild.textContent));
  const lists = want => until(async () => JSON.stringify(await names()) === JSON.stringify(want), want.join());
  await lists(['Egg cups', 'Turkey chili']); await tap('Dinner'); await lists(['Turkey chili']); await shot('groups');
  await tap('Fits what’s left'); await lists(['Egg cups']); // already over on calories, and egg cups have none entered
  await p.evaluate(() => change(s => { s.limits.at(-1).cal = 5000; })); await lists(['Egg cups', 'Turkey chili']);
  await p.evaluate(() => change(s => { s.limits.at(-1).v[1] = 4; })); await lists(['Egg cups']);
  await p.evaluate(() => change(s => { s.limits.at(-1).cal = 1000; s.limits.at(-1).v[1] = 5; }));

  // Her own group: made while editing, matched whatever the capitals, offered on other recipes, gone once nothing uses it
  const editEgg = async () => { await tap('All'); await p.getByRole('button', { name: /^Egg cups/ }).click(); await tap('Edit', box()); await until(() => p.evaluate(() => document.querySelectorAll('dialog').length === 1 && !!document.querySelector('dialog textarea')), 'edit window'); };
  await editEgg(); await box().getByLabel(/new group/).fill('All'); await tap('Save', box()); assert.match(await box().innerText(), /already used by a button/);
  await box().getByLabel(/new group/).fill(' Best <3 '); await tap('Save', box()); await closed();
  await tap('Best <3'); await lists(['Egg cups']);
  await editEgg(); assert.equal(await box().getByRole('button', { name: 'Best <3' }).getAttribute('aria-pressed'), 'true');
  await box().getByLabel(/new group/).fill('best <3'); await tap('Save', box()); await closed();
  assert.deepEqual(await p.evaluate(() => S.recipes.find(r => r.id === 'egg').groups), ['Best <3']);
  await editEgg(); await tap('Best <3', box()); await tap('Save', box()); await closed();
  await until(async () => await p.getByRole('button', { name: 'Best <3' }).count() === 0, 'group gone');

  // Week view
  await page('Week'); await until(async () => /Within limits on 0 of 2 recorded days/.test(await main()), 'week total');
  assert.match(await main(), /Over on calories/); assert.match(await main(), /Over on starches/); await shot('week');
  await tap('Open Wednesday, December 23'); await shows(1, 'Proteins 2¼ of 3 ¾ left'); await page('Today');

  // Reminder after a week, cleared by a backup
  assert.equal(await p.getByText('over a week').count(), 0);
  await p.clock.setSystemTime(new Date(2027, 0, 2, 12)); await p.reload(); await p.getByText('over a week').waitFor();
  const [dl] = await Promise.all([p.waitForEvent('download'), tap('Save a backup')]);
  const file = path.join(tmp, 'backup.json'); await dl.saveAs(file);
  await p.getByText('over a week').waitFor({ state: 'detached' });

  // Restore on an empty "new tablet"; damaged files change nothing
  const ctx2 = await chromium.launchPersistentContext(path.join(tmp, 'b'), opts), n = await ctx2.newPage();
  n.on('pageerror', e => errors.push(e.message)); await n.goto(url); await n.locator('nav button').first().waitFor();
  await add(n, 'Keep me'); await tap('Backup', n.locator('nav'));
  assert.match(await n.getByLabel('Backup file').getAttribute('accept'), /application\/json/); // else Android offers camera and recorder
  const good = JSON.parse(fs.readFileSync(file)), cut = structuredClone(good); cut.state.recipes[0].counts = [1, 2];
  for (const bad of ['not json', '{}', 'null', JSON.stringify(cut)]) {
    await n.getByLabel('Backup file').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(bad) });
    await n.getByText('Nothing was changed').waitFor(); await n.evaluate(() => document.querySelector('#toast').replaceChildren());
    assert.equal(await n.evaluate(async () => (await load()).days[today()][0].name), 'Keep me');
  }
  // A backup made before calories existed still restores
  const older = structuredClone(good); [...older.state.limits, ...older.state.recipes, ...Object.values(older.state.days).flat()].forEach(x => { delete x.cal; delete x.groups; }); delete older.state.foods;
  await n.evaluate(b => { checkBackup(b); }, older);
  await n.getByLabel('Backup file').setInputFiles(file); await tap('Replace everything', n); await n.getByText('Backup restored').waitFor();
  const got = await n.evaluate(async () => { const s = await load(); return { s, photo: await getPhoto(s.recipes[0].id) }; });
  assert.deepEqual(got.s.days, good.state.days); assert.deepEqual(got.s.recipes, good.state.recipes); assert.deepEqual(got.s.foods, good.state.foods); assert.equal(got.photo, Object.values(good.photos)[0]);
  await n.reload(); await tap('Recipes', n.locator('nav')); await n.getByRole('button', { name: /Turkey chili/ }).waitFor();

  // Importing recipes adds the ticked ones with their cards and keeps what is there
  await n.evaluate(() => change(s => { s.recipes.find(r => r.name === 'Egg cups').prepped = 2; })); await tap('Backup', n.locator('nav'));
  // A backup from another device only adds: own recipes, history and limits stay
  const before = await n.evaluate(async () => { const s = await load(); s.recipes.splice(s.recipes.findIndex(r => r.name === 'Turkey chili'), 1); await change(x => { x.recipes = s.recipes; x.foods = s.foods.slice(1); x.limits.at(-1).v = [2, 2, 2, 2, 2]; }); return { days: S.days, limits: S.limits }; });
  await give(n, 'Import file', good); assert.equal(await n.getByLabel('Add Egg cups').isChecked(), false); await n.getByText('1 new food for').waitFor();
  await tap('Add', n.locator('dialog')); await n.getByText('Added 1 food and 1 recipe').waitFor();
  const merged = await n.evaluate(async () => { const s = await load(), r = s.recipes.find(r => r.name === 'Turkey chili'); return { days: s.days, limits: s.limits, names: s.recipes.map(r => r.name).sort(), groups: r.groups, photo: await getPhoto(r.id), foods: s.foods.length }; });
  assert.deepEqual(merged, { ...before, names: ['Egg cups', 'Turkey chili'], groups: ['Lunch', 'Dinner'], photo: Object.values(good.photos)[0], foods: 5 });
  const card = 'data:image/png;base64,' + PNG.toString('base64'), rec = (name, photo) => ({ name, notes: 'Stir.', counts: [0, 1, 0, 0, 2], cal: 210, groups: ['Lunch', 'Soups'], photo });
  await give(n, 'Import file', { ...pack, foods: [], recipes: [rec('Soup', card), rec('Stew', null), rec('turkey CHILI', null)] });
  assert.equal(await n.getByLabel('Add turkey CHILI').isChecked(), false); await n.getByLabel('Add Stew').uncheck();
  if (shots) await n.screenshot({ path: path.join(shots, 'import.png') });
  await tap('Add', n.locator('dialog')); await n.getByText('Added 0 foods and 1 recipe').waitFor();
  const after = await n.evaluate(async () => { const s = await load(), soup = s.recipes.find(r => r.name === 'Soup'); return { names: s.recipes.map(r => r.name).sort(), prepped: s.recipes.find(r => r.name === 'Egg cups').prepped, cal: soup.cal, groups: soup.groups, photo: await getPhoto(soup.id) }; });
  assert.deepEqual(after, { names: ['Egg cups', 'Soup', 'Turkey chili'], prepped: 2, cal: 210, groups: ['Lunch', 'Soups'], photo: card });

  // Card text to numbers: anything doubtful comes back as null, never as a guess
  const read = await p.evaluate(() => ['2/3 fat, 1/5 starch (because of honey)', '1 + 1/5 fat, 3/4 protein, 1/5 starch, % fruit', '1 protein, 1/2 fat, 1 veggie', '1½ proteins and 2 veggies', '1 protein, 1/2 fot, 1 veggie', '1 protein 1 fat', '12 fat', '', '1⅕ fat, 1⁄2 fruit'].map(t => readBoxes(t).map(n => n && Math.round(n * 100) / 100)));
  assert.deepEqual(read, [[.67, 0, .2, 0, 0], [1.2, .75, .2, null, 0], [.5, 1, 0, 0, 1], [0, 1.5, 0, 0, 2], [null, 1, null, null, 1], [null, null, 0, 0, 0], [null, 0, 0, 0, 0], [null, null, null, null, null], [1.2, 0, 0, .5, 0]]);

  // The name is never the letterhead, even when the logo is the largest text and is read in pieces
  const named = await p.evaluate(() => {
    const line = (text, y0, tall) => ({ text, words: text.split(' ').map(t => ({ text: t, confidence: 95 })), rowAttributes: { rowHeight: tall }, bbox: { x0: 0, x1: 500, y0, y1: y0 + tall } });
    const card = (logo, name) => ({ per: 'serving', ...readLines([...logo, line(name, 200, 40), line('Recipe created by: Someone', 260, 15), line('Ingredients', 300, 35), line('Calories 90', 1600, 15)]) });
    const known = [line('N utritio n', 20, 90), line('by Sample Inc.', 112, 20)], unknown = [line('Leafy Sample Kitchen', 20, 90)];
    const a = [card(known, 'Plum Tart')], b = ['Plum Tart', 'Leek Pie', 'Rice Cups'].map(n => card(unknown, n));
    nameCards(a); nameCards(b); return [...a, ...b].map(c => c.name);
  });
  assert.deepEqual(named, ['Plum Tart', 'Plum Tart', 'Leek Pie', 'Rice Cups']);

  // Import scans: a made-up card as JPG, and upside down inside a two-page PDF with a page that is no card
  const draw = await ctx.newPage(); await draw.setViewportSize({ width: 1275, height: 1650 });
  // PDFs as real files: a full-page scan, a page made of text plus separate pictures, a card over two pages, and a scanner's invisible guess that must not be believed
  const pdfOf = async html => { await draw.setContent(html); return draw.pdf({ format: 'Letter', printBackground: true, preferCSSPageSize: true }); };
  const cardJpg = async (title, boxes, turn) => { await draw.setContent(`<body style="margin:0;font:22px Arial;transform:rotate(${turn}deg);width:1275px;height:1650px;background:#fff"><div style="padding:90px"><h1 style="font:bold 52px Georgia">${title}</h1><h2>Ingredients</h2><p>2 cups of sample</p><p>1 cup of water</p><h2>Instructions</h2><p>Stir everything together and serve it cold.</p><p>${boxes}</p><p>Nutritional Facts per serving:</p><p>Calories 315<br>Fat 5 g<br>Protein 20 g</p></div></body>`); return draw.screenshot({ type: 'jpeg', quality: 90 }); };
  const one = await cardJpg('Sample Noodle Bowl', 'Check Boxes per serving: 1 + 1/2 protein, 3/4 starch, 2 veggie', 0), two = await cardJpg('Sample Fruit Cup', 'Check Boxes per serving: 1/3 fat, 1 fruit', 180), three = await cardJpg('Shopping notes', 'Nothing to see here', 0);
  const asPage = b => `<img src="data:image/jpeg;base64,${b.toString('base64')}" style="width:100vw;height:98vh;display:block;break-after:page">`;
  const scanned = await pdfOf(`<style>@page{margin:0}body{margin:0}</style>${asPage(two)}${asPage(three)}`);
  const pic = `<img src="data:image/jpeg;base64,${one.toString('base64')}" style="width:150px;height:90px;float:right">`;
  const mixed = await pdfOf(`${pic}${pic}<h1 style="font:bold 34px Georgia">Sample Oat Squares</h1><h2>Ingredients</h2><p>½ cup of sample oats</p><h2>Instructions</h2><p>Bake.</p><p>Check Boxes per serving: 1⅕ fat, ½ fruit, <b>3/4</b> starch</p><p>Calories 123</p>
    <h1 style="font:bold 34px Georgia;break-before:page">Sample Long Stew</h1><h2>Ingredients</h2><p>¼ cup of sample beans</p><div style="break-before:page"><p>Simmer all day.</p><p>Check Boxes per serving: 2 protein, 1 veggie</p><p>Calories 400</p></div>`);
  await draw.close();
  const guess = 'BT 3 Tr /F1 12 Tf 60 700 Td (Ingredients) Tj 0 -20 Td (Check Boxes per serving: 5 fat) Tj ET q 612 0 0 792 0 0 cm /I Do Q';
  const hidden = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>/XObject<</I 6 0 R>>>>>>\nendobj\n4 0 obj\n<</Length ${guess.length}>>\nstream\n${guess}\nendstream\nendobj\n5 0 obj\n<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>\nendobj\n6 0 obj\n<</Type/XObject/Subtype/Image/Width 1275/Height 1650/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${one.length}>>\nstream\n`), one, Buffer.from('\nendstream\nendobj\ntrailer\n<</Root 1 0 R>>\n')]);
  await page('Recipes');
  await p.getByLabel('Scanned cards').setInputFiles([{ name: 'one.jpg', mimeType: 'image/jpeg', buffer: one }, { name: 'two.pdf', mimeType: 'application/pdf', buffer: scanned }, { name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 nothing') }]);
  await p.getByText('bad.pdf. If a file').waitFor({ timeout: 60000 }); await tap('Check the others', box());
  const seen = async () => { await until(async () => await p.locator('dialog').count() === 1, 'one window'); return [await box().getByLabel('Name').inputValue(), ...await box().locator('.step input').evaluateAll(l => l.map(x => x.value)), await box().getByLabel(/Calories/).inputValue()]; };
  assert.deepEqual(await seen(), ['Sample Noodle Bowl', '0', '1½', '¾', '0', '2', '315']); await shot('scan');
  await tap('Dinner', box()); await tap('Save and next', box()); await box().getByText('2 to go').waitFor();
  assert.deepEqual(await seen(), ['Sample Fruit Cup', '⅓', '0', '0', '1', '0', '315']); await tap('Stop for now', box()); await closed();
  await tap('Check 2 scans'); await tap('Save and next', box()); await box().getByText('1 to go').waitFor();
  assert.deepEqual((await seen()).slice(1, 6), ['', '', '', '', '']); await tap('Save and next', box()); assert.match(await box().innerText(), /please enter a number/);
  await tap('Skip this card', box()); await closed(); await p.getByText('All scans checked').waitFor();
  assert.deepEqual(await p.evaluate(async () => { const s = await load(), r = s.recipes.find(r => r.name === 'Sample Noodle Bowl'); return [r.counts, r.cal, r.groups, (await getPhoto(r.id)).slice(0, 15), s.recipes.filter(r => /Sample/.test(r.name)).length]; }), [[0, 1.5, .75, 0, 2], 315, ['Dinner'], 'data:image/jpeg', 2]);

  await p.getByLabel('Scanned cards').setInputFiles([{ name: 'mixed.pdf', mimeType: 'application/pdf', buffer: mixed }, { name: 'hidden.pdf', mimeType: 'application/pdf', buffer: hidden }]);
  await box().getByText('3 to go').waitFor({ timeout: 60000 }); // pictures are not cards, and the two-page card is one
  assert.deepEqual(await p.evaluate(() => queue.map(q => [q.name, q.counts, q.cal, q.notes, !!q.crop])), [
    ['Sample Oat Squares', [1.2, 0, .75, .5, 0], 123, 'Ingredients\n½ cup of sample oats\nInstructions\nBake.', true],
    ['Sample Long Stew', [0, 2, 0, 0, 1], 400, 'Ingredients\n¼ cup of sample beans\nSimmer all day.', true],
    ['Sample Noodle Bowl', [0, 1.5, .75, 0, 2], 315, '', true]]);
  await tap('Skip this card', box()); await box().getByText('2 to go').waitFor(); await shot('two'); await tap('Skip this card', box()); await box().getByText('1 to go').waitFor(); await tap('Skip this card', box()); await closed();

  // Weekly guide: a two-page PDF plus a picture, turn and remove pages, newest first, older weeks kept, undo, and it travels in backups
  await page('Guide'); await tap('Add weekly guide'); await tap('Save', box()); assert.match(await box().innerText(), /at least one page/);
  const pagesIn = p.getByLabel('Guide pages'), jpg = { name: 'one.jpg', mimeType: 'image/jpeg', buffer: one }, pics = n => until(async () => await p.locator('dialog img').count() === n, n + ' pages');
  await pagesIn.setInputFiles({ name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 nothing') }); await box().getByText('x.pdf could not be opened').waitFor();
  await pagesIn.setInputFiles([{ name: 'g.pdf', mimeType: 'application/pdf', buffer: scanned }, jpg]); await pics(3);
  await box().getByRole('button', { name: 'Remove page' }).first().click(); await pics(2);
  await box().getByRole('button', { name: 'Turn' }).first().click(); await until(() => p.evaluate(() => { const i = document.querySelector('dialog img'); return i.naturalWidth > i.naturalHeight; }), 'turned');
  await box().getByLabel('Name').fill('Week 1'); await tap('Save', box()); await closed();
  await tap('Add weekly guide'); await pagesIn.setInputFiles(jpg); await pics(1); await box().getByLabel('Name').fill('Week 2'); await tap('Save', box()); await closed();
  const showing = (title, n) => until(async () => await p.locator('main h2').first().innerText() === title && await p.locator('main img').count() === n, `${title} with ${n}`);
  await showing('Week 2', 1); await tap('Week 1'); await showing('Week 1', 2); await tap('Delete'); await showing('Week 2', 1); await tap('Undo');
  await page('Today'); await page('Guide'); await showing('Week 2', 1); await tap('Week 1'); await showing('Week 1', 2); await shot('guide');
  await tap('Edit'); await pics(2); await box().getByRole('button', { name: 'Remove page' }).first().click(); await pics(1); await tap('Save', box()); await closed(); await showing('Week 1', 1);
  assert.equal(await p.evaluate(async () => (await ask(db.transaction('kv').objectStore('kv').getAllKeys())).filter(k => /^photo:.*:\d+$/.test(k)).length), 2); // no leftover pages
  await page('Backup'); const [gdl] = await Promise.all([p.waitForEvent('download'), tap('Save a backup')]), gfile = path.join(tmp, 'guides.json'); await gdl.saveAs(gfile);
  await tap('Backup', n.locator('nav')); await n.getByLabel('Import file').setInputFiles(gfile); await n.getByText('2 weekly guides: Week 1, Week 2').waitFor(); await tap('Add', n.locator('dialog'));
  await tap('Guide', n.locator('nav')); await until(async () => await n.locator('main h2').first().innerText() === 'Week 2' && await n.locator('main img').count() === 1, 'guide on the other device');

  // With a window open, scrolling never moves the page behind it, and the buttons stay in reach with little height, as with a keyboard open
  await page('Week'); await p.setViewportSize({ width: 1280, height: 330 }); await p.evaluate(() => { scrollTo(0, 40); editRecipe(); });
  await box().getByLabel('Name').fill('Fixed name');
  for (const x of [40, 640]) { await p.mouse.move(x, 150); await p.mouse.wheel(0, 9000); await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); }
  await until(() => p.evaluate(() => document.querySelector('dialog').scrollTop > 100), 'card scrolls');
  assert.equal(await p.evaluate(() => scrollY), 40); assert.equal(await box().getByLabel('Name').inputValue(), 'Fixed name');
  assert(await box().getByRole('button', { name: 'Save', exact: true }).evaluate(b => b.getBoundingClientRect().bottom <= innerHeight)); await tap('Cancel', box()); await closed();

  // Fits a portrait tablet without sideways scrolling
  await p.setViewportSize({ width: 800, height: 1280 });
  for (const t of ['Today', 'Recipes', 'Guide', 'Week', 'Prepped', 'Limits', 'Backup']) { await page(t); assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), t); }
  await p.setViewportSize({ width: 600, height: 960 }); assert(await p.evaluate(() => [...document.querySelectorAll('nav button')].every(b => b.scrollWidth <= b.clientWidth)), 'tab names fit a small tablet');
  await page('Today'); await shot('portrait');

  assert.deepEqual(errors, []);

  // The page may not talk to other sites, or run a script that was slipped in
  const blocked = await p.evaluate(async other => {
    const tries = { fetch: await fetch(other).then(() => 'sent', () => 'blocked') };
    tries.image = await new Promise(ok => { const i = new Image(); i.onload = () => ok('sent'); i.onerror = () => ok('blocked'); document.addEventListener('securitypolicyviolation', () => ok('blocked'), { once: true }); i.src = other + 'icon-192.png'; });
    const s = document.createElement('script'); s.textContent = 'window.slipped = true'; document.body.append(s);
    return { ...tries, script: window.slipped ? 'ran' : 'blocked' };
  }, url.replace('127.0.0.1', 'localhost'));
  assert.deepEqual(blocked, { fetch: 'blocked', image: 'blocked', script: 'blocked' });

  // A new version announces itself when she comes back to the app, and switching keeps the data
  await p.evaluate(() => navigator.serviceWorker.ready.then(() => 0)); await p.reload(); await p.locator('nav button').first().waitFor();
  assert.equal(await p.getByText('A new version is ready').count(), 0);
  newer = true; await p.evaluate(() => { dispatchEvent(new Event('focus')); });
  await p.getByText('A new version is ready').waitFor(); await shot('update'); await tap('Update now'); await p.getByText('A new version is ready').waitFor({ state: 'detached' });
  await until(() => p.evaluate(async () => (await caches.keys()).sort().join() === 'meal-tracker-999,meal-tracker-reader-1'), 'only the new copy kept');

  // Opens with the website gone, data still there
  await p.evaluate(() => navigator.serviceWorker.ready.then(() => 0));
  server.closeAllConnections(); await new Promise(ok => server.close(ok));
  await p.goto(url); await page('Recipes'); await p.getByRole('button', { name: /Turkey chili/ }).waitFor();
  await p.getByLabel('Scanned cards').setInputFiles({ name: 'one.jpg', mimeType: 'image/jpeg', buffer: one }); // the reader works offline too
  await box().getByText('already have a recipe').waitFor({ timeout: 60000 }); await tap('Skip this card', box()); await closed();
  await ctx.close(); await ctx2.close(); fs.rmSync(tmp, { recursive: true });
  console.log('all checks passed');
})().catch(e => { console.error(e); process.exit(1); });
