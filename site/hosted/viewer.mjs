import cloudModule from '../../server/cloud.cjs';
import relayModule from '../../server/relay.cjs';
import controls from '../../server/controls.cjs';
import ptzModule from '../../server/cloudptz.cjs';
import { cloudRequest, browserSocket } from './transport.mjs';
import {browserStore} from './session.mjs';
import {siteCall} from './site-api.mjs';
import {MAX_CAMERAS} from './limits.mjs';
import {sha256} from '@noble/hashes/sha2.js';
import {Buffer} from 'node:buffer';

const TTL = 12 * 60 * 60 * 1000;
const token = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
const hash = text => Buffer.from(sha256(new TextEncoder().encode(text))).toString('hex');
const json = (body,status=200,headers={}) => Response.json(body,{status,headers});
function projection(data) {
  return { status: data.status, email: data.email || '', hint: data.hint || '', codeSent: data.codeSent,
    expiresAt: data.expires, expiresIn: Math.max(0, Math.floor((data.expires - Date.now()) / 1000)) };
}


// This dispatcher runs in the browser. Local requests use Response objects
// for compatibility with the viewer and never fall back to network fetch.
export function createViewer({makeCloud = options => cloudModule.createCloud(options),
  requestCloud = cloudRequest, connect = browserSocket, preview = relayModule.openPreview,
  now = Date.now, store = browserStore(now), site = siteCall, cameraSnapshot} = {}) {
  const playing = new Map();
  const stopAll = () => { for (const item of playing.values()) item.stop(); };
  let attempts = 0, minute = 0;
  function client(data, signal) {
    return makeCloud({ request: options => requestCloud({ ...options, signal }), terminalUUID: data.terminal, locale: 'en_US' });
  }
  const relayConnect = signal => host => connect(host, undefined, signal);
  async function inventory(data, cloud) {
    const cameras = await cloud.cameras(data.account);
    data.devices = Object.fromEntries(cameras.map(c => [c.id, { ...c, ...cloud.device(data.account, c.id) }]));
    const selected = (data.selected || []).filter(id => data.devices[id]);
    // A refresh can pick up cameras beyond a previous session limit. Keep
    // existing choices first and never reopen a deliberately disconnected feed.
    const skip = new Set([...selected, ...(data.disconnected || [])]);
    const added = cameras.filter(c => !skip.has(c.id));
    added.sort((a, b) => Number(a.online === false) - Number(b.online === false));
    data.selected = [...selected, ...added.map(c => c.id)].slice(0, MAX_CAMERAS);
    return cameras;
  }

  async function stream(request, data, cam) {
    const slot = {group:data.group,lease:token()};
    const acquired = await site('acquire',slot,request.signal);
    if (!acquired.ok) return acquired;
    let feed, controller, closed = false, resume, check, timeout;
    const upstream = new AbortController();
    let startup;
    const stop = () => {
      if (closed) return;
      closed = true; clearInterval(check); clearTimeout(timeout);
      clearTimeout(startup);
      feed?.stop();
      upstream.abort();
      resume?.();
      try { controller?.close(); } catch {}
      request.signal.removeEventListener('abort', stop);
      playing.delete(slot.lease);
      void site('release',slot).catch(() => {});
    };
    playing.set(slot.lease,{id:cam.id,stop,group:data.group});
    try {
      if (request.signal.aborted) { stop(); return json({error:'Request canceled.'},499); }
      request.signal.addEventListener('abort', stop, { once: true });
      // The browser can disappear mid-handshake. Bound the lease even when
      // no response body exists yet for the browser to cancel.
      startup = setTimeout(stop, 20000);
      const cloud = client(data, upstream.signal);
      // Start the relay immediately. Optional microphone discovery must not
      // hold up the first frame if the camera is slow to answer control calls.
      let audio = { codec: 'alaw', rate: 8000 };
      cloud.thing(data.account, cam.deviceId, 'getAudioConfig', { audio_config: { name: ['microphone'] } }).then(result => {
        const mic = result?.audio_config?.microphone;
        let rate = Number(mic?.sampling_rate) || 8; if (rate < 1000) rate *= 1000;
        audio = { codec: mic?.encode_type === 'G711ulaw' ? 'mulaw' : 'alaw', rate: [8000,16000,32000,48000].includes(rate) ? rate : 8000 };
      }).catch(() => {});
      const ticket = await cloud.relayTicket(data.account, cam);
      if (closed) return json({error:'Request canceled.'},499);
      const body = new ReadableStream({
        start(c) { controller = c; },
        pull() { resume?.(); resume = null; },
        cancel: stop,
      }, { highWaterMark: 1024 * 1024, size: chunk => chunk.length });
      feed = await preview({ ticket, connect: relayConnect(upstream.signal), write(chunk) {
        if (closed) return false;
        if (startup && chunk.length) { clearTimeout(startup); startup = null; }
        controller.enqueue(new Uint8Array(chunk));
        return controller.desiredSize > 0;
      }, onDrain(fn) { resume = fn; }, onClose: stop });
      if (closed) { feed.stop(); return json({error:'Camera connection closed.'},502); }
      check = setInterval(async () => {
        try {
          const session = await store.read();
          if (session?.group !== data.group || !session.selected.includes(cam.id)) return stop();
          const response = await site('renew',slot,upstream.signal);
          if (!response.ok) stop();
        } catch { stop(); }
      }, 15000);
      timeout = setTimeout(stop, Math.min(10 * 60 * 1000, data.expires - now()));
      return new Response(body, { headers: { 'Content-Type': 'video/mp2t', 'X-Glance-Transport': 'browser',
        'X-Glance-Audio': audio.codec, 'X-Glance-Audio-Rate': String(audio.rate) } });
    } catch { stop(); return json({ error: 'TP-Link could not open this camera. It may be offline or in privacy mode.' }, 502); }
  }

  async function local(key, options = {}) {
    const request = {signal:options.signal || new AbortController().signal,method:options.method || 'GET'};
    if (typeof key !== 'string' || key.includes('?') || !['GET','POST'].includes(request.method))
      return json({},405);
    const record = await store.read({includeIdle:true});
    const data = record?.status ? record : null;
    const input = options.body ? JSON.parse(options.body) : {};
    if (key.startsWith('media/') && request.method !== 'GET') return json({},405);
    if (!data) stopAll();
    if (key === 'signin/state') return json(data ? projection(data) : {status:'idle'});
    if (key === 'signin/logout' && request.method === 'POST') {
      await store.save(null,record?.revision ?? null);
      stopAll();
      return json({status:'idle'});
    }
    if (['signin/login', 'signin/code'].includes(key) && request.method === 'POST') {
      let result, next;
      if (key === 'signin/login') {
        const { email, password } = input;
        if (Object.keys(input).length !== 2 || typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          typeof password !== 'string' || !password.length || password.length > 128 || /[\x00-\x1f\x7f]/.test(password))
          return json({ error: 'Enter your TP-Link email and password.' }, 400);
        next = { terminal: crypto.randomUUID().toUpperCase(), email: email.trim(), expires: now() + 600000 };
        try { result = await client(next,request.signal).login({ email: next.email, password }); }
        catch { return json({ error: 'Could not reach TP-Link. Please try again.' }, 502); }
      } else {
        if (data?.status !== 'mfa' || !/^\d{6}$/.test(input.code || '') || Object.keys(input).length !== 1)
          return json({ error: 'Start sign-in again and enter the six-digit email code.' }, 400);
        next = { ...data };
        try { result = await client(next,request.signal).confirm({ email: next.email, code: input.code, processId: next.processId }); }
        catch { return json({ error: 'Could not verify the code with TP-Link.' }, 502); }
        if ((await store.read())?.revision !== data.revision) return json({ error: 'This sign-in expired.' }, 401);
      }
      if (!result?.ok) return json({ error: result?.message || 'TP-Link declined sign-in.' }, 401);
      next.status = result.status;
      if (result.status === 'mfa') Object.assign(next, { processId: result.processId, hint: result.hint, codeSent: result.codeSent });
      else {
        next.account = {...result.account}; delete next.account.refreshToken; next.group = token(); next.email = result.account.email || next.email; next.expires = now() + TTL;
        next.accountKey = hash('hosted:' + (result.account.accountId || next.email.trim().toLowerCase()));
        next.version = token().slice(0, 16); delete next.processId;
        try { await inventory(next, client(next,request.signal)); } catch { next.devices = {}; next.selected = []; }
      }
      request.signal.throwIfAborted();
      delete next.revision;
      await store.save(next,record?.revision ?? null);
      stopAll();
      return json(projection(next));
    }
    if (data?.status !== 'signedIn') return json({error:'Sign in to view your cameras.'},401);
    const media = key.match(/^media\/([\w-]{22})\/([\w-]{16})\/(stream|snapshot\.png)$/);
    if (media?.[3] === 'stream') {
      const bucket = Math.floor(now()/60000);
      if (minute !== bucket) { minute = bucket; attempts = 0; }
      if (++attempts > 180) return json({},429,{'Retry-After':String(60-Math.floor(now()/1000)%60)});
    }
    if (key === 'state' || key === 'compact-state') return json({
      cameraLimit: MAX_CAMERAS,
      hosted: true, admin: true, accountKey: data.accountKey, transport: 'cloud',
      cameras: data.selected.map(id => data.devices[id]).filter(Boolean).map(c => ({
        // The inventory's online flag is a cached cloud observation. It must not
        // disable the player: only an actual relay attempt can establish whether
        // this camera can play now, including after it comes back online.
        id: c.id, inventoryId: c.id, name: c.name, cloud: true, state: 'live', cloudOnline: c.online,
        message: '', version: data.version, stream: 1,
      })),
    });
    if (key === 'signin/cameras' && request.method === 'GET') {
      const cloud = client(data, request.signal);
      try { const cameras = await inventory(data, cloud); await store.save(data,data.revision); return json({ cameras }); }
      catch { return json({ error: 'Could not refresh your camera list.' }, 502); }
    }
    if (media && request.method === 'GET') {
      const cam = data.devices?.[media[1]];
      if (!cam || !data.selected?.includes(cam.id) || media[2] !== data.version) return json({ error: 'Camera unavailable.' }, 404);
      if (media[3] === 'snapshot.png') {
        if (!cameraSnapshot) return json({},404);
        try {
          const ticket = await client(data, request.signal).relayTicket(data.account, cam);
          const image = await cameraSnapshot({ ticket, preview, connect: relayConnect(request.signal), signal: request.signal });
          if ((await store.read())?.revision !== data.revision) return json({ error: 'Session expired.' }, 401);
          return new Response(image, { headers: { 'Content-Type': 'image/png' } });
        } catch { return json({ error: 'Current picture unavailable. Try refreshing.' }, 502); }
      }
      return stream(request,data,cam);
    }
    if (request.method !== 'POST') return json({ error: 'Not found.' }, 404);
    const cam = data.devices?.[input.id];
    if (['watch', 'remove'].includes(key)) {
      if (!cam) return json({ error: 'Refresh the camera list first.' }, 404);
      data.selected = data.selected.filter(x => x !== cam.id);
      if (key === 'watch') {
        if (data.selected.length >= MAX_CAMERAS) return json({ error: 'Close a camera first.' }, 409);
        data.selected.push(cam.id);
      }
      const disconnected = new Set(data.disconnected || []);
      if (key === 'remove') disconnected.add(cam.id);
      else disconnected.delete(cam.id);
      data.disconnected = [...disconnected];
      await store.save(data,data.revision);
      for (const item of playing.values()) {
        if (!data.selected.includes(item.id)) item.stop();
      }
      return json({ ok: true });
    }
    if (!cam || !data.selected.includes(cam.id)) return json({ error: 'Open a camera first.' }, 404);
    const auth = { ...data.account, ...cam };
    if (key === 'talk') {
      let pcm = Buffer.alloc(0);
      if (typeof input.pcm === 'string') pcm = Buffer.from(input.pcm, 'base64');
      if (!pcm.length || pcm.length % 2 || pcm.length > 8000 * 2 * 12) return json({ error: 'Record a message of up to 12 seconds.' }, 400);
      const active = () => [...playing.values()].some(item => item.group === data.group && item.id === cam.id);
      if (!(await active()))
        return json({ error: 'Keep the live picture open, then send the message again.' }, 409);
      const upstream = new AbortController();
      const cancel = () => upstream.abort();
      request.signal.addEventListener('abort', cancel, { once: true });
      const deadline = setTimeout(cancel, 35000);
      let speaker;
      try {
        request.signal.throwIfAborted();
        const ticket = await client(data, upstream.signal).relayTicket(data.account, cam);
        speaker = await preview({ ticket, connect: relayConnect(upstream.signal), speakerOnly: true });
        const session = await store.read();
        if (session?.group !== data.group || !session.selected.includes(cam.id) || !(await active()))
          return json({ error: 'The picture closed before the message was sent.' }, 409);
        upstream.signal.throwIfAborted();
        await speaker.say(pcm);
        return json({ ok: true });
      } catch (e) {
        const error = e.message === 'The camera speaker is already in use.' ? e.message : 'The camera did not play that message.';
        return json({ error }, 502);
      } finally {
        clearTimeout(deadline);
        request.signal.removeEventListener('abort', cancel);
        speaker?.stop();
        cancel();
      }
    }
    const cloud = client(data,request.signal);
    if (key === 'camera') {
      try { return json(await controls.cameraControl(cloud, auth, input)); }
      catch (e) { return json({ error: e.message || 'Camera control unavailable.' }, 502); }
    }
    if (key === 'ptz') {
      data.presets ??= {};
      const saved = {
        get: () => new Map(data.presets[cam.id] || []),
        set: (_, items) => { data.presets[cam.id] = [...items]; },
        delete: () => { delete data.presets[cam.id]; },
      };
      const result = await ptzModule.createCloudPTZ(cloud, saved)({ source:'cloud',state:'live',cloudAuth:auth },input.action,true);
      if (result.ok && (input.action === 'presets' || input.action?.kind === 'mark')) await store.save(data,data.revision);
      return json(result);
    }
    return json({ error: 'Not found.' }, 404);
  };

  return Object.assign(local,{stopAll});
}
