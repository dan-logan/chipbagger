// Collection logic shared by the site (js/app.js) and the static page build (scripts/build-pages.mjs).
// A classic script: it sets globalThis.ChipCore, so it runs as-is in the browser and under Node.
(() => {
  'use strict';

  const BOARD_SIZE = 10;

  function parseScore(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? Math.min(10, n) : null;
  }

  function overall(bag) {
    const a = bag.originality, b = bag.curb_appeal;
    return a != null && b != null ? (a + b) / 2 : null;
  }

  const fmt = n => n == null ? '–' : (Math.round(n * 10) / 10).toString();

  // Normalizes a bag row (CSV or Firestore) and attaches its map place.
  function normalizeBag(row, places, brands) {
    const bag = {
      ...row,
      brand: row.brand || '',
      flavor: row.flavor || '',
      notes: row.notes || '',
      made_in: row.made_in || '',
      originality: parseScore(row.originality),
      curb_appeal: parseScore(row.curb_appeal),
    };
    bag.place = placeFor(bag, places, brands);
    return bag;
  }

  function placeFor(bag, places, brands) {
    if (bag.made_in && places[bag.made_in]) return { key: bag.made_in, ...places[bag.made_in] };
    const brand = brands[bag.brand];
    if (!brand) return null;
    let key = brand.place;
    if (brand.byNote) {
      const hay = `${bag.notes} ${bag.flavor}`.toLowerCase();
      for (const [needle, alt] of Object.entries(brand.byNote)) {
        if (hay.includes(needle.toLowerCase())) { key = alt; break; }
      }
    }
    return key && places[key] ? { key, ...places[key] } : null;
  }

  function stats(bags) {
    const countries = new Set(bags.map(b => b.place && b.place.country).filter(Boolean));
    return {
      bags: bags.length,
      brands: new Set(bags.map(b => b.brand)).size,
      countries: countries.size,
      rated: bags.filter(b => overall(b) != null).length,
    };
  }

  const SORTS = {
    added: (a, b) => b.order - a.order,
    brand: (a, b) => a.brand.localeCompare(b.brand) || a.flavor.localeCompare(b.flavor),
    originality: byScore('originality'),
    curb: byScore('curb_appeal'),
  };
  function byScore(f) {
    return (a, b) => (b[f] ?? -1) - (a[f] ?? -1) || a.brand.localeCompare(b.brand);
  }

  // Bags with a value, best first, with standard competition ranks (ties share a rank).
  function rankBags(bags, valueOf) {
    const ranked = bags
      .map(b => ({ bag: b, v: valueOf(b) }))
      .filter(x => x.v != null)
      .sort((x, y) => y.v - x.v || x.bag.brand.localeCompare(y.bag.brand));
    let lastV = null, lastRank = 0;
    ranked.forEach((x, i) => {
      x.rank = x.v === lastV ? lastRank : i + 1;
      lastV = x.v; lastRank = x.rank;
    });
    return ranked;
  }

  const BOARDS = [
    { id: 'originality', title: 'Originality', valueOf: b => b.originality, cls: 'bar-originality' },
    { id: 'curb', title: 'Curb Appeal', valueOf: b => b.curb_appeal, cls: 'bar-curb' },
    { id: 'overall', title: 'Overall', valueOf: overall, cls: 'bar-overall' },
  ];

  // Brands with 2+ fully rated bags, by average overall score.
  function rankBrands(bags) {
    const groups = {};
    bags.forEach(b => {
      const v = overall(b);
      if (v == null) return;
      (groups[b.brand] = groups[b.brand] || []).push(v);
    });
    return Object.entries(groups)
      .filter(([, vs]) => vs.length >= 2)
      .map(([brand, vs]) => ({ brand, n: vs.length, v: vs.reduce((a, c) => a + c, 0) / vs.length }))
      .sort((a, b) => b.v - a.v)
      .slice(0, BOARD_SIZE);
  }

  // Places with their bags (most bags first), plus the bags with no known origin.
  function groupByPlace(bags) {
    const byPlace = {};
    const unknown = [];
    bags.forEach(b => {
      if (!b.place) { unknown.push(b); return; }
      (byPlace[b.place.key] = byPlace[b.place.key] || { place: b.place, bags: [] }).bags.push(b);
    });
    const groups = Object.values(byPlace).sort((a, b) => b.bags.length - a.bags.length);
    return { groups, unknown };
  }

  // The same places, grouped by continent and sorted by country, region and city.
  function placesByContinent(groups) {
    const sorted = groups.map(g => ({ g, k: placeSortKey(g.place) })).sort((a, b) => compareKeys(a.k, b.k));
    const out = [];
    sorted.forEach(({ g, k }) => {
      const last = out[out.length - 1];
      if (last && last.continent === k[0]) last.groups.push(g);
      else out.push({ continent: k[0], groups: [g] });
    });
    return out;
  }

  const CONTINENTS = {
    'North America': ['USA', 'United States', 'Canada', 'Mexico', 'Guatemala', 'Belize', 'Honduras', 'El Salvador',
      'Nicaragua', 'Costa Rica', 'Panama', 'Cuba', 'Jamaica', 'Haiti', 'Dominican Republic', 'Puerto Rico', 'Bahamas',
      'Trinidad and Tobago', 'Barbados'],
    'South America': ['Argentina', 'Bolivia', 'Brazil', 'Chile', 'Colombia', 'Ecuador', 'Guyana', 'Paraguay', 'Peru',
      'Suriname', 'Uruguay', 'Venezuela'],
    'Europe': ['United Kingdom', 'Ireland', 'France', 'Spain', 'Portugal', 'Germany', 'Italy', 'Netherlands', 'Belgium',
      'Luxembourg', 'Switzerland', 'Austria', 'Denmark', 'Norway', 'Sweden', 'Finland', 'Iceland', 'Poland', 'Czechia',
      'Czech Republic', 'Slovakia', 'Hungary', 'Romania', 'Bulgaria', 'Greece', 'Croatia', 'Slovenia', 'Serbia',
      'Bosnia and Herzegovina', 'Montenegro', 'North Macedonia', 'Albania', 'Estonia', 'Latvia', 'Lithuania', 'Ukraine',
      'Belarus', 'Moldova', 'Russia', 'Malta', 'Cyprus', 'Monaco', 'Andorra', 'San Marino', 'Liechtenstein'],
    'Asia': ['China', 'Taiwan', 'Japan', 'South Korea', 'North Korea', 'Mongolia', 'Hong Kong', 'Macau', 'Philippines',
      'Vietnam', 'Thailand', 'Cambodia', 'Laos', 'Myanmar', 'Malaysia', 'Singapore', 'Indonesia', 'Brunei',
      'Timor-Leste', 'India', 'Pakistan', 'Bangladesh', 'Sri Lanka', 'Nepal', 'Bhutan', 'Maldives', 'Afghanistan',
      'Kazakhstan', 'Uzbekistan', 'Turkmenistan', 'Kyrgyzstan', 'Tajikistan', 'Iran', 'Iraq', 'Syria', 'Lebanon',
      'Jordan', 'Israel', 'Palestine', 'Saudi Arabia', 'Yemen', 'Oman', 'United Arab Emirates', 'Qatar', 'Bahrain',
      'Kuwait', 'Turkey', 'Türkiye', 'Georgia', 'Armenia', 'Azerbaijan'],
    'Africa': ['Egypt', 'Libya', 'Tunisia', 'Algeria', 'Morocco', 'Sudan', 'Ethiopia', 'Kenya', 'Tanzania', 'Uganda',
      'Rwanda', 'Nigeria', 'Ghana', 'Senegal', "Côte d'Ivoire", 'Ivory Coast', 'Cameroon', 'South Africa', 'Namibia',
      'Botswana', 'Zimbabwe', 'Zambia', 'Mozambique', 'Madagascar', 'Mauritius', 'Angola'],
    'Oceania': ['Australia', 'New Zealand', 'Fiji', 'Papua New Guinea', 'Samoa', 'Tonga'],
  };
  const CONTINENT_OF = {};
  Object.entries(CONTINENTS).forEach(([c, list]) => list.forEach(n => { CONTINENT_OF[n.toLowerCase()] = c; }));

  // [continent, country, state/province, city] parsed from a place's "City, Region, Country" name.
  function placeSortKey(place) {
    const country = place.country || '';
    const continent = CONTINENT_OF[country.toLowerCase()] || 'Other';
    const parts = place.name.replace(/\s*\([^)]*\)/g, '').split(',').map(x => x.trim()).filter(Boolean);
    const isCountry = x => x.toLowerCase() === country.toLowerCase() || CONTINENT_OF[x.toLowerCase()];
    if (parts.length > 1 && isCountry(parts[parts.length - 1])) parts.pop();
    if (parts.length === 1 && isCountry(parts[0])) parts.pop();
    const city = parts.length ? parts[0] : '';
    const region = parts.slice(1).join(', ');
    return [continent, country, region, city];
  }

  function compareKeys(a, b) {
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      if (i === 0 && (a[i] === 'Other' || b[i] === 'Other')) return a[i] === 'Other' ? 1 : -1;
      const c = a[i].localeCompare(b[i], undefined, { sensitivity: 'base' });
      if (c) return c;
    }
    return 0;
  }

  // Some ad blockers (e.g. Proton VPN's NetShield) block firebasestorage.googleapis.com, so Storage photos are
  // requested through our own subdomain first (cloudflare/image-proxy.js), then directly if that fails.
  const IMAGE_PROXY = 'https://img.chipbagger.fun';
  function imageSources(url) {
    if (!url) return [];
    const m = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?#]+)/.exec(url);
    if (!m) return [url];
    const path = decodeURIComponent(m[1]).split('/').map(encodeURIComponent).join('/');
    return [`${IMAGE_PROXY}/${path}`, url];
  }

  // Thumbnail first, then the full photo (a new bag may not have a thumbnail yet).
  const thumbSources = bag => [...imageSources(bag.thumbUrl), ...imageSources(bag.photoUrl)];

  const slugify = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');

  const SCORE_GUIDE = {
    summary: 'What do Originality and Curb Appeal mean?',
    terms: [
      { name: 'Curb Appeal', intro: 'Shelf presence: whether the bag grabs you from six feet away. It includes:', items: [
        ['Artistry', 'illustration, photography, overall visual craft.'],
        ['Typography & logo', 'lettering, wordmark, how well the type is handled.'],
        ['Color', 'palette strength and how well it signals the flavor.'],
        ['Back-of-bag', 'copy, brand story, extra art.'],
      ] },
      { name: 'Originality', intro: 'How much the bag stands apart from the generic chip-bag look. It includes:', items: [
        ['Distinct identity', 'a look, concept, or brand voice you wouldn’t mistake for any other bag.'],
        ['Flavor naming', 'creativity of the name (“Mama Zuma’s Revenge” vs. “Original”).'],
        ['Collabs & special editions', 'limited runs and crossovers like Rap Snacks or Wawa Hoagiefest, judged by how inventive they are rather than how scarce.'],
        ['Regional character', 'a bag that clearly reflects where it’s from, whether a local or international market.'],
      ] },
    ],
  };

  globalThis.ChipCore = {
    SCORE_GUIDE,
    BOARD_SIZE, BOARDS, parseScore, overall, fmt, normalizeBag, placeFor, stats, SORTS, rankBags, rankBrands,
    groupByPlace, placesByContinent, placeSortKey, compareKeys, imageSources, thumbSources, slugify,
  };
})();
