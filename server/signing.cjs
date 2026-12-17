'use strict';
const crypto = require('node:crypto');
function headersFor(path, body, nonce = crypto.randomUUID().toUpperCase()) {
  const contentMD5 = crypto.createHash('md5').update(body).digest('base64');
  return signDigest(path, contentMD5, nonce);
}

function signDigest(path, contentMD5, nonce = crypto.randomUUID().toUpperCase()) {
  const { TAPO_ACCESS_KEY: access, TAPO_SIGNING_SECRET: secret } = process.env;
  if (!access || !secret) throw Error('Missing TP-Link client credentials.');
  const signature = crypto
    .createHmac('sha1', secret)
    .update(`${contentMD5}\n9999999999\n${nonce}\n${path}`)
    .digest('hex');
  return {
    'Content-Type': 'application/json',
    'Content-MD5': contentMD5,
    'X-Authorization': `Timestamp=9999999999, Nonce=${nonce}, AccessKey=${access}, Signature=${signature}`,
  };
}

module.exports = { headersFor, signDigest, prepare: value => value };
