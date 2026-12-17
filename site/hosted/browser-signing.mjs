import {md5} from '@noble/hashes/legacy.js';
import {Buffer} from 'buffer';

// The upstream app signature covers Content-MD5. Never send a deterministic
// digest of a password or MFA code to the signer. Add 128 fresh random bits
// of legal JSON whitespace inside the object, visible only inside TP-Link TLS.
export function prepare(body) {
  const random = crypto.getRandomValues(new Uint8Array(16));
  let padding = '';
  for (const byte of random) padding += byte.toString(2).padStart(8,'0').replaceAll('0',' ').replaceAll('1','\t');
  return '{' + padding + body.slice(1);
}

export async function headersFor(path, body) {
  const digest = Buffer.from(md5(new TextEncoder().encode(body))).toString('base64');
  const response = await fetch('/app/application-signature', {
    method:'POST', credentials:'same-origin', redirect:'error', cache:'no-store',
    headers:{'Content-Type':'application/json','X-Perch':'1'},
    body: JSON.stringify({path, digest}),
  });
  if (!response.ok) throw Error('Application signature unavailable');
  const {authorization} = await response.json();
  if (typeof authorization !== 'string' || !/^Timestamp=\d+, Nonce=[A-F0-9-]+, AccessKey=[\w-]+, Signature=[a-f0-9]{40}$/.test(authorization))
    throw Error('Invalid application signature');
  return {'Content-Type':'application/json', 'Content-MD5':digest, 'X-Authorization':authorization};
}
