// Google API access for the SEO scripts, with no dependency: the service account signs its own token
// request (OAuth 2.0 JWT bearer flow). The key file is a Google Cloud service account key (see seo/README.md).
import crypto from 'crypto';
import fs from 'fs';

export const SCOPE_READONLY = 'https://www.googleapis.com/auth/webmasters.readonly';
export const SCOPE_FULL = 'https://www.googleapis.com/auth/webmasters';

export async function googleToken(keyFile, scope) {
    const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    const now = Math.floor(Date.now() / 1000);
    const encode = (json) => Buffer.from(JSON.stringify(json)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
        iss: key.client_email,
        scope,
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
    })}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url');
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`token request failed (${res.status}): ${json.error_description || json.error}`);
    return json.access_token;
}
