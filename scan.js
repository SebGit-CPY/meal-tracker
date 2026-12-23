// Reads scanned recipe cards on this device. Nothing is sent anywhere. Uses the helpers in app.js.
const SCAN_GROUPS = [/\bfats?\b/i, /\bproteins?\b/i, /\bstarch(es)?\b/i, /\bfruits?\b/i, /\bveg(gies?|gys?|etables?)?\b/i];
let queue = []; // cards read but not checked yet

// "1 + 1/5 fat, 3/4 protein" to five numbers. null means it was not read for sure and must be filled in.
function readBoxes(text) {
  const counts = [0, 0, 0, 0, 0], seen = new Set();
  let stray = false;
  for (const part of text.replace(/\([^)]*\)?/g, ' ').split(/[,;&]|\.(?=\s|$)|\band\b/i)) {
    const found = SCAN_GROUPS.flatMap((g, i) => g.test(part) ? [i] : []);
    if (!found.length) { if (part.trim()) stray = true; continue; }
    const n = parse(part.slice(0, part.search(SCAN_GROUPS[found[0]])).replace(/(\d)\s*\+\s*/, '$1 '));
    for (const i of found) { counts[i] = found.length > 1 || seen.has(i) || !(n <= 6) ? null : clean(n); seen.add(i); }
  }
  return counts.map((c, i) => !seen.size || (stray && !seen.has(i)) ? null : c);
}
function readLines(lines) {
  const at = lines.findIndex(l => /check\s*box/i.test(l.text)), boxLine = lines[at], next = lines[at + 1];
  const m = boxLine?.text.match(/check\s*box(?:es)?\s*(?:per\s+([^:;.\d]+))?[:;.]?\s*(.*)/i);
  const wraps = boxLine && next && !/nutri|calor|\d\s*m?g\b/i.test(next.text) && SCAN_GROUPS.some(g => g.test(next.text));
  const calLine = lines.find(l => /calories\s+\d{1,4}\b/i.test(l.text) && !/worth/i.test(l.text));
  // The name is the largest text above the ingredients.
  const words = l => l.words.filter(w => w.confidence >= 70 && /[a-z0-9&]/i.test(w.text)).map(w => w.text).join(' ');
  const end = lines.find(l => /^\W*ingredients/i.test(l.text))?.bbox.y0 ?? Infinity;
  const title = lines.filter(l => l.bbox.y0 < end - 10 && !/nutrition|@/i.test(l.text) && words(l).replace(/[^a-z]/gi, '').length > 3)
    .sort((a, b) => b.rowAttributes.rowHeight - a.rowAttributes.rowHeight)[0];
  const per = m?.[1]?.trim();
  return { name: (title ? words(title) : '') + (title && per && !/^serving/i.test(per) ? ` (per ${per})` : ''), counts: readBoxes(m ? m[2] + (wraps ? ' ' + next.text : '') : ''),
    cal: calLine ? Number(calLine.text.match(/calories\s+(\d+)/i)[1]) : null, found: !!boxLine, boxLine: boxLine?.bbox, calLine: calLine?.bbox };
}

// shortcut: takes the photos out of a scanner's PDF, use pdf.js if someone needs PDFs that are not plain color or gray scans
async function pagesOf(file) {
  const bytes = await file.arrayBuffer(), text = new TextDecoder('latin1').decode(bytes);
  if (!text.startsWith('%PDF')) return [file];
  const out = [], start = /\/DCTDecode[^]*?stream\r?\n/g;
  while (start.exec(text)) {
    const end = text.indexOf('endstream', start.lastIndex);
    if (end < 0) break;
    out.push(new Blob([bytes.slice(start.lastIndex, end)], { type: 'image/jpeg' }));
    start.lastIndex = end;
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
  } catch { throw new Error('The card reader could not be loaded. Connect to the internet and try again.'); }
}
async function readCard(reader, image) {
  let best;
  for (const turn of [0, 180, 90, 270]) {
    const canvas = turned(image, turn), { data } = await reader.recognize(canvas, {}, { blocks: true, text: true });
    const card = readLines((data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines))), score = data.confidence + (card.found ? 200 : 0);
    if (!best || score > best.score) best = { ...card, canvas, score };
    if (score > 70) break; // readable, so it is the right way up
  }
  const { name, counts, cal, canvas, boxLine: b, calLine: c } = best;
  let crop = null;
  if (b) {
    const top = Math.max(0, b.y0 - 15), bottom = Math.min(canvas.height, (c && c.y1 > b.y0 && c.y1 - b.y0 < canvas.height / 4 ? c : b).y1 + 15);
    const left = Math.max(0, b.x0 - 15), right = Math.min(canvas.width, b.x1 + 25);
    const cut = h('canvas', { width: right - left, height: bottom - top });
    cut.getContext('2d').drawImage(canvas, -left, -top);
    crop = cut.toDataURL('image/jpeg', 0.9);
  }
  return { name, counts, cal, crop, groups: [], notes: '', photo: shrink(canvas) };
}
async function readScans(files) {
  const status = h('p', { role: 'status' }, 'Getting ready. The first time takes a little longer.'), trouble = [];
  const d = popup('Reading the scans', h('div', {}, status, none('The scans stay on this device.')), [], 'Stop');
  let reader, count = 0;
  try {
    reader = await startReader();
    for (const [i, file] of files.entries()) {
      try {
        const pages = await pagesOf(file);
        if (!pages.length) throw 0;
        for (const page of pages) {
          if (!d.open) break;
          status.textContent = `Reading card ${count + 1}${files.length > 1 ? ` (file ${i + 1} of ${files.length})` : ` of ${pages.length}`}`;
          const image = await createImageBitmap(page);
          if (image.width >= 400) { queue.push(await readCard(reader, image)); count++; }
          image.close();
        }
      } catch { trouble.push(file.name); }
    }
  } finally { await reader?.terminate(); d.close(); render(); }
  const go = () => { if (queue.length) reviewNext(); };
  if (trouble.length) popup('Some files could not be read', h('p', {}, `${trouble.join(', ')}. Try scanning in color, or save as JPG.`), queue.length ? [['Check the others', go, 'go']] : [], 'Close');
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
