'use strict';
// TP-Link account and inventory requests run inside the browser.
const crypto = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const HOST = 'n-wap-gw.i.tplinkcloud.com';
const {headersFor, prepare} = require('./signing.cjs');
const APP_TYPE = 'TP-Link_Tapo_iOS';
const APP_VERSION = '3.23.105';
const ROOT = `-----BEGIN CERTIFICATE-----
MIICKTCCAdCgAwIBAgIUXZHoRKIvheKCxJL4s2rZ/alfEGMwCgYIKoZIzj0EAwMw
cjEeMBwGA1UEAwwVVFAtTGluayBDbG91ZCBSb290IENBMR0wGwYDVQQKDBRUUC1M
aW5rIFN5c3RlbXMgSW5jLjEPMA0GA1UEBwwGSXJ2aW5lMRMwEQYDVQQIDApDYWxp
Zm9ybmlhMQswCQYDVQQGEwJVUzAgFw0yNTAyMjUwMzQ3MTFaGA8yMDU1MDIxODAz
NDcxMVowcjEeMBwGA1UEAwwVVFAtTGluayBDbG91ZCBSb290IENBMR0wGwYDVQQK
DBRUUC1MaW5rIFN5c3RlbXMgSW5jLjEPMA0GA1UEBwwGSXJ2aW5lMRMwEQYDVQQI
DApDYWxpZm9ybmlhMQswCQYDVQQGEwJVUzBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABAHpyZzXk1E4VWyIB+9VMci2Sw5OdeQ+kyFc2/R/f/OiHt6hk4PfMcCKKgS6
hkVVYyVlobJNn052z+s9DJKJgfajQjBAMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0P
AQH/BAQDAgGGMB0GA1UdDgQWBBQLV0PTee1jvnJMcUCEtQgJSg/oyTAKBggqhkjO
PQQDAwNHADBEAiAURU4PvHXUrVViDF+rCky3RD9BeUpe91kYoNWe0oKVUwIgY0C5
MsDHbQrwLHs1I7+f2MvZDGBHhNjnl0n4MF9q0L0=
-----END CERTIFICATE-----
`;
const TRUST = [ROOT];

function localeTag() {
  const tag = Intl.DateTimeFormat().resolvedOptions().locale || 'en-US';
  const [language, region] = tag.replace('-', '_').split('_');
  return region ? `${language}_${region}` : `${language}_${language.toUpperCase()}`;
}

function codeOf(result) {
  if (!result || result.errorCode == null || result.errorCode === '') return '0';
  return String(result.errorCode);
}

function text(value, max) {
  if (typeof value !== 'string') return '';
  const clean = value.trim();
  if (!clean || clean.length > max || /[\u0000-\u001F<>]/.test(clean)) return '';
  return clean;
}

function serviceOrigin(value) {
  const host = serviceHost(value);
  return host ? 'https://' + host : '';
}

function accountFrom(result) {
  const token = text(result.token, 4096);
  if (!token) return null;
  // The Tapo app replaces appServerUrl with appServerUrlV2 when the reply includes it.
  const appServerUrl = serviceOrigin(result.appServerUrlV2) || serviceOrigin(result.appServerUrl);
  return {
    token,
    refreshToken: text(result.refreshToken, 4096),
    email: text(result.email, 254),
    username: text(result.username, 128),
    accountId: text(result.accountId, 64),
    appServerUrl,
    countryCode: text(result.countryCode, 8),
    nickname: text(result.nickname, 128),
  };
}

function codeWasSent(payload) {
  return !!payload && payload.error_code === 0 && codeOf(payload.result) === '0';
}

function read(payload) {
  if (!payload || payload.error_code !== 0 || !payload.result || typeof payload.result !== 'object') {
    return { ok: false, message: 'TP-Link did not accept the sign-in.' };
  }
  const result = payload.result;
  const code = codeOf(result);
  if (code === '-20677') {
    // The Tapo app reads this id with the key MFAProcessId.
    const processId = text(result.MFAProcessId, 256) || text(result.mfaProcessId, 256);
    if (!processId)
      return { ok: false, message: 'TP-Link asked for a verification code, but the sign-in did not start.' };
    return { ok: true, status: 'mfa', processId, hint: text(result.mfaEmail, 80) };
  }
  if (code !== '0') {
    if (code === '-20601') {
      const left = Number(result.remainAttempts);
      const message =
        left === 0
          ? 'Too many attempts. TP-Link has temporarily locked this sign-in.'
          : 'Incorrect email or password.';
      return { ok: false, code, message };
    }
    if (code === '-20602' || code === '-20661') {
      return { ok: false, code, message: 'Too many attempts. TP-Link has temporarily locked this sign-in.' };
    }
    if (code === '-20212') {
      return {
        ok: false,
        code,
        appServerUrl: result.appServerUrl,
        appServerUrlV2: result.appServerUrlV2,
        message: 'TP-Link declined the sign-in.',
      };
    }
    return {
      ok: false,
      code,
      message: /^-\d{4,6}$/.test(code)
        ? 'TP-Link declined the sign-in (' + code + ').'
        : 'TP-Link declined the sign-in.',
    };
  }
  const account = accountFrom(result);
  if (!account) return { ok: false, message: 'TP-Link accepted the sign-in without a session.' };
  return { ok: true, status: 'signedIn', account };
}

function serviceHost(value) {
  if (typeof value !== 'string' || value.length > 256) return '';
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443'))
      return '';
    if (host !== 'tplinkcloud.com' && !host.endsWith('.tplinkcloud.com')) return '';
    return host;
  } catch {
    return '';
  }
}

// The cloud normally sends Tapo aliases in Base64, but some devices return
// plain names. Only treat canonical encodings of valid UTF-8 as encoded.
function alias(value) {
  const raw = text(value, 384);
  const decoded = Buffer.from(raw, 'base64');
  const canonical = decoded.toString('base64');
  if ((canonical === raw || canonical.replace(/=+$/, '') === raw) && isUtf8(decoded)) {
    return decoded.toString('utf8');
  }
  return raw;
}

function cameraLabel(value, max, privateFields) {
  const name = text(value, max);
  if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) return '';
  if (/(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}|\b[0-9a-f]{12,}\b/i.test(name)) return '';
  if (/(?:\d{1,3}\.){3}\d{1,3}|::|(?:[0-9a-f]{1,4}:){3}/i.test(name)) return '';
  if (privateFields.some((field) => typeof field === 'string' && field && name.includes(field))) return '';
  return name;
}

function cameraList(devices, account, key) {
  const cameras = new Map();
  for (const device of devices) {
    const deviceId = text(device?.deviceId, 256);
    if (!deviceId || cameras.has(deviceId)) continue;
    const privateFields = [deviceId, account.token, account.refreshToken, device.deviceMac, device.ip];
    const type = text(device.deviceType, 64);
    const model = cameraLabel(device.deviceModel, 40, privateFields);
    const camera = type
      ? /(?:^|\.)(?:TAPO)?(?:IPCAMERA|CAMERA|DOORBELL)$/i.test(type)
      : /^(?:Tapo[ _-]?)?T?[CD]\d{3}/i.test(model);
    if (!camera) continue;
    const name =
      cameraLabel(alias(device.alias), 64, privateFields) ||
      cameraLabel(text(device.deviceName, 384), 64, privateFields) ||
      model ||
      'Tapo camera';
    const id = crypto
      .createHmac('sha256', key)
      .update(account.accountId || account.email || '')
      .update('\0')
      .update(deviceId)
      .digest('base64url')
      .slice(0, 22);
    const online = device.status === 1 ? true : device.status === 0 ? false : null;
    const deviceType = /(?:^|\.)(?:TAPO)?(?:IPCAMERA|CAMERA|DOORBELL)$/i.test(type) ? type : 'SMART.IPCAMERA';
    cameras.set(deviceId, { id, name, model, online, deviceId, deviceType });
  }
  return [...cameras.values()];
}

function httpsBase(value) {
  const host = serviceHost(value);
  if (!host) return null;
  const url = new URL(value);
  return { host, path: url.pathname.replace(/\/+$/, '') };
}

function deviceKey(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._~-]{1,160}$/.test(value) ? value : '';
}

function createCloud({ request, terminalUUID, locale = localeTag() } = {}) {
  let terminal = terminalUUID;
  let endpoint = HOST;
  let boundToken = '';
  const bound = new Map();
  const services = new Map();

  function deviceId() {
    if (!terminal) terminal = crypto.randomUUID().toUpperCase();
    return terminal;
  }
  function identityQuery(token) {
    return new URLSearchParams({
      token,
      appName: APP_TYPE,
      appVer: APP_VERSION,
      termID: deviceId(),
      locale,
      brand: 'TPLINK',
      netType: 'wifi',
      ospf: 'iOS 18.6',
      model: 'iPad',
      termName: 'iPad',
      termMeta: 'iPad14,1',
    });
  }
  function remember(token, full) {
    boundToken = token;
    bound.clear();
    for (const cam of full) {
      const deviceId = deviceKey(cam.deviceId);
      if (deviceId) bound.set(cam.id, { deviceId, deviceType: cam.deviceType, name: cam.name });
    }
  }
  async function post(method, params) {
    const path = '/api/v2/account/' + method;
    const body = prepare(JSON.stringify(params));
    const response = await request({ host: endpoint, path, headers: await headersFor(path, body), body });
    if (!response || response.status !== 200) throw Error('status');
    return response.json;
  }
  async function signed(account, path, payload, maxBytes = 65536) {
    const token = text(account?.token, 4096);
    const host = account?.appServerUrl ? serviceHost(account.appServerUrl) : endpoint;
    if (!token || !host) throw Error('No TP-Link session.');
    const body = prepare(JSON.stringify(payload));
    const response = await request({
      host,
      path: path + '?' + identityQuery(token),
      headers: await headersFor(path, body),
      body,
      maxBytes,
    });
    const data = response?.json;
    if (response?.status !== 200 || data?.error_code !== 0 || codeOf(data?.result) !== '0')
      throw Error('TP-Link did not accept the camera request.');
    return data;
  }
  async function serviceBase(account, serviceId) {
    const token = text(account?.token, 4096);
    const key = token + '\0' + serviceId;
    if (services.has(key)) return services.get(key);
    const data = await signed(account, '/api/v2/common/getAppServiceUrl', { serviceIds: [serviceId] });
    const base = httpsBase(data?.result?.serviceUrls?.[serviceId]);
    if (!base) throw Error('TP-Link did not provide a camera service.');
    services.set(key, base);
    return base;
  }
  return {
    device(account, id) {
      if (!account?.token || account.token !== boundToken || typeof id !== 'string') return null;
      const found = bound.get(id);
      return found ? { ...found } : null;
    },
    async relayTicket(account, device) {
      const id = deviceKey(device?.deviceId);
      const playerId = deviceId();
      if (!id || !playerId) throw Error('Choose a camera from your TP-Link account.');
      const base = await serviceBase(account, 'cipc.api.cloud');
      const body = JSON.stringify({
        deviceId: id,
        playerId,
        cloudType: 2,
        deviceType: device.deviceType || 'SMART.IPCAMERA',
        rootCaVer: '1',
        preConnection: 0,
        resolution: 'HD',
        streamType: 0,
        dataTimeoutCount: 0,
      });
      const response = await request({
        host: base.host,
        path: base.path + '/v2/relay/request',
        headers: {
          'Content-Type': 'application/json;charset=UTF-8',
          Authorization: text(account.token, 4096),
          'User-Agent': `Tapo_APP/${APP_VERSION}`,
          'X-Request-Signature': crypto.randomBytes(5).toString('hex'),
          'X-Client-Id': playerId,
          'X-Source': 'tapo-app',
          'X-Brand': 'TPLINK',
          'X-Ca-Type': 'cloud-self',
          Accept: '*/*',
        },
        body,
        maxBytes: 65536,
      });
      const data = response?.json;
      const result = data?.result && typeof data.result === 'object' ? data.result : data;
      const relayUrl = typeof result?.relayUrl === 'string' ? result.relayUrl : '';
      const relayToken = text(result?.relayToken, 4096);
      const code = data?.errorCode ?? data?.error_code ?? result?.errorCode;
      if (response?.status !== 200 || (code != null && String(code) !== '0') || !httpsBase(relayUrl) || !relayToken)
        throw Error('TP-Link did not open a live picture for this camera.');
      return {
        relayUrl,
        relayToken,
        sessionToken: text(result.sessionToken, 4096),
        elbCookie: text(result.elbCookie, 512).replace(/[\r\n;]/g, ''),
        playerId,
      };
    },
    async thing(account, target, method, params) {
      const id = deviceKey(target);
      if (!id || !/^[A-Za-z0-9]{1,64}$/.test(method)) throw Error('Unknown camera control.');
      const base = await serviceBase(account, 'nbu.iot-app-server.app-v2');
      const token = text(account?.token, 4096);
      const body = JSON.stringify({
        serviceId: 'passthrough',
        inputParams: {
          requestData: {
            method: 'multipleRequest',
            params: { requests: [{ method, params }] },
          },
        },
      });
      const response = await request({
        host: base.host,
        path: base.path + '/v1/things/' + id + '/services-sync',
        headers: {
          Authorization: 'ut|' + token,
          'app-cid': 'app:' + APP_TYPE + ':' + deviceId(),
          'x-app-name': APP_TYPE,
          'x-app-version': APP_VERSION,
          'x-term-id': deviceId(),
          'x-ospf': 'iOS 18.6',
          'x-net-type': 'wifi',
          'x-strict': '0',
          'x-locale': locale,
          'Content-Type': 'application/json;charset=UTF-8',
        },
        body,
        maxBytes: 262144,
      });
      let output = response?.json?.outputParams?.responseData;
      if (typeof output === 'string') {
        try {
          output = JSON.parse(output);
        } catch {
          output = null;
        }
      }
      const item = output?.result?.responses?.[0];
      if (response?.status !== 200 || !item || String(item.error_code ?? '0') !== '0')
        throw Error('The camera declined the control.');
      return item.result && typeof item.result === 'object' ? item.result : {};
    },
    async cameras(account) {
      const token = text(account?.token, 4096);
      const host = account?.appServerUrl ? serviceHost(account.appServerUrl) : endpoint;
      if (!token || !host) throw Error('No TP-Link session.');
      // getDeviceList returns the whole account in a single response. Never
      // follow URLs in device records or expose the raw list to the viewer.
      const query = identityQuery(token);
      // Same path the Tapo app signs: /api/v2/common/getDeviceList. The token
      // stays in the query, matching ?token=%@&%@, and is not part of the signature.
      const path = '/api/v2/common/getDeviceList';
      const body = prepare('{}');
      try {
        const response = await request({
          host,
          path: path + '?' + query,
          headers: await headersFor(path, body),
          body,
          maxBytes: 524288,
        });
        const data = response?.json;
        const list = data?.result?.deviceList;
        if (
          response?.status !== 200 ||
          data?.error_code !== 0 ||
          codeOf(data.result) !== '0' ||
          !Array.isArray(list) ||
          list.length > 512
        )
          throw Error('Invalid device list');
        const full = cameraList(list, account, deviceId());
        remember(token, full);
        return full.map(({ id, name, model, online }) => ({ id, name, model, online }));
      } catch {
        // Transport errors may contain the upstream URL, including its token.
        throw Error('Could not read the TP-Link camera list.');
      }
    },
    async login({ email, password }) {
      const terminalUUID = deviceId();
      const fields = {
        cloudUserName: email,
        cloudPassword: password,
        appType: APP_TYPE,
        terminalUUID,
        terminalName: 'iPad',
        terminalMeta: 'iPad14,1',
        platform: 'iOS 18.6',
        appVersion: APP_VERSION,
        refreshTokenNeeded: true,
      };
      let started = read(await post('login', fields));
      if (started.code === '-20212') {
        const next = serviceHost(started.appServerUrlV2) || serviceHost(started.appServerUrl);
        if (next && next !== endpoint) {
          endpoint = next;
          started = read(await post('login', fields));
        }
      }
      if (started.status !== 'mfa') return started;
      let codeSent = false;
      try {
        codeSent = codeWasSent(
          await post('getEmailVC4TerminalMFA', {
            cloudUserName: email,
            cloudPassword: password,
            appType: APP_TYPE,
            locale,
            terminalUUID,
          })
        );
      } catch {
        codeSent = false;
      }
      return { ...started, codeSent };
    },
    confirm({ email, code, processId }) {
      return post('checkMFACodeAndLogin', {
        cloudUserName: email,
        appType: APP_TYPE,
        MFAProcessId: processId,
        terminalBindEnabled: true,
        MFAType: 1,
        code,
      }).then(read);
    },
  };
}

module.exports = { createCloud, headersFor, HOST, APP_TYPE, APP_VERSION, TRUST, allowedHost: serviceHost };
