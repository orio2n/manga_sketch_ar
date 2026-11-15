// Tells search engines about the new and changed pages of the live site, after a deploy.
// 1. Reads the live sitemap and keeps the URLs whose <lastmod> changed since they were last submitted, for each
//    engine apart (seo/data/submitted.json), so a failed step is retried on the next run.
// 2. IndexNow (Bing, Yandex, Seznam, Naver...): submits those URLs. Needs /<INDEXNOW_KEY>.txt to be deployed.
// 3. Google: resubmits the sitemap through the Search Console API, so Google re-reads it soon. Google has no
//    "index this page" API for ordinary pages (the Indexing API is only for job postings and livestreams).
// 4. Google: inspects the pages not yet known as indexed (URL Inspection API) and lists those still missing,
//    to "Request indexing" by hand in Search Console if they stay out for long.
// Steps 3-4 need the service account key (see seo/README.md) and are skipped without it.
// Usage: npm run seo:submit [-- --dry-run] [--all] [--no-inspect] [--inspect-limit 100]
// Env: GSC_KEY_FILE, GSC_SITE_URL. Run by .github/workflows/seo-submit.yml after each production deploy.
import fs from 'fs';
import path from 'path';
import { DATA_DIR, GSC_KEY_FILE, GSC_SITE_URL, INDEXNOW_KEY, SITE_URL } from './config.mjs';
import { googleToken, SCOPE_FULL } from './lib/google.mjs';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const ALL = args.includes('--all');
const INSPECT = !args.includes('--no-inspect');
const limitArg = args.indexOf('--inspect-limit');
const INSPECT_LIMIT = limitArg > -1 ? Number(args[limitArg + 1]) : 100; // the API allows 2000 a day per property
const STATE_FILE = path.join(DATA_DIR, 'submitted.json');
const SITEMAP_URL = `${SITE_URL}/sitemap.xml`;
const HOST = new URL(SITE_URL).host;

const errors = [];
const fail = (step, err) => {
    errors.push(step);
    console.error(`❌ ${step}: ${err.message || err}`);
};

// --- Live sitemap vs last run ---
async function liveSitemap() {
    const res = await fetch(SITEMAP_URL, { headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) throw new Error(`${SITEMAP_URL} answered ${res.status}`);
    const xml = await res.text();
    return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, body]) => ({
        loc: body.match(/<loc>(.*?)<\/loc>/)?.[1].trim(),
        lastmod: body.match(/<lastmod>(.*?)<\/lastmod>/)?.[1].trim() || '',
    })).filter((u) => u.loc);
}

const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : { urls: {} };
const entries = await liveSitemap();
// Per engine: the lastmod each URL had when that engine last got it.
const changedFor = (field) => entries.filter((u) => ALL || state.urls[u.loc]?.[field] !== u.lastmod);
const forIndexNow = changedFor('indexNowLastmod');
const forGoogle = changedFor('sitemapLastmod');
const changed = entries.filter((u) => forIndexNow.includes(u) || forGoogle.includes(u));
console.log(`🗺️  ${entries.length} URLs in the live sitemap, ${changed.length} new or changed${ALL ? ' (--all)' : ''}.`);
for (const u of changed) console.log(`   ${state.urls[u.loc] ? '~' : '+'} ${u.loc}`);
const now = new Date().toISOString();

// --- IndexNow ---
async function indexNow(urls) {
    const keyLocation = `${SITE_URL}/${INDEXNOW_KEY}.txt`;
    const keyRes = await fetch(keyLocation);
    if (!keyRes.ok || (await keyRes.text()).trim() !== INDEXNOW_KEY) {
        throw new Error(`${keyLocation} is not live yet: deploy it before submitting`);
    }
    const res = await fetch('https://api.indexnow.org/indexnow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ host: HOST, key: INDEXNOW_KEY, keyLocation, urlList: urls }),
    });
    // 200: received. 202: received, key still being checked. 4xx: bad key, URLs of another host, too many requests.
    if (res.status !== 200 && res.status !== 202) throw new Error(`IndexNow answered ${res.status} ${await res.text()}`);
    console.log(`✅ IndexNow: ${urls.length} URLs submitted (${res.status}).`);
}

// --- Search Console ---
async function submitSitemap(token) {
    const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(GSC_SITE_URL)}/sitemaps/${encodeURIComponent(SITEMAP_URL)}`;
    const res = await fetch(endpoint, { method: 'PUT', headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(`${res.status} ${json.error?.message || ''}. Is the service account a *Full* user of ${GSC_SITE_URL}?`);
    }
    console.log(`✅ Google: sitemap resubmitted to Search Console.`);
}

async function inspect(token, url) {
    const res = await fetch('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspectionUrl: url, siteUrl: GSC_SITE_URL, languageCode: 'en' }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${json.error?.message || ''}`);
    const r = json.inspectionResult?.indexStatusResult || {};
    return { verdict: r.verdict || 'VERDICT_UNSPECIFIED', coverageState: r.coverageState || '', lastCrawlTime: r.lastCrawlTime || null };
}

if (DRY_RUN) {
    console.log('🧪 --dry-run: nothing submitted, nothing saved.');
    process.exit(0);
}

if (forIndexNow.length) {
    try {
        await indexNow(forIndexNow.map((u) => u.loc));
        for (const u of forIndexNow) state.urls[u.loc] = { ...state.urls[u.loc], indexNowLastmod: u.lastmod, indexNowAt: now };
    } catch (err) {
        fail('IndexNow', err);
    }
}

if (!fs.existsSync(GSC_KEY_FILE)) {
    console.log(`⏭️  No Search Console key at ${path.relative(process.cwd(), GSC_KEY_FILE)}: Google steps skipped.`);
} else {
    let token;
    try {
        token = await googleToken(GSC_KEY_FILE, SCOPE_FULL);
    } catch (err) {
        fail('Google token', err);
    }
    if (token && forGoogle.length) {
        try {
            await submitSitemap(token);
            state.sitemapSubmittedAt = now;
            for (const u of forGoogle) state.urls[u.loc] = { ...state.urls[u.loc], sitemapLastmod: u.lastmod, sitemapAt: now };
        } catch (err) {
            fail('Search Console sitemap', err);
        }
    }
    if (token && INSPECT) {
        // Pages Google has not indexed yet, oldest check first; an indexed page is not checked again.
        const todo = entries
            .filter((u) => state.urls[u.loc]?.verdict !== 'PASS')
            .sort((a, b) => (state.urls[a.loc]?.inspectedAt || '').localeCompare(state.urls[b.loc]?.inspectedAt || ''))
            .slice(0, INSPECT_LIMIT);
        const missing = [];
        for (const u of todo) {
            try {
                const result = await inspect(token, u.loc);
                state.urls[u.loc] = { ...state.urls[u.loc], ...result, inspectedAt: new Date().toISOString() };
                if (result.verdict !== 'PASS') missing.push({ loc: u.loc, ...result });
            } catch (err) {
                fail(`URL inspection of ${u.loc}`, err);
                break;
            }
        }
        const indexed = entries.filter((u) => state.urls[u.loc]?.verdict === 'PASS').length;
        console.log(`🔎 Google index: ${indexed}/${entries.length} pages indexed (${todo.length} checked this run).`);
        for (const m of missing) {
            const crawled = m.lastCrawlTime ? `crawled ${m.lastCrawlTime.slice(0, 10)}` : 'never crawled';
            console.log(`   ✗ ${m.loc}: ${m.coverageState || m.verdict} (${crawled})`);
        }
    }
}

for (const loc of Object.keys(state.urls)) if (!entries.some((u) => u.loc === loc)) delete state.urls[loc];
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
if (errors.length) process.exit(1);
