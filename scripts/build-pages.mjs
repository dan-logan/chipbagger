// Builds the static, crawlable copy of the collection from Firestore, so search engines that don't run
// JavaScript see every bag. Run from the repo root or scripts/ (Node 20+, no npm install needed):
//   node scripts/build-pages.mjs
// It reads only what the public site can read (active bags, places) through Firestore's REST API with the
// public web config in js/firebase-config.js, and writes:
//   bags/<slug>/index.html   one page per active bag
//   bags/index.html          every bag, grouped by brand
//   leaderboard/index.html   the rankings
//   map/index.html           the places, with their bags
//   index.html               the build:* regions (stats, grid, leaderboards, places) are filled in
//   data/bag-pages.json      bag id → slug; js/app.js links each bag to its page with it
//   sitemap.xml
// Slugs never change once given, so links keep working after a bag is renamed. Pages of bags that are no
// longer active are removed. Files are only rewritten when their content changes.
// .github/workflows/build-pages.yml runs this daily and commits the result.
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SITE = 'https://chipbagger.fun';
const at = (...p) => path.join(ROOT, ...p);

await import(new URL('../js/core.js', import.meta.url));
const C = globalThis.ChipCore;

// ---------- data ----------

async function firebaseConfig() {
  const src = await readFile(at('js/firebase-config.js'), 'utf8');
  const get = key => (new RegExp(`${key}:\\s*'([^']*)'`).exec(src) || [])[1] || '';
  return { apiKey: get('apiKey'), projectId: get('projectId') };
}

// Firestore REST values → plain JS values.
function plain(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return fields(v.mapValue.fields || {});
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(plain);
  return null;
}
const fields = f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, plain(v)]));
const docId = name => name.split('/').pop();

async function firestore(cfg, suffix, body) {
  const url = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents${suffix}`
    + `${suffix.includes('?') ? '&' : '?'}key=${encodeURIComponent(cfg.apiKey)}`;
  const res = await fetch(url, body
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : {});
  if (!res.ok) throw new Error(`Firestore ${suffix}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

async function fetchBags(cfg) {
  const rows = await firestore(cfg, ':runQuery', {
    structuredQuery: {
      from: [{ collectionId: 'bags' }],
      where: { fieldFilter: { field: { fieldPath: 'active' }, op: 'EQUAL', value: { booleanValue: true } } },
    },
  });
  return rows.filter(r => r.document).map(r => ({ id: docId(r.document.name), ...fields(r.document.fields || {}) }));
}

async function fetchPlaces(cfg) {
  const out = {};
  let token = '';
  do {
    const page = await firestore(cfg, `/places?pageSize=300${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    (page.documents || []).forEach(d => { out[docId(d.name)] = fields(d.fields || {}); });
    token = page.nextPageToken;
  } while (token);
  return out;
}

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(at(file), 'utf8')); } catch { return fallback; }
}

// Stable slugs: keep every slug already given (even for bags since removed, so it is never reused for
// another bag); new bags get brand-flavor, with -2, -3… on a clash.
function assignSlugs(bags, known) {
  const map = { ...known };
  const taken = new Set(Object.values(map));
  [...bags].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).forEach(bag => {
    if (map[bag.id]) return;
    const base = C.slugify(`${bag.brand} ${bag.flavor}`) || 'bag';
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    map[bag.id] = slug;
    taken.add(slug);
  });
  return map;
}

// ---------- HTML ----------

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, word, words = `${word}s`) => `${n} ${n === 1 ? word : words}`;
const name = bag => `${bag.brand} ${bag.flavor}`.trim();
const clip = (s, max = 158) => s.length <= max ? s : s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';

// Firebase Storage URL first, so crawlers and link previews always get a working image; if an ad blocker
// refuses it, the inline handler retries through the photo relay (img.chipbagger.fun), as the live site does.
function img(url, alt, cls = '', loading = 'lazy') {
  const sources = C.imageSources(url);
  if (!sources.length) return `<div class="img-missing ${cls}">🥔</div>`;
  const [first, fallback] = sources.length > 1 ? [sources[1], sources[0]] : sources;
  return `<img src="${esc(first)}" alt="${esc(alt)}" loading="${loading}"${cls ? ` class="${cls}"` : ''}`
    + (fallback ? ` data-fallback="${esc(fallback)}" onerror="this.onerror=null;this.src=this.dataset.fallback"` : '') + '>';
}
const thumb = (bag, cls = '') => img(bag.thumbUrl || bag.photoUrl, `${name(bag)} bag`, cls);

const pill = (label, value, cls) =>
  `<span class="pill ${cls}${value == null ? ' pill-empty' : ''}" title="${label}"><span class="pill-label">${label}</span> ${C.fmt(value)}</span>`;

function card(bag, href) {
  return `<a class="card" href="${esc(href)}"><div class="card-img">${thumb(bag)}</div><div class="card-body">`
    + `<div class="card-brand">${esc(bag.brand)}</div><div class="card-flavor">${esc(bag.flavor)}</div>`
    + (bag.notes ? `<div class="card-notes">${esc(bag.notes)}</div>` : '')
    + `<div class="card-scores">${pill('Originality', bag.originality, 'pill-originality')}${pill('Curb', bag.curb_appeal, 'pill-curb')}</div>`
    + `</div></a>`;
}

const scoreBar = (value, cls) => `<span class="scorebar"><span class="scorebar-track"><span class="scorebar-fill ${cls}" style="width:${(value || 0) * 10}%"></span></span>`
  + `<span class="scorebar-num">${value == null ? 'Not rated' : `${C.fmt(value)}/10`}</span></span>`;

function scoreGuide() {
  return `<details class="score-guide"><summary>${esc(C.SCORE_GUIDE.summary)}</summary>`
    + C.SCORE_GUIDE.terms.map(t => `<div class="guide-term"><h3>${esc(t.name)}</h3><p>${esc(t.intro)}</p><ul>`
      + t.items.map(([label, text]) => `<li><strong>${esc(label)}: </strong>${esc(text)}</li>`).join('') + '</ul></div>').join('')
    + '</details>';
}

function boardRow(x, href, cls) {
  return `<li class="board-row"><span class="rank rank-${x.rank}">${x.rank}</span>`
    + `<a class="board-bag" href="${esc(href)}">${thumb(x.bag, 'thumb')}<span class="board-name"><strong>${esc(x.bag.brand)}</strong><span>${esc(x.bag.flavor)}</span></span></a>`
    + `<span class="board-score"><span class="mini-track"><span class="mini-fill ${cls}" style="width:${x.v * 10}%"></span></span><b>${C.fmt(x.v)}</b></span></li>`;
}

function boardRows(bags, board, hrefOf, limit) {
  const ranked = C.rankBags(bags, board.valueOf).slice(0, limit);
  return ranked.length ? ranked.map(x => boardRow(x, hrefOf(x.bag), board.cls)).join('') : '<li class="empty">No ratings yet.</li>';
}

function brandRows(bags) {
  const ranked = C.rankBrands(bags);
  if (!ranked.length) return '<li class="empty">Needs at least two fully rated bags from a brand.</li>';
  return ranked.map((r, i) => `<li class="board-row"><span class="rank rank-${i + 1}">${i + 1}</span>`
    + `<span class="board-name"><strong>${esc(r.brand)}</strong><span>${r.n} rated bags</span></span>`
    + `<span class="board-score"><span class="mini-track"><span class="mini-fill bar-overall" style="width:${r.v * 10}%"></span></span><b>${C.fmt(r.v)}</b></span></li>`).join('');
}

function statsHtml(bags) {
  const s = C.stats(bags);
  const stat = (n, label) => `<div class="stat"><strong>${n}</strong><span>${label}</span></div>`;
  return stat(s.bags, 'bags') + stat(s.brands, 'brands') + stat(s.countries, s.countries === 1 ? 'country' : 'countries') + stat(s.rated, 'fully rated');
}

function page({ root, url, title, description, image, imageAlt, type = 'website', body }) {
  const ogImage = image || `${SITE}/images/brand/og-image.png`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <!-- Generated by scripts/build-pages.mjs from Firestore. Don't edit by hand: changes are overwritten. -->
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="${type}">
  <meta property="og:site_name" content="Chip Bagger">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${esc(ogImage)}">
  <meta property="og:image:alt" content="${esc(imageAlt || 'Chip Bagger logo')}">
  <meta name="twitter:card" content="${image ? 'summary' : 'summary_large_image'}">
  <link rel="icon" type="image/svg+xml" href="${root}images/brand/logo.svg">
  <link rel="stylesheet" href="${root}css/style.css">
</head>
<body>
  <header class="site-header">
    <div class="wrap header-inner">
      <a class="logo" href="${root}#collection">
        <img class="logo-mark" src="${root}images/brand/logo.svg" alt="" width="36" height="36">
        <span>Chip Bagger</span>
      </a>
      <nav class="tabs" aria-label="Sections">
        <a href="${root}#collection">Collection</a>
        <a href="${root}#leaderboard">Leaderboard</a>
        <a href="${root}#map">Chip Map</a>
        <a href="${root}bagman/">Bag Man</a>
      </nav>
    </div>
  </header>

  <main class="wrap static-page">
${body}
  </main>

  <footer class="site-footer wrap muted small">
    Chip Bagger · a potato chip bag collection ·
    <a href="https://www.instagram.com/chip.bagger/" target="_blank" rel="noopener">Follow @chip.bagger on Instagram</a> ·
    <a href="https://www.facebook.com/chipbagger" target="_blank" rel="noopener">Chip Bagger on Facebook</a>
    <br><a href="${root}bags/">All bags</a> · <a href="${root}leaderboard/">Leaderboard</a> · <a href="${root}map/">Places</a> · <a href="${root}bagman/">Bag Man</a>
  </footer>
  <script type="module" src="${root}js/analytics.js"></script>
</body>
</html>
`;
}

function bagPage(bag, ctx) {
  const root = '../../';
  const href = b => `../${ctx.slugs[b.id]}/`;
  const placeName = bag.place ? bag.place.name : null;
  const scores = [
    bag.originality != null ? `originality ${C.fmt(bag.originality)}/10` : null,
    bag.curb_appeal != null ? `curb appeal ${C.fmt(bag.curb_appeal)}/10` : null,
  ].filter(Boolean);
  const description = clip([
    `${name(bag)} potato chip bag in the Chip Bagger collection.`,
    placeName ? `Made in ${placeName.replace(/\s*\([^)]*\)/g, '')}.` : '',
    scores.length ? `Rated ${scores.join(', ')}.` : '',
    bag.notes ? `${bag.notes.replace(/\s+/g, ' ').replace(/[.\s]*$/, '')}.` : '',
  ].filter(Boolean).join(' '));
  const same = ctx.bags.filter(b => b.brand === bag.brand && b.id !== bag.id).sort(C.SORTS.brand);
  const body = `    <nav class="crumbs" aria-label="Breadcrumb"><a href="${root}">Chip Bagger</a> › <a href="../">All bags</a> › <a href="../#${ctx.brandIds[bag.brand]}">${esc(bag.brand)}</a></nav>
    <article class="bag-page detail">
      <div class="detail-img">${img(bag.photoUrl || bag.thumbUrl, `${name(bag)} bag`, '', 'eager')}</div>
      <div class="detail-body">
        <div class="card-brand">${esc(bag.brand)}</div>
        <h1>${esc(bag.flavor || bag.brand)}</h1>
        ${bag.notes ? `<p class="muted">${esc(bag.notes)}</p>` : ''}
        <dl class="facts">
          <dt>Brand</dt><dd><a href="../#${ctx.brandIds[bag.brand]}">${esc(bag.brand)}</a></dd>
          <dt>Made in</dt><dd>${placeName ? `<a href="${root}map/#${esc(bag.place.key)}">${esc(placeName)}</a>` : 'Unknown'}</dd>
          <dt>Originality</dt><dd>${scoreBar(bag.originality, 'bar-originality')}</dd>
          <dt>Curb appeal</dt><dd>${scoreBar(bag.curb_appeal, 'bar-curb')}</dd>
          <dt>Overall</dt><dd>${scoreBar(C.overall(bag), 'bar-overall')}</dd>
        </dl>
        ${scoreGuide()}
      </div>
    </article>
${same.length ? `    <h2>More from ${esc(bag.brand)}</h2>
    <div class="grid">${same.map(b => card(b, href(b))).join('')}</div>
` : ''}    <p><a href="${root}#collection">Browse the whole collection</a> · <a href="${root}leaderboard/">Leaderboard</a> · <a href="${root}map/">Where the bags come from</a></p>`;
  return page({
    root, url: `${SITE}/bags/${ctx.slugs[bag.id]}/`, title: `${name(bag)} | Chip Bagger`, description,
    image: bag.photoUrl || bag.thumbUrl, imageAlt: `${name(bag)} bag`, type: 'article', body,
  });
}

function bagsIndexPage(ctx) {
  const root = '../';
  const s = C.stats(ctx.bags);
  const byBrand = {};
  [...ctx.bags].sort(C.SORTS.brand).forEach(b => { (byBrand[b.brand] = byBrand[b.brand] || []).push(b); });
  const brands = Object.keys(byBrand).sort((a, b) => a.localeCompare(b));
  const body = `    <nav class="crumbs" aria-label="Breadcrumb"><a href="${root}">Chip Bagger</a> › All bags</nav>
    <h1>All ${s.bags} chip bags</h1>
    <p class="muted">Every bag in the collection, by brand: ${plural(s.brands, 'brand')} from ${plural(s.countries, 'country', 'countries')}. Open a bag for its photo, origin and scores, or <a href="${root}#collection">search and sort the collection</a>.</p>
    <ul class="brand-jump">${brands.map(b => `<li><a href="#${ctx.brandIds[b]}">${esc(b)}</a></li>`).join('')}</ul>
${brands.map(b => `    <section class="brand-section" id="${ctx.brandIds[b]}">
      <h2>${esc(b)} <span class="muted">· ${plural(byBrand[b].length, 'bag')}</span></h2>
      <div class="grid">${byBrand[b].map(bag => card(bag, `${ctx.slugs[bag.id]}/`)).join('')}</div>
    </section>`).join('\n')}`;
  return page({
    root, url: `${SITE}/bags/`, title: `All ${s.bags} chip bags | Chip Bagger`,
    description: clip(`Every potato chip bag in the Chip Bagger collection: ${s.bags} bags from ${s.brands} brands, including ${brands.slice(0, 6).join(', ')} and more.`),
    body,
  });
}

const LEADERBOARD_PAGE_SIZE = 25;

function leaderboardPage(ctx) {
  const root = '../';
  const href = b => `${root}bags/${ctx.slugs[b.id]}/`;
  const top = C.rankBags(ctx.bags, C.overall)[0];
  const body = `    <nav class="crumbs" aria-label="Breadcrumb"><a href="${root}">Chip Bagger</a> › Leaderboard</nav>
    <div class="board-head"><div>
      <h1>Leaderboard</h1>
      <p class="muted">Bags ranked on a 1–10 scale for originality and curb appeal. Top ${LEADERBOARD_PAGE_SIZE} in each; see <a href="${root}#leaderboard">every ranked bag</a>.</p>
    </div></div>
    ${scoreGuide()}
    <div class="boards">
${C.BOARDS.map(b => `      <div class="board"><h2>${b.title}</h2><ol class="board-list">${boardRows(ctx.bags, b, href, LEADERBOARD_PAGE_SIZE)}</ol></div>`).join('\n')}
    </div>
    <div class="board brand-board"><h2>Top brands <span class="muted small">(average overall, 2+ rated bags)</span></h2><ol class="board-list">${brandRows(ctx.bags)}</ol></div>`;
  return page({
    root, url: `${SITE}/leaderboard/`, title: 'Chip bag leaderboard: originality and curb appeal | Chip Bagger',
    description: clip(`The best potato chip bags in the Chip Bagger collection, ranked 1–10 for originality and curb appeal.${top ? ` Top overall: ${name(top.bag)} (${C.fmt(top.v)}/10).` : ''}`),
    body,
  });
}

function mapPage(ctx) {
  const root = '../';
  const { groups, unknown } = C.groupByPlace(ctx.bags);
  const continents = C.placesByContinent(groups);
  const countries = new Set(groups.map(g => g.place.country).filter(Boolean));
  const bagList = bags => `<ul class="place-bags">${[...bags].sort(C.SORTS.brand).map(b => `<li><a href="${root}bags/${ctx.slugs[b.id]}/">${esc(name(b))}</a></li>`).join('')}</ul>`;
  const body = `    <nav class="crumbs" aria-label="Breadcrumb"><a href="${root}">Chip Bagger</a> › Places</nav>
    <h1>Where the chips come from</h1>
    <p class="muted">The ${ctx.bags.length} bags in the collection come from ${plural(groups.length, 'place')} in ${plural(countries.size, 'country', 'countries')}. See them on the <a href="${root}#map">interactive chip map</a>.</p>
${continents.map(c => `    <section>
      <h2>${esc(c.continent)}</h2>
${c.groups.map(g => `      <h3 id="${esc(g.place.key)}">${esc(g.place.name)} <span class="muted small">· ${plural(g.bags.length, 'bag')}</span></h3>
      ${bagList(g.bags)}`).join('\n')}
    </section>`).join('\n')}
${unknown.length ? `    <section><h2>Origin unknown</h2>${bagList(unknown)}</section>` : ''}`;
  return page({
    root, url: `${SITE}/map/`, title: 'Chip map: where the bags come from | Chip Bagger',
    description: clip(`Where the potato chip bags in the Chip Bagger collection were made: ${plural(groups.length, 'place')} in ${plural(countries.size, 'country', 'countries')}, from ${[...countries].slice(0, 5).join(', ')} and more.`),
    body,
  });
}

// The homepage keeps its hand-written HTML; only the <!-- build:x --> … <!-- /build:x --> regions change.
function homeRegions(ctx) {
  const href = b => `bags/${ctx.slugs[b.id]}/`;
  const { groups, unknown } = C.groupByPlace(ctx.bags);
  const places = C.placesByContinent(groups).map(c => `<section><h3 class="continent">${esc(c.continent)}</h3><ul class="places">`
    + c.groups.map(g => `<li><a href="map/#${esc(g.place.key)}">${esc(g.place.name)}</a><span class="muted"> · ${esc([...new Set(g.bags.map(b => b.brand))].join(', '))} · ${g.bags.length}</span></li>`).join('')
    + '</ul></section>').join('');
  const regions = {
    stats: statsHtml(ctx.bags),
    count: `${ctx.bags.length} of ${ctx.bags.length} bags`,
    grid: [...ctx.bags].sort(C.SORTS.added).map(b => card(b, href(b))).join(''),
    'board-brands': brandRows(ctx.bags),
    places: '<h2>Places</h2>' + places
      + (unknown.length ? `<p class="muted small">Origin unknown for ${plural(unknown.length, 'bag')}: ${esc([...new Set(unknown.map(b => b.brand))].join(', '))}.</p>` : ''),
  };
  C.BOARDS.forEach(b => { regions[`board-${b.id}`] = boardRows(ctx.bags, b, href, C.BOARD_SIZE); });
  return regions;
}

function fillRegions(html, regions) {
  for (const [key, content] of Object.entries(regions)) {
    const re = new RegExp(`(<!-- build:${key} -->)[\\s\\S]*?(<!-- /build:${key} -->)`);
    if (!re.test(html)) throw new Error(`index.html has no <!-- build:${key} --> region`);
    html = html.replace(re, (_, open, close) => `${open}${content}${close}`);
  }
  return html;
}

function sitemap(entries) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(e => `  <url><loc>${esc(e.loc)}</loc>${e.lastmod ? `<lastmod>${e.lastmod.slice(0, 10)}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`;
}

// ---------- write ----------

const changed = [];
async function put(file, content) {
  let old = null;
  try { old = await readFile(at(file), 'utf8'); } catch { /* new file */ }
  if (old === content) return;
  await mkdir(path.dirname(at(file)), { recursive: true });
  await writeFile(at(file), content);
  changed.push(file);
}

async function main() {
  const cfg = await firebaseConfig();
  if (!cfg.projectId || !cfg.apiKey) throw new Error('js/firebase-config.js has no projectId/apiKey');
  const [rows, customPlaces, origins, knownSlugs] = await Promise.all([
    fetchBags(cfg), fetchPlaces(cfg), readJson('data/origins.json', {}), readJson('data/bag-pages.json', {}),
  ]);
  const places = { ...(origins.places || {}), ...customPlaces };
  const brands = origins.brands || {};
  const bags = rows.map(r => C.normalizeBag({ ...r, order: r.createdAt ? Date.parse(r.createdAt) : 0 }, places, brands));
  if (!bags.length) throw new Error('Firestore returned no active bags; refusing to wipe the pages');

  const slugs = assignSlugs(bags, knownSlugs);
  const brandIds = {};
  const usedIds = new Set();
  [...new Set(bags.map(b => b.brand))].sort((a, b) => a.localeCompare(b)).forEach(b => {
    const base = `brand-${C.slugify(b) || 'x'}`;
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    brandIds[b] = id;
  });
  const ctx = { bags, slugs, brandIds };
  const lastmod = bags.map(b => b.updatedAt || b.createdAt).filter(Boolean).sort().pop();

  for (const bag of bags) await put(`bags/${slugs[bag.id]}/index.html`, bagPage(bag, ctx));
  await put('bags/index.html', bagsIndexPage(ctx));
  await put('leaderboard/index.html', leaderboardPage(ctx));
  await put('map/index.html', mapPage(ctx));
  await put('index.html', fillRegions(await readFile(at('index.html'), 'utf8'), homeRegions(ctx)));
  await put('data/bag-pages.json', JSON.stringify(Object.fromEntries(Object.entries(slugs).sort()), null, 1) + '\n');
  await put('sitemap.xml', sitemap([
    { loc: `${SITE}/`, lastmod },
    { loc: `${SITE}/bags/`, lastmod },
    { loc: `${SITE}/leaderboard/`, lastmod },
    { loc: `${SITE}/map/`, lastmod },
    { loc: `${SITE}/bagman/` },
    ...[...bags].sort((a, b) => slugs[a.id].localeCompare(slugs[b.id]))
      .map(b => ({ loc: `${SITE}/bags/${slugs[b.id]}/`, lastmod: b.updatedAt || b.createdAt })),
  ]));

  // Remove pages of bags that were deleted (or renamed before slugs were kept).
  const live = new Set(bags.map(b => slugs[b.id]));
  for (const entry of await readdir(at('bags'), { withFileTypes: true })) {
    if (entry.isDirectory() && !live.has(entry.name)) {
      await rm(at('bags', entry.name), { recursive: true });
      changed.push(`bags/${entry.name}/ (removed)`);
    }
  }

  console.log(`${bags.length} bags, ${changed.length} file(s) changed`);
  changed.forEach(f => console.log(`  ${f}`));
}

main().catch(err => { console.error(err); process.exit(1); });
