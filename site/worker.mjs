import { resources, bytes } from './dist/compiled.mjs';
import { hosted } from './hosted/service.mjs';
import { tunnel } from './hosted/tunnel.mjs';

const privacy = `Glance for Tapo • Self-hosted viewer

Sign in only on a deployment you trust. Your browser establishes TLS with
TP-Link through a WebSocket relay. The Worker supplies the JavaScript and sees
connection metadata, randomized signing digests and random stream identifiers.
Your browser processes the password and email code, verifies TP-Link and
decrypts the video. The viewer keeps session tokens and camera details in
IndexedDB. Verification expires in 10 minutes and sessions expire in 12 hours.
The browser removes expired session data on next use.

Cloudflare Access may pass identity information and cookies to the Worker.
Signing out clears only this browser’s Glance session. It does not end your
Access session or revoke your TP-Link token. On shared devices, use separate
browser profiles because people using the same profile share site storage.

To limit sign-in attempts, the Worker stores counts in Cloudflare D1 under
a hash of your IP address, request path and minute. These records expire
within two minutes. D1 also stores random group and stream IDs for leases
that expire after 45 seconds unless renewed. Expired rows can remain in D1
until a later request triggers cleanup.

Snapshots and recordings stay in this browser until you delete them or clear
site data. Glance is independent of TP-Link and uses undocumented services.

Third-party notices are available at /THIRD-PARTY-NOTICES.txt and /Geist-LICENSE.txt.`;

const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex,nofollow',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
};
const empty = status => new Response(null, { status, headers });

export default {
  async fetch(request, env, ctx) {
    try {
      const { pathname: path, origin } = new URL(request.url);
      const read = request.method === 'GET' || request.method === 'HEAD';
      if (read && (path === '/' || path === '/app')) return Response.redirect(origin + '/app/', 302);
      if (read && path === '/privacy/') return new Response(request.method === 'HEAD' ? null : privacy, {
        headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
      });
      if (path.startsWith('/app/relay/')) return await tunnel(request);
      if (Object.hasOwn(resources, path)) {
        if (!read) return empty(405);
        const asset = resources[path];
        return new Response(request.method === 'HEAD' ? null : asset.binary ? bytes(asset.body) : asset.body, {
          headers: {
            ...headers,
            'Content-Type': asset.type,
            'Content-Security-Policy': headers['Content-Security-Policy'].replace("connect-src 'self'", "connect-src 'self' " + origin.replace(/^http/, 'ws')),
            'Permissions-Policy': `camera=(), microphone=(${path === '/app/' ? 'self' : ''}), geolocation=(), payment=(), picture-in-picture=(self)`,
          },
        });
      }
      if (!path.startsWith('/app/')) return empty(404);
      return await hosted(request, env, ctx);
    } catch {
      return empty(500);
    }
  },
};
