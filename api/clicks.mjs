/*
 * The number of clicks to Google Play, for the whole site: POST adds one (assets/js/play-clicks.js), GET reads it (/c/).
 * Only a total is stored, nothing about the visitor. The number lives in an Upstash Redis database, whose
 * variables are added to the Vercel project when the database is connected to it.
 */
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = 'play-clicks';

const HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

async function redis(...command) {
    if (!URL_ || !TOKEN) throw new Error('No Redis database is connected to the Vercel project');
    const res = await fetch(URL_, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(command),
    });
    if (!res.ok) throw new Error(`Redis ${command[0]}: HTTP ${res.status}`);
    return (await res.json()).result;
}

async function reply(command) {
    try {
        return Response.json({ clicks: Number(await redis(...command)) }, { headers: HEADERS });
    } catch (err) {
        console.error(err);
        return Response.json({ error: 'unavailable' }, { status: 503, headers: HEADERS });
    }
}

export function GET() {
    return reply(['GET', KEY]);
}

export function POST(request) {
    // Browsers say where a request comes from (except old ones, let through): other sites can't add clicks.
    const from = request.headers.get('sec-fetch-site');
    if (from && from !== 'same-origin') return new Response(null, { status: 403, headers: HEADERS });
    return reply(['INCR', KEY]);
}
