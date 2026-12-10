# Chip Bagger

A static site for Dan's potato chip bag collection ([@chip.bagger](https://www.instagram.com/chip.bagger/) on Instagram): every bag, a leaderboard for **originality** and **curb appeal**, and a **chip map** of where the bags come from. It runs on GitHub Pages as-is; a scheduled GitHub Action keeps a static, crawlable copy of the collection in the repo (see [Search engines](#search-engines)).

## Run locally

```sh
python3 -m http.server
# open http://localhost:8000
```

(Opening `index.html` straight from disk won't load the data; browsers block `fetch` on `file://`.)

## Deploy on GitHub Pages

Settings → Pages → Source: **Deploy from a branch** → Branch: `main`, folder `/ (root)`. The site appears at `https://chipbagger.fun/` (custom domain) and is also accessible at `https://dan-logan.github.io/chipbagger/`.

## Search engines

The live site builds the collection in the browser from Firestore, which crawlers that don't run JavaScript (and link previews) can't see. So `scripts/build-pages.mjs` writes a static copy from Firestore:

| Output | What it is |
| --- | --- |
| `bags/<slug>/index.html` | One page per active bag: photo, origin, scores, other bags of the brand, its own title, description and link preview. |
| `bags/index.html`, `leaderboard/index.html`, `map/index.html` | Every bag by brand, the rankings, and the places with their bags. Linked from the footer. |
| `index.html` | Only the `<!-- build:… -->` regions (stats, grid, leaderboards, places) are filled in; `js/app.js` replaces them with live data. Edit everything else by hand as usual. |
| `data/bag-pages.json` | Bag id → page slug. The live site uses it to make each bag a real link (a plain click still opens the dialog). A bag keeps its slug even if renamed. |
| `sitemap.xml` | Every page above. `robots.txt` (hand-written) points to it and keeps crawlers out of `/admin/`. |

It reads only public data (active bags and places) through Firestore's REST API with the web config in `js/firebase-config.js`, so it needs no key and no `npm install`. Pages of deleted bags are removed. Run it locally with `node scripts/build-pages.mjs` (Node 20+).

`.github/workflows/build-pages.yml` runs it every day at 10:23 UTC, on each push to `main`, and on demand (Actions → **Build static pages** → **Run workflow**, e.g. right after adding bags), and commits any changes to `main`; GitHub Pages then publishes them as usual. The shared logic (scores, rankings, origins, places) lives in `js/core.js`, used by both the site and the build.

After the first deploy, submitting `https://chipbagger.fun/sitemap.xml` in [Bing Webmaster Tools](https://www.bing.com/webmasters) and [Google Search Console](https://search.google.com/search-console) speeds up indexing; other crawlers find it through `robots.txt`.

## Bag Man

`bagman/` is a retro maze game (linked as **Bag Man** in the site's nav): the logo chomps chips while bags from the collection chase it. It works with swipes, the on-screen pad, arrow keys, or tilting the phone.

| File | What it holds |
| --- | --- |
| `bagman/index.html` | The whole game. |
| `bagman/bags.jpg`, `bagman/bags.js` | Sprite sheet of every bag and their names, built from `data/bags.csv` and `images/thumbs`. |
| `scripts/bagman-sprites.py` | Rebuilds those two files (`pip install Pillow`, then `python3 scripts/bagman-sprites.py`). Run it after adding bags to the CSV. |

## Data

Bags live in Firebase: **Firestore** (one document per bag in the `bags` collection) and **Storage** (photos in `bags/`, thumbnails in `thumbs/`). The public site reads only bags with `active == true`; deleting a bag in the admin just sets `active` to false, and it can be restored.

Until `js/firebase-config.js` is filled in, the site falls back to `data/bags.csv` and `images/`. Those stay in the repo as a backup until the migration is confirmed.

| File | What it holds |
| --- | --- |
| `js/firebase-config.js` | Firebase web app settings (public by design; the rules control access). |
| `firestore.rules`, `storage.rules` | Who can read and write. Anyone can read active bags and photos; only accounts with the `admin` claim can see deleted bags or change anything. Hard deletes are refused. |
| `admin/` | The admin page at `/admin/` (not linked from the site, marked `noindex`). |
| `scripts/` | `migrate.mjs` (one-time import of the CSV and photos), `grant-admin.mjs` (gives an account admin access) and `rename-originality.mjs` (one-time rename of the old `collectability` score to `originality`; run it before publishing the matching `firestore.rules`). |
| `data/origins.json` | Map locations (`places`) and which place each brand maps to (`brands`). `byNote` switches a brand's place when a bag's notes mention a word, e.g. Lay's bags marked "China" or "Taiwan". |
| `data/bags.csv`, `images/` | The pre-Firebase data. Only used while Firebase isn't configured. |

### Admin

Open `https://chipbagger.fun/admin/` and sign in with Google. From there you can add a bag (take or choose a photo; the phone shrinks it, makes the thumbnail and drops the photo's EXIF/GPS data before uploading), edit any bag, rate it (1–10 sliders; **Save & next** jumps to the next unrated bag), and delete or restore it (the **Deleted** filter lists deleted bags).

The admin is an installable app (PWA). On the phone, open `/admin/` in Chrome and choose **Install app** / **Add to Home screen**; it then launches full-screen from its own icon. Files: `admin/manifest.webmanifest`, `admin/sw.js`, `admin/icon-*.png`.

### Firebase setup (one time)

1. **Create the project.** [Firebase console](https://console.firebase.google.com/) → Add project → `chipbagger`. Enable Google Analytics if you want visitor stats; `js/analytics.js` sends them on the public site only (not locally or from `/admin`).
2. **Upgrade to Blaze** (Storage requires it). Then in Google Cloud Billing → Budgets & alerts, add a budget of $1 so you get an email if it ever costs anything.
3. **Authentication** → Get started → Sign-in method → enable **Google**. Under Settings → Authorized domains, add `chipbagger.fun` and `dan-logan.github.io`.
4. **Firestore Database** → Create database → production mode → pick a US location.
5. **Storage** → Get started → production mode, same location.
6. **Rules.** Paste `firestore.rules` into Firestore → Rules and `storage.rules` into Storage → Rules, and publish both. (Or, with the Firebase CLI: `firebase deploy --only firestore:rules,storage --project <project-id>`.)
7. **Web app config.** Project settings → General → Your apps → add a Web app (no hosting). Copy `apiKey`, `authDomain`, `projectId`, `storageBucket`, `appId` and `measurementId` (click **Config** to see it) into `js/firebase-config.js` and commit.
8. **Service-account key** (for the scripts, on your computer only). Project settings → Service accounts → Generate new private key. Keep the file outside the repo, and never commit it.
9. **Import the existing bags** (needs Node 20+):
   ```sh
   cd scripts
   npm install
   export GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json
   node migrate.mjs --dry-run   # check the list
   node migrate.mjs             # copies 170 bags and their photos; safe to re-run
   ```
10. **Make yourself admin.** Sign in once at `/admin/` (it will say "No access"), then run `node grant-admin.mjs you@gmail.com` and reload the page. The admin page deliberately shows no setup hints to anyone without access.

After that, check the public site shows every bag. Once you're happy, `data/bags.csv` and `images/bags`, `images/thumbs` can be removed from the repo.

### Testing locally with the emulators

```sh
npm install -g firebase-tools
firebase emulators:start --project demo-chipbagger      # needs Java
# in another terminal:
cd scripts && FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:9199 \
  FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 GCLOUD_PROJECT=demo-chipbagger \
  node migrate.mjs --bucket demo-chipbagger.appspot.com
python3 -m http.server   # from the repo root
```

Then open `http://localhost:8000/?emulators` and `http://localhost:8000/admin/?emulators`. Grant admin with the same environment variables and `node grant-admin.mjs <emulator account email>`.

### Origins

A bag's location comes from its **Made in** setting (a key from `places` in `origins.json`) if set, otherwise from its brand. The brand locations are each company's home base or main plant, not necessarily the exact plant printed on every bag. Brands with no entry show up under "Origin unknown" on the map page.

## Photo relay on Cloudflare

Some ad blockers (Proton VPN's NetShield, for one) block `firebasestorage.googleapis.com`, which leaves every photo as a potato. The site therefore asks for photos at `https://img.chipbagger.fun/<folder>/<file>` first, a Cloudflare Worker (`cloudflare/image-proxy.js`) that fetches them from Firebase Storage, and falls back to the Firebase URL if that fails. The main site stays on GitHub Pages; only the `img` subdomain goes through Cloudflare. Cost: free up to 100,000 photo requests a day (Workers Free plan); past that, requests fail until 00:00 UTC unless the account is on Workers Paid ($5/month).

One-time setup:

1. **Add the domain to Cloudflare.** Create a free account → **Add a domain** → `chipbagger.fun` → Free plan. Cloudflare imports the current DNS records: compare them with GoDaddy's DNS page and add anything missing (MX/TXT for email especially). Set **every** imported record to **DNS only** (grey cloud), so GitHub Pages keeps serving the site and its certificate exactly as before.
2. **Switch nameservers at GoDaddy.** If DNSSEC is on in GoDaddy, turn it off first. Then Domain → **Nameservers** → **Change nameservers** → "I'll use my own nameservers" → enter the two Cloudflare gives you. Cloudflare emails when the domain is active (minutes to a few hours). The domain stays registered at GoDaddy.
3. **Create the Worker.** Cloudflare dashboard → **Workers & Pages** → **Create application** → **Start with Hello World!** (a Worker, not Pages; don't import the repository), name it `chipbagger-images`, **Deploy**. Then **Edit code**, replace everything with `cloudflare/image-proxy.js`, **Deploy**.
4. **Give it the subdomain.** The Worker → **Settings** → **Domains & Routes** → **Add** → **Custom domain** → `img.chipbagger.fun`. Cloudflare creates the DNS record and certificate.
5. **Check:** <https://img.chipbagger.fun/thumbs/365-whole-foods-market-rippled-sea-salt.jpg> shows a photo.
6. **Turn DNSSEC back on (if it was on at GoDaddy, or you want it).** Any time after Cloudflare says the domain is active; it doesn't depend on the Worker. Cloudflare → the domain → **DNS** → **Settings** → **Enable DNSSEC**. It shows a DS record (key tag, algorithm, digest type, digest). In GoDaddy → the domain → **DNS** → **DNSSEC** → add a DS record with those exact values. Cloudflare marks DNSSEC active once it sees it (usually within a day). Never leave a DS record at GoDaddy that Cloudflare didn't give you: a mismatched one makes the whole domain stop resolving.

Until this is done the site simply loads photos straight from Firebase as before. If `storageBucket` in `js/firebase-config.js` ever changes, update `BUCKET` in the Worker and redeploy it. Uploading from /admin still talks to Firebase directly, so turn such blockers off while using it.

## Credits

Colors and logo (`images/brand/logo.svg`, and `images/brand/og-image.png` for link previews) follow the @chip.bagger Instagram logo: navy `#334788`, orange `#f4a641`. They're set as variables at the top of `css/style.css`.

Map: [Leaflet](https://leafletjs.com/) (vendored in `vendor/leaflet`, BSD-2-Clause). The map uses no tile server and no API key: country and US state outlines are bundled in `vendor/geo` (from [world-atlas](https://github.com/topojson/world-atlas) and [us-atlas](https://github.com/topojson/us-atlas), Natural Earth / US Census data, ISC license) and drawn with [topojson-client](https://github.com/topojson/topojson-client) (ISC).
