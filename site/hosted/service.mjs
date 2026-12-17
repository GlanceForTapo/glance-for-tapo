import {createHash} from 'node:crypto';
import signing from '../../server/signing.cjs';
import {MAX_CAMERAS} from './limits.mjs';

const permitted = new Set(['login','getEmailVC4TerminalMFA','checkMFACodeAndLogin']
  .map(method => '/api/v2/account/' + method)
  .concat('/api/v2/common/getAppServiceUrl','/api/v2/common/getDeviceList'));
const actions = new Set(['acquire','release','renew','application-signature']);
const json = (value,status=200) => Response.json(value, {status,headers:{'Cache-Control':'no-store'}});
const bad = () => json({error:'Invalid request.'},400);
export const schema = [
  'CREATE TABLE IF NOT EXISTS glance_limits(id TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS glance_slots(id TEXT PRIMARY KEY, browser_group TEXT NOT NULL, expires INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS glance_slots_owner ON glance_slots(browser_group, expires)',
];
const initialized = new WeakMap();
async function initialize(db) {
  if (!initialized.has(db)) initialized.set(db, db.batch(schema.map(sql => db.prepare(sql)))
    .catch(error => { initialized.delete(db); throw error; }));
  await initialized.get(db);
}
async function read(request) {
  let size = 0;
  const bytes = new Uint8Array(1024);
  for await (const part of request.body) {
    if (size + part.length > bytes.length) throw Error();
    bytes.set(part,size);
    size += part.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0,size)));
}
export async function hosted(request,env,ctx,now=Date.now) {
  const url = new URL(request.url), key = url.pathname.slice('/app/'.length);
  if (!actions.has(key)) return json({error:'Reload Glance to use the private viewer.'},410);
  if (url.search || request.method !== 'POST' || request.headers.get('origin') !== url.origin ||
      request.headers.get('x-perch') !== '1' || request.headers.get('sec-fetch-site') === 'cross-site' ||
      request.headers.get('content-type') !== 'application/json') return json({},403);
  let input;
  try { input = await read(request); } catch { return bad(); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad();
  const count = Object.keys(input).length;
  if (key === 'application-signature') {
    const {path,digest} = input;
    if (count !== 2 || !permitted.has(path) || typeof digest !== 'string' ||
        !/^[A-Za-z0-9+/]{21}[AQgw]==$/.test(digest)) return bad();
    if (!process.env.TAPO_ACCESS_KEY || !process.env.TAPO_SIGNING_SECRET)
      return json({error:'The server operator must configure client credentials.'},503);
    // Cap authentication operations separately from media lookups. Retain
    // only a time-bucketed hash, never a request body or raw IP address.
    if (path.startsWith('/api/v2/account/')) {
      if (!env.DB) return json({},503);
      await initialize(env.DB);
      const minute = Math.floor(now()/60000);
      const fingerprint = createHash('sha256')
        .update([minute,path,request.headers.get('cf-connecting-ip') || 'local'].join('|')).digest('hex');
      const limit = await env.DB.prepare(`INSERT INTO glance_limits(id,count,expires) VALUES(?,1,?)
        ON CONFLICT(id) DO UPDATE SET count=count+1 RETURNING count`)
        .bind(fingerprint,(minute+2)*60000).first();
      if (!limit || limit.count>6) return json({error:'Please wait a minute before trying again.'},429);
      if (Math.random()<0.05) ctx.waitUntil(env.DB.prepare('DELETE FROM glance_limits WHERE expires<=?').bind(now()).run());
    }
    return json({authorization:signing.signDigest(path,digest)['X-Authorization']});
  }
  const db = env.DB;
  if (!db) return json({error:'Service unavailable.'},503);
  await initialize(db);
  const {group,lease} = input;
  const at = now();
  if (count !== 2 || ![group,lease].every(x => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x))) return bad();
  if (key === 'release') {
    await db.prepare('DELETE FROM glance_slots WHERE id=? AND browser_group=?')
      .bind(lease,group).run();
    return json({ok:true});
  }
  if (key === 'acquire') {
    if (Math.random() < 0.05) ctx.waitUntil(db.prepare('DELETE FROM glance_slots WHERE expires<=?').bind(at).run());
    const slot = await db.prepare(`INSERT OR IGNORE INTO glance_slots(id,browser_group,expires)
      SELECT ?,?,? WHERE (SELECT count(*) FROM glance_slots WHERE expires>? AND browser_group=?)<? RETURNING id`)
      .bind(lease,group,at+45000,at,group,MAX_CAMERAS).first();
    return slot ? json({ok:true}) : json({error:'Stream limit reached.'},429);
  }
  const slot = await db.prepare('UPDATE glance_slots SET expires=? WHERE id=? AND browser_group=? AND expires>? RETURNING id')
    .bind(at+45000,lease,group,at).first();
  return json({ok:!!slot},slot ? 200 : 409);
}
