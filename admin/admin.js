// Chip Bagger admin: Google sign-in, then add, edit, rate and (soft-)delete bags.
// Access is enforced by firestore.rules / storage.rules (the `admin` custom claim); the checks here are only for the UI.
import { SDK_URL, appConfig, isConfigured, useEmulators } from '../js/firebase-config.js';

const PHOTO_MAX = 1200;   // longest side of the stored photo, px
const THUMB_MAX = 360;    // longest side of the thumbnail, px

const $ = sel => document.querySelector(sel);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(c));
  }
  return node;
};

const NEW_PLACE = '__new__';

const state = {
  bags: [],
  places: {},
  brands: {},
  current: null,      // bag being edited, null when adding
  photo: null,        // newly picked File
  previewUrl: null,
  busy: false,
};

let fb;  // Firebase modules and handles, set in start()

// ---------- views & messages ----------

function show(view) {
  document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== `view-${view}`; });
  window.scrollTo(0, 0);
}

let statusTimer;
function flash(message, isError = false) {
  const box = $('#status');
  box.textContent = message;
  box.classList.toggle('error', isError);
  box.hidden = false;
  clearTimeout(statusTimer);
  if (!isError) statusTimer = setTimeout(() => { box.hidden = true; }, 4000);
}

function fail(err, what) {
  console.error(err);
  const denied = err && (err.code === 'permission-denied' || err.code === 'storage/unauthorized');
  flash(`${what} failed: ${denied ? 'permission denied.' : err.message || err}`, true);
}

// ---------- data ----------

const hasLocation = b => !!(b.made_in && state.places[b.made_in]);
const isRated = b => b.originality != null && b.curb_appeal != null;
const millis = t => (t && t.toMillis ? t.toMillis() : 0);
const fmt = n => n == null ? '–' : String(n);

async function loadBags() {
  const { getDocs, collection } = fb.fs;
  const snap = await getDocs(collection(fb.db, 'bags'));
  state.bags = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => millis(b.createdAt) - millis(a.createdAt));
}

async function loadOrigins() {
  try {
    const origins = await fetch('../data/origins.json', { cache: 'no-cache' }).then(r => r.json());
    state.places = origins.places || {};
    state.brands = origins.brands || {};
  } catch (err) {
    console.error('origins.json failed to load', err);
  }
  try {
    const snap = await fb.fs.getDocs(fb.fs.collection(fb.db, 'places'));
    snap.docs.forEach(d => { state.places[d.id] = d.data(); });
  } catch (err) {
    console.error('places failed to load', err);
  }
}

function brandDefaultKey(brand) {
  const entry = state.brands[brand];
  return entry && state.places[entry.place] ? entry.place : null;
}

function brandDefaultPlace(brand) {
  const key = brandDefaultKey(brand);
  return key ? state.places[key].name : null;
}

// ---------- list ----------

function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  const filter = $('#filter').value;
  const list = state.bags.filter(b => {
    if (filter === 'deleted' ? b.active : !b.active) return false;
    if (filter === 'unrated' && isRated(b)) return false;
    if (filter === 'nolocation' && hasLocation(b)) return false;
    return !q || `${b.brand} ${b.flavor} ${b.notes || ''}`.toLowerCase().includes(q);
  });
  const total = state.bags.filter(b => b.active).length;
  const unrated = state.bags.filter(b => b.active && !isRated(b)).length;
  const noLocation = state.bags.filter(b => b.active && !hasLocation(b)).length;
  $('#list-count').textContent = `${list.length} shown · ${total} active · ${unrated} need rating · ${noLocation} need location`;
  $('#bag-list').replaceChildren(...list.map(b => el('li', {},
    el('a', { class: 'bag-row', href: `#bag/${b.id}` },
      b.thumbUrl || b.photoUrl
        ? el('img', { src: b.thumbUrl || b.photoUrl, alt: '', loading: 'lazy' })
        : el('div', { class: 'img-missing' }, '🥔'),
      el('span', { class: 'bag-row-text' },
        el('strong', {}, b.brand),
        el('span', {}, b.flavor || ' '),
        el('span', { class: 'bag-row-scores' },
          pill('Originality', b.originality, 'pill-originality'),
          pill('Curb', b.curb_appeal, 'pill-curb')))))));
  if (!list.length) $('#bag-list').replaceChildren(el('li', { class: 'muted' }, 'No bags here.'));
}

function pill(label, value, cls) {
  return el('span', { class: `pill ${cls}${value == null ? ' pill-empty' : ''}` },
    el('span', { class: 'pill-label' }, label), ' ', fmt(value));
}

// ---------- editor ----------

function setRating(field, value) {
  const row = document.querySelector(`.rating[data-field="${field}"]`);
  row.classList.toggle('unset', value == null);
  row.querySelector('input').value = value ?? 5;
  row.querySelector('output').textContent = fmt(value);
}

function getRating(field) {
  const row = document.querySelector(`.rating[data-field="${field}"]`);
  return row.classList.contains('unset') ? null : Number(row.querySelector('input').value);
}

function setPreview(src) {
  const box = $('#photo-preview');
  box.replaceChildren(src ? el('img', { src, alt: 'Bag photo' }) : '🥔');
  $('#photo-label').textContent = src ? 'Retake photo' : 'Take photo';
}

function renderMadeIn() {
  const select = $('#f-made-in');
  const keep = select.value;
  const def = brandDefaultPlace($('#f-brand').value.trim());
  const places = Object.entries(state.places).sort((a, b) => a[1].name.localeCompare(b[1].name));
  select.replaceChildren(
    el('option', { value: '' }, `Brand default (${def || 'unknown'})`),
    ...places.map(([key, p]) => el('option', { value: key }, p.name)),
    el('option', { value: NEW_PLACE }, '+ Add new location…'));
  select.value = keep;
  if (select.value !== keep) select.value = '';
  $('#new-place').hidden = select.value !== NEW_PLACE;
  const defKey = brandDefaultKey($('#f-brand').value.trim());
  $('#apply-brand-default').hidden = !defKey || select.value === defKey;
  $('#apply-brand-default').textContent = `Use ${def} for this bag`;
}

const slugify = s => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// Resolves city / state / country to coordinates with OpenStreetMap Nominatim (works worldwide).
async function geocode(city, region, country) {
  const params = new URLSearchParams({ format: 'jsonv2', limit: '1', addressdetails: '1', 'accept-language': 'en' });
  if (city) params.set('city', city);
  if (region) params.set('state', region);
  params.set('country', country);
  const [hit] = await fetch(`https://nominatim.openstreetmap.org/search?${params}`).then(r => {
    if (!r.ok) throw new Error('Location lookup failed. Try again.');
    return r.json();
  });
  if (!hit) throw new Error('No match for that location. Check the spelling, or use a nearby larger city.');
  const addr = hit.address || {};
  return {
    lat: Number(Number(hit.lat).toFixed(4)),
    lng: Number(Number(hit.lon).toFixed(4)),
    country: addr.country_code === 'us' ? 'USA' : addr.country || country,
    found: hit.display_name,
  };
}

function newPlaceInput() {
  const city = $('#np-city').value.trim();
  const region = $('#np-state').value.trim();
  const country = $('#np-country').value.trim();
  if (!country) throw new Error('Enter a country for the new location.');
  if (!city && !region) throw new Error('Enter a city or a state/province for the new location.');
  return { city, region, country };
}

async function lookupPlace() {
  try {
    const { city, region, country } = newPlaceInput();
    const hit = await geocode(city, region, country);
    $('#np-result').textContent = `Found: ${hit.found} (${hit.lat}, ${hit.lng})`;
  } catch (err) {
    $('#np-result').textContent = '';
    flash(err.message, true);
  }
}

// Display name for a place: "City, State" in the USA, "City, Region, Country" elsewhere.
function placeName(city, region, country) {
  const isUSA = country === 'USA';
  return [city, region, isUSA ? '' : country].filter(Boolean).join(', ');
}

// Creates places/{key} for a location typed into the form and returns its key.
async function saveNewPlace() {
  const { city, region, country } = newPlaceInput();
  const key = slugify([city, region, country].filter(Boolean).join(' '));
  if (!key) throw new Error('Enter a valid location.');
  const ref = fb.fs.doc(fb.db, 'places', key);
  const existing = state.places[key];
  if (!existing) {
    const hit = await geocode(city, region, country);
    const place = { name: placeName(city, region, hit.country), country: hit.country, lat: hit.lat, lng: hit.lng };
    await fb.fs.setDoc(ref, place);
    state.places[key] = place;
  } else {
    // Places saved before the country was included in the name get repaired when re-entered.
    const placeCountry = existing.country || country;
    const missingCountry = placeCountry !== 'USA' && !existing.name.toLowerCase().includes(placeCountry.toLowerCase());
    if (missingCountry) {
      const name = placeName(city, region, placeCountry);
      const place = { name, country: placeCountry, lat: existing.lat, lng: existing.lng };
      await fb.fs.setDoc(ref, place);
      state.places[key] = place;
    }
  }
  return key;
}

function openEditor(bag) {
  state.current = bag;
  state.photo = null;
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = null;
  $('#photo-camera').value = '';
  $('#photo-gallery').value = '';

  $('#edit-title').textContent = bag ? `${bag.brand}${bag.flavor ? ` · ${bag.flavor}` : ''}` : 'Add bag';
  $('#f-brand').value = bag ? bag.brand : '';
  $('#f-flavor').value = bag ? bag.flavor || '' : '';
  $('#f-notes').value = bag ? bag.notes || '' : '';
  renderMadeIn();
  $('#f-made-in').value = bag && bag.made_in && state.places[bag.made_in] ? bag.made_in : '';
  renderMadeIn();
  for (const id of ['#np-city', '#np-state', '#np-country']) $(id).value = '';
  $('#np-result').textContent = '';
  $('#new-place').hidden = true;
  setRating('originality', bag ? bag.originality ?? null : null);
  setRating('curb_appeal', bag ? bag.curb_appeal ?? null : null);
  setPreview(bag ? bag.photoUrl || bag.thumbUrl : null);

  const deleted = Boolean(bag && !bag.active);
  $('#deleted-banner').hidden = !deleted;
  $('#delete').hidden = !bag || deleted;
  $('#restore').hidden = !deleted;
  $('#save-next').hidden = deleted;
  $('#edit-meta').textContent = bag && bag.updatedAt
    ? `Last saved ${bag.updatedAt.toDate().toLocaleString()}` : '';

  const brands = [...new Set(state.bags.map(b => b.brand))].sort((a, b) => a.localeCompare(b));
  $('#brand-options').replaceChildren(...brands.map(b => el('option', { value: b })));
  show('edit');
}

function setBusy(on, label) {
  state.busy = on;
  ['#save', '#save-next', '#delete', '#restore'].forEach(s => { $(s).disabled = on; });
  $('#save').textContent = on && label ? label : 'Save';
}

// Re-encode as JPEG at most `maxSide` px on the longest side. Browsers apply the EXIF
// orientation when drawing, and the canvas output carries no EXIF (so no GPS location).
async function resizeImage(file, maxSide, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = el('canvas', {
      width: Math.round(img.naturalWidth * scale),
      height: Math.round(img.naturalHeight * scale),
    });
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('Could not process the photo.');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function uploadImage(path, blob) {
  const { ref, uploadBytes, getDownloadURL } = fb.st;
  const r = ref(fb.storage, path);
  await uploadBytes(r, blob, { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000, immutable' });
  return getDownloadURL(r);
}

async function refreshBag(id) {
  const snap = await fb.fs.getDoc(fb.fs.doc(fb.db, 'bags', id));
  const fresh = { id, ...snap.data() };
  const i = state.bags.findIndex(b => b.id === id);
  if (i >= 0) state.bags[i] = fresh; else state.bags.unshift(fresh);
  return fresh;
}

async function save(goToNext) {
  if (state.busy) return;
  const brand = $('#f-brand').value.trim();
  if (!brand) { flash('Brand is required.', true); $('#f-brand').focus(); return; }

  const { doc, collection, setDoc, updateDoc, serverTimestamp } = fb.fs;
  const isNew = !state.current;
  const ref = isNew ? doc(collection(fb.db, 'bags')) : doc(fb.db, 'bags', state.current.id);
  let madeIn = $('#f-made-in').value;
  const data = {
    brand,
    flavor: $('#f-flavor').value.trim(),
    notes: $('#f-notes').value.trim(),
    made_in: madeIn,
    originality: getRating('originality'),
    curb_appeal: getRating('curb_appeal'),
    updatedAt: serverTimestamp(),
  };

  setBusy(true, 'Saving…');
  try {
    if (madeIn === NEW_PLACE) {
      madeIn = await saveNewPlace();
      data.made_in = madeIn;
    }
    let oldPaths = [];
    if (state.photo) {
      setBusy(true, 'Uploading photo…');
      const stamp = Date.now();
      const photoPath = `bags/${ref.id}-${stamp}.jpg`;
      const thumbPath = `thumbs/${ref.id}-${stamp}.jpg`;
      const [photo, thumb] = await Promise.all([
        resizeImage(state.photo, PHOTO_MAX, 0.85),
        resizeImage(state.photo, THUMB_MAX, 0.78),
      ]);
      const [photoUrl, thumbUrl] = await Promise.all([uploadImage(photoPath, photo), uploadImage(thumbPath, thumb)]);
      Object.assign(data, { photoUrl, thumbUrl, photoPath, thumbPath });
      if (!isNew) oldPaths = [state.current.photoPath, state.current.thumbPath].filter(Boolean);
      setBusy(true, 'Saving…');
    }
    if (isNew) await setDoc(ref, { ...data, active: true, createdAt: serverTimestamp() });
    else await updateDoc(ref, data);
    // The replaced photo is no longer referenced; removing it is best-effort.
    oldPaths.forEach(p => fb.st.deleteObject(fb.st.ref(fb.storage, p)).catch(err => console.warn('Old photo not removed', p, err)));

    const saved = await refreshBag(ref.id);
    flash(isNew ? `Added ${saved.brand} ${saved.flavor}.` : 'Saved.');
    if (goToNext) {
      const next = state.bags.find(b => b.active && !isRated(b) && b.id !== saved.id);
      if (next) { location.hash = `#bag/${next.id}`; return; }
      flash('Saved. Every active bag is rated.');
    }
    location.hash = '#';
  } catch (err) {
    fail(err, 'Save');
  } finally {
    setBusy(false);
  }
}

async function setActive(active) {
  const bag = state.current;
  if (!bag || state.busy) return;
  if (!active && !confirm(`Delete "${bag.brand} ${bag.flavor}"?\n\nIt will be hidden from the site. You can restore it from the Deleted filter.`)) return;
  const { doc, updateDoc, serverTimestamp, deleteField } = fb.fs;
  setBusy(true);
  try {
    await updateDoc(doc(fb.db, 'bags', bag.id), {
      active,
      deletedAt: active ? deleteField() : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await refreshBag(bag.id);
    flash(active ? `Restored ${bag.brand} ${bag.flavor}.` : `Deleted ${bag.brand} ${bag.flavor}.`);
    location.hash = '#';
  } catch (err) {
    fail(err, active ? 'Restore' : 'Delete');
  } finally {
    setBusy(false);
  }
}

// ---------- routing ----------

function route() {
  if (!fb || !fb.isAdmin) return;
  const hash = location.hash.slice(1);
  if (hash === 'new') return openEditor(null);
  if (hash.startsWith('bag/')) {
    const bag = state.bags.find(b => b.id === hash.slice(4));
    if (bag) return openEditor(bag);
    flash('That bag was not found.', true);
  }
  state.current = null;
  renderList();
  show('list');
}

// ---------- auth & startup ----------

async function onUser(user) {
  $('#account').hidden = !user;
  fb.isAdmin = false;
  if (!user) { show('signin'); return; }
  $('#account-email').textContent = user.email;
  const token = await user.getIdTokenResult(true);
  if (token.claims.admin !== true) {
    show('denied');
    return;
  }
  fb.isAdmin = true;
  show('loading');
  try {
    await Promise.all([loadBags(), loadOrigins()]);
  } catch (err) {
    fail(err, 'Loading bags');
    return;
  }
  route();
}

async function start() {
  if (!isConfigured) { show('setup'); return; }
  const [{ initializeApp }, auth, fs, st] = await Promise.all([
    import(`${SDK_URL}/firebase-app.js`),
    import(`${SDK_URL}/firebase-auth.js`),
    import(`${SDK_URL}/firebase-firestore.js`),
    import(`${SDK_URL}/firebase-storage.js`),
  ]);
  const app = initializeApp(appConfig);
  fb = { auth, fs, st, authInstance: auth.getAuth(app), db: fs.getFirestore(app), storage: st.getStorage(app), isAdmin: false };
  if (useEmulators) {
    auth.connectAuthEmulator(fb.authInstance, 'http://127.0.0.1:9099', { disableWarnings: true });
    fs.connectFirestoreEmulator(fb.db, '127.0.0.1', 8080);
    st.connectStorageEmulator(fb.storage, '127.0.0.1', 9199);
  }

  $('#sign-in').addEventListener('click', async () => {
    try {
      await auth.signInWithPopup(fb.authInstance, new auth.GoogleAuthProvider());
    } catch (err) {
      if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') fail(err, 'Sign-in');
    }
  });
  $('#sign-out').addEventListener('click', () => auth.signOut(fb.authInstance));

  $('#search').addEventListener('input', renderList);
  $('#filter').addEventListener('change', renderList);
  $('#f-brand').addEventListener('input', renderMadeIn);
  $('#f-made-in').addEventListener('change', () => {
    $('#new-place').hidden = $('#f-made-in').value !== NEW_PLACE;
    renderMadeIn();
  });
  $('#apply-brand-default').addEventListener('click', () => {
    const key = brandDefaultKey($('#f-brand').value.trim());
    if (!key) return;
    $('#f-made-in').value = key;
    renderMadeIn();
  });
  $('#np-lookup').addEventListener('click', lookupPlace);
  ['#photo-camera', '#photo-gallery'].forEach(sel => $(sel).addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    state.photo = file;
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = URL.createObjectURL(file);
    setPreview(state.previewUrl);
  }));
  document.querySelectorAll('.rating').forEach(row => {
    const field = row.dataset.field;
    const input = row.querySelector('input');
    ['input', 'change'].forEach(type => input.addEventListener(type, () => setRating(field, Number(input.value))));
    row.querySelector('.rating-clear').addEventListener('click', () => setRating(field, null));
  });
  $('#bag-form').addEventListener('submit', e => { e.preventDefault(); save(false); });
  $('#save-next').addEventListener('click', () => save(true));
  $('#delete').addEventListener('click', () => setActive(false));
  $('#restore').addEventListener('click', () => setActive(true));
  window.addEventListener('hashchange', route);

  auth.onAuthStateChanged(fb.authInstance, user => {
    onUser(user).catch(err => fail(err, 'Sign-in check'));
  });
}

start().catch(err => fail(err, 'Starting the admin'));
