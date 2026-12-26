// Reads scanned recipe cards on this device. Nothing is sent anywhere. Uses the helpers in app.js.
const SCAN_GROUPS = [/\bfats?\b/i, /\bproteins?\b/i, /\bstarch(es)?\b/i, /\bfruits?\b/i, /\bveg(gies?|gys?|etables?)?\b/i];
const NOT_LOADED = 'The card reader could not be loaded. Connect to the internet and try again.';
let queue = []; // cards read but not checked yet

// "1 + 1/5 fat, 3/4 protein" to five numbers. null means it was not read for sure and must be filled in.
function readBoxes(text) {
  const counts = [0, 0, 0, 0, 0], seen = new Set();
  let stray = false;
  for (const part of text.replace(/\([^)]*\)?/g, ' ').split(/[,;&]|\.(?=\s|$)|\band\b/i)) {
    const found = SCAN_GROUPS.flatMap((g, i) => g.test(part) ? [i] : []);
    if (!found.length) { if (part.trim()) stray = true; continue; }
    const n = parse(part.slice(0, part.search(SCAN_GROUPS[found[0]])).replace('⁄', '/').replace(/(\d)\s*\+\s*/, '$1 '));
    for (const i of found) { counts[i] = found.length > 1 || seen.has(i) || !(n <= 6) ? null : clean(n); seen.add(i); }
  }
  return counts.map((c, i) => !seen.size || (stray && !seen.has(i)) ? null : c);
}
function readLines(lines) {
  const at = lines.findIndex(l => /check\s*box/i.test(l.text)), boxLine = lines[at], next = lines[at + 1];
  const m = boxLine?.text.match(/check\s*box(?:es)?\s*(?:per\s+([^:;.\d]+))?[:;.]?\s*(.*)/i);
  const wraps = boxLine && next && !/nutri|calor|\d\s*m?g\b/i.test(next.text) && SCAN_GROUPS.some(g => g.test(next.text));
  const calLine = lines.find(l => /calories\s+\d{1,4}\b/i.test(l.text) && !/worth/i.test(l.text));
  // The name is the largest text above the ingredients and below the letterhead, whose logo is often read in pieces.
  const words = l => l.words.filter(w => w.confidence >= 70 && /[a-z0-9&]/i.test(w.text)).map(w => w.text).join(' ');
  const end = lines.find(l => /^\W*ingredients/i.test(l.text))?.bbox.y0 ?? Infinity;
  const top = Math.max(0, ...lines.map(l => l.bbox.y1)) * 0.15, letterhead = l => /nutrit|utriti|consultant|@|\.com/i.test(l.text.replace(/\s/g, ''));
  const below = Math.max(0, ...lines.filter(l => l.bbox.y0 < Math.min(top, end) && letterhead(l)).map(l => l.bbox.y1));
  const titles = lines.filter(l => l.bbox.y0 < end - 10 && (l.bbox.y0 + l.bbox.y1) / 2 > below && !letterhead(l) && !/^\W*(by\b|by[A-Z]|recipe created|bonus recipe|makes\b)|\binc\b/i.test(l.text) && words(l).replace(/[^a-z]/gi, '').length > 3)
    .sort((a, b) => b.rowAttributes.rowHeight - a.rowAttributes.rowHeight).map(words);
  const from = lines.findIndex(l => /^\W*ingredients/i.test(l.text));
  return { titles, per: m?.[1]?.trim(), counts: readBoxes(m ? m[2] + (wraps ? ' ' + next.text : '') : ''), cal: calLine ? Number(calLine.text.match(/calories\s+(\d+)/i)[1]) : null,
    found: !!boxLine, ingredients: from >= 0, text: lines.slice(Math.max(0, from), at < 0 ? undefined : at).map(l => l.text.trim()).join('\n'), boxLine: boxLine?.bbox, calLine: calLine?.bbox };
}

// ---------- PDFs ----------
async function openPdf(bytes) {
  const at = new URL('ocr/', location.href).href;
  let pdfjs;
  try { pdfjs = await import(at + 'pdf.min.mjs'); } catch { throw new Error(NOT_LOADED); }
  pdfjs.GlobalWorkerOptions.workerSrc = at + 'pdf.worker.min.mjs';
  return { pdfjs, pdf: await pdfjs.getDocument({ data: bytes, wasmUrl: at, useWorkerFetch: true, isEvalSupported: false }).promise };
}
// Draws the whole page, and returns its real text if it has any. Invisible text is a scanner's own guess, so it is ignored.
async function drawPage(pdfjs, page) {
  const size = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: 2000 / Math.max(size.width, size.height) });
  const canvas = h('canvas', { width: Math.round(viewport.width), height: Math.round(viewport.height) });
  await page.render({ canvas, viewport }).promise;
  const ops = await page.getOperatorList(), hidden = ops.fnArray.some((f, i) => f === pdfjs.OPS.setTextRenderingMode && ops.argsArray[i][0] === 3);
  if (hidden) return { canvas, lines: [] };
  const rows = [];
  for (const item of (await page.getTextContent()).items) {
    if (!item.str?.trim()) continue;
    const [a, b, c, d, x, y] = pdfjs.Util.transform(viewport.transform, item.transform), tall = Math.hypot(c, d);
    if (Math.abs(b) > Math.abs(a) || a < 0) return { canvas, lines: [] }; // sideways or upside down
    let row = rows.find(r => Math.abs(r.y - y) < Math.min(r.tall, tall) * 0.4);
    if (!row) rows.push(row = { y, tall, parts: [] });
    row.tall = Math.max(row.tall, tall);
    row.parts.push({ x, end: x + item.width * viewport.scale, text: item.str });
  }
  return { canvas, lines: rows.sort((a, b) => a.y - b.y).map(({ y, tall, parts }) => {
    parts.sort((a, b) => a.x - b.x);
    const text = parts.reduce((t, p, i) => t + (i && p.x - parts[i - 1].end > tall * 0.12 ? ' ' : '') + p.text, '').replace(/\s+/g, ' ');
    return { text, words: text.split(' ').map(w => ({ text: w, confidence: 100 })), rowAttributes: { rowHeight: tall }, bbox: { x0: parts[0].x, x1: Math.max(...parts.map(p => p.end)), y0: y - tall, y1: y + tall * 0.3 } };
  }) };
}
// Every page of the chosen files as a picture, without reading any text.
async function pictures(files) {
  const out = [];
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (String.fromCharCode(...bytes.slice(0, 1024)).includes('%PDF')) {
        const { pdfjs, pdf } = await openPdf(bytes);
        for (let n = 1; n <= pdf.numPages; n++) out.push(shrink((await drawPage(pdfjs, await pdf.getPage(n))).canvas, 2200));
        await pdf.loadingTask.destroy();
      } else out.push(shrink(await createImageBitmap(file), 2200));
    } catch (e) { throw new Error(e.message === NOT_LOADED ? NOT_LOADED : `${file.name} could not be opened. Try a JPG or an unlocked PDF.`); }
  }
  return out;
}
function turned(image, turn) {
  const k = Math.min(1, 2600 / Math.max(image.width, image.height)), w = Math.round(image.width * k), ht = Math.round(image.height * k), side = turn % 180;
  const c = h('canvas', { width: side ? ht : w, height: side ? w : ht }), g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2); g.rotate(turn * Math.PI / 180); g.drawImage(image, -w / 2, -ht / 2, w, ht);
  return c;
}
async function startReader() {
  const at = f => new URL('ocr/' + f, location.href).href;
  try {
    if (!window.Tesseract) await new Promise((ok, no) => document.head.append(h('script', { src: 'ocr/tesseract.min.js', onload: ok, onerror: no })));
    return await Tesseract.createWorker('eng', 1, { workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.wasm.js'), langPath: at('').slice(0, -1), workerBlobURL: false, cacheMethod: 'none', errorHandler: () => {} });
  } catch { throw new Error(NOT_LOADED); }
}
async function readCard(reader, image) {
  let best;
  for (const turn of [0, 180, 90, 270]) {
    const canvas = turned(image, turn), { data } = await reader.recognize(canvas, {}, { blocks: true, text: true });
    const card = readLines((data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines))), score = data.confidence + (card.found ? 200 : 0);
    if (!best || score > best.score) best = { ...card, canvas, score };
    if (score > 70) break; // readable, so it is the right way up
  }
  return { ...best, text: '' }; // small fractions in the ingredients are misread too often to keep
}
// Text on three or more cards is letterhead, not a recipe name.
function nameCards(cards) {
  const plain = t => t.toLowerCase().replace(/[^a-z]/g, ''), often = t => cards.filter(c => c.titles.some(x => plain(x) === plain(t))).length > 2;
  for (const c of cards) {
    const title = c.titles.find(t => !often(t)) || '';
    c.name = title + (title && c.per && !/^serving/i.test(c.per) ? ` (per ${c.per})` : '');
  }
}
function toReview(card) {
  const { canvas, boxLine: b, calLine: c, counts, cal, text, titles, per } = card;
  let crop = null;
  if (b) {
    const top = Math.max(0, b.y0 - 15), bottom = Math.min(canvas.height, (c && c.y1 > b.y0 && c.y1 - b.y0 < canvas.height / 4 ? c : b).y1 + 15);
    const left = Math.max(0, b.x0 - 15), right = Math.min(canvas.width, b.x1 + 25);
    const cut = h('canvas', { width: right - left, height: bottom - top });
    cut.getContext('2d').drawImage(canvas, -left, -top);
    crop = cut.toDataURL('image/jpeg', 0.9);
  }
  return { name: '', titles, per, counts, cal, crop, groups: [], notes: text, photo: shrink(canvas, card.pages ? 3600 : 1800) };
}
// A page with the numbers but no ingredients, after one with ingredients but no numbers, is the second half of that card.
function joined(a, b) {
  if (!a || a.found || !a.ingredients || !b.found || b.ingredients) return null;
  const canvas = h('canvas', { width: Math.max(a.canvas.width, b.canvas.width), height: a.canvas.height + b.canvas.height }), g = canvas.getContext('2d'), down = a.canvas.height;
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height); g.drawImage(a.canvas, 0, 0); g.drawImage(b.canvas, 0, down);
  const lower = box => box && { ...box, y0: box.y0 + down, y1: box.y1 + down };
  return { ...b, titles: a.titles, ingredients: true, text: [a.text, b.text].filter(Boolean).join('\n'), canvas, pages: 2, boxLine: lower(b.boxLine), calLine: lower(b.calLine) };
}
async function readScans(files) {
  const status = h('p', { role: 'status' }, 'Getting ready. The first time takes a little longer.'), trouble = [];
  const d = popup('Reading the scans', h('div', {}, status, none('The scans stay on this device.')), [], 'Stop');
  let reader, last = null, done = 0;
  const keep = () => { if (last) queue.push(toReview(last)); last = null; };
  try {
    for (const [i, file] of files.entries()) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer()), doc = String.fromCharCode(...bytes.slice(0, 1024)).includes('%PDF') && await openPdf(bytes);
        for (let n = 1; n <= (doc ? doc.pdf.numPages : 1) && d.open; n++) {
          status.textContent = `Reading page ${++done}${files.length > 1 ? ` (file ${i + 1} of ${files.length})` : doc ? ` of ${doc.pdf.numPages}` : ''}`;
          const { canvas, lines } = doc ? await drawPage(doc.pdfjs, await doc.pdf.getPage(n)) : { canvas: turned(await createImageBitmap(file), 0), lines: [] };
          let card = { ...readLines(lines), canvas };
          if (!card.found && !card.ingredients) card = await readCard(reader ||= await startReader(), canvas);
          const whole = joined(last, card);
          if (whole) last = whole; else { keep(); last = card; }
        }
        keep();
        await doc?.pdf?.loadingTask.destroy();
      } catch (e) { keep(); if (e.message === NOT_LOADED) throw e; trouble.push(file.name); }
    }
  } finally { await reader?.terminate(); nameCards(queue); d.close(); render(); }
  const go = () => { if (queue.length) reviewNext(); };
  if (trouble.length) popup('Some files could not be read', h('p', {}, `${trouble.join(', ')}. If a file is locked with a password, save a copy without it, or save as JPG.`), queue.length ? [['Check the others', go, 'go']] : [], 'Close');
  else go();
}
function reviewNext() {
  const card = queue[0];
  if (!card) { render(); return toast('All scans checked'); }
  editRecipe(card, card.photo, { crop: card.crop, left: queue.length, next() { queue.shift(); reviewNext(); } });
}
function scanButtons() {
  const file = h('input', { type: 'file', multiple: true, accept: 'image/*,application/pdf,.pdf', hidden: true, 'aria-label': 'Scanned cards',
    onchange: async () => { const files = [...file.files]; file.value = ''; if (files.length) try { await readScans(files); } catch (e) { toast(problem(e)); } } });
  return [queue.length > 0 && btn(`Check ${count(queue.length, 'scan')}`, reviewNext, 'go'), btn('Import scans', () => file.click()), file];
}
addEventListener('beforeunload', e => { if (queue.length) e.preventDefault(); });
