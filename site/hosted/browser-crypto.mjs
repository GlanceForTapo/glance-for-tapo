import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
export {Buffer};
export const randomUUID = () => crypto.randomUUID();
export const randomBytes = n => crypto.getRandomValues(Buffer.alloc(n));
export const isUtf8 = b => {
  try { new TextDecoder('utf-8', {fatal:true}).decode(b); return true; }
  catch { return false; }
};
export function createHmac(algorithm, key) {
  if (algorithm !== 'sha256') throw Error('Unexpected identifier algorithm');
  const state = hmac.create(sha256, Buffer.from(key));
  return {
    update(text) { state.update(Buffer.from(text)); return this; },
    digest(format) {
      return Buffer.from(state.digest()).toString(format === 'base64url' ? 'base64' : format)
        .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    },
  };
}
export const webcrypto = globalThis.crypto;
