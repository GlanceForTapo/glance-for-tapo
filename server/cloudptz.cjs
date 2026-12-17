'use strict';
// Pan, tilt and marked positions through the signed-in TP-Link account.
const { randomBytes } = require('node:crypto');

const directions = new Map([
  ['up', [0, 1]],
  ['down', [0, -1]],
  ['left', [-1, 0]],
  ['right', [1, 0]],
]);
const scales = new Map([
  ['small', 5],
  ['medium', 10],
  ['large', 15],
]);
const fail = (error, supported = false) => ({ ok: false, supported, error });
const ready = { ok: true, supported: true };

function positionName(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return '';
  const name = value.trim();
  return name && name.length <= 32 ? name : '';
}

function rows(result) {
  const preset = result?.preset?.preset;
  const found = [];
  if (Array.isArray(preset)) {
    for (const item of preset) {
      if (item && typeof item === 'object') found.push([String(item.id ?? ''), String(item.name ?? '')]);
    }
  } else if (preset && typeof preset === 'object' && Array.isArray(preset.id)) {
    preset.id.forEach((id, index) => {
      const name = Array.isArray(preset.name) ? preset.name[index] : '';
      found.push([String(id ?? ''), String(name ?? '')]);
    });
  }
  return found
    .map(([id, name]) => ({
      token: id.trim(),
      name: name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32),
    }))
    .filter((item) => item.token && item.token.length <= 64 && item.name);
}

function createCloudPTZ(cloud, saved = new WeakMap()) {
  return async function cloudPTZ(cam, action, admin = false) {
    if (!cam || cam.source !== 'cloud' || cam.state !== 'live' || !cam.cloudAuth?.token)
      return fail('Choose a connected camera first.');
    const object = action && typeof action === 'object' && !Array.isArray(action);
    const command = object ? action.kind : action;
    const move = directions.has(command);
    const recall = command === 'recall';
    const mark = command === 'mark';
    if (
      (!move && !['check', 'presets', 'stop', 'recall', 'mark'].includes(command)) ||
      (move && object && !scales.has(action.size)) ||
      (object && !move && !recall && !mark) ||
      ((recall || mark) && (!object || Object.keys(action).length !== 2))
    )
      return fail('Unknown camera control.');
    if (mark && admin !== true) return fail('Only the owner can save a camera position.');
    if (command === 'check') return ready;
    const account = cam.cloudAuth;
    const deviceId = cam.cloudAuth.deviceId;
    const call = (method, params) => cloud.thing(account, deviceId, method, params);
    try {
      if (command === 'stop') {
        await call('stopMove', { motor: { stop: 'null' } });
        return ready;
      }
      if (move) {
        const scale = object ? scales.get(action.size) : 10;
        const [x, y] = directions.get(command);
        await call('motorMove', {
          motor: { move: { x_coord: String(x * scale), y_coord: String(y * scale) } },
        });
        return ready;
      }
      if (command === 'presets') {
        const items = new Map();
        for (const row of rows(await call('getPresetConfig', { preset: { name: ['preset'] } }))) {
          const id = randomBytes(16).toString('hex');
          items.set(id, { id, token: row.token, name: row.name });
        }
        saved.set(cam, items);
        return {
          ...ready,
          positions: [...items.values()].map(({ id, name }) => ({ id, name })),
          canCreate: admin === true,
          truncated: false,
        };
      }
      if (mark) {
        const name = positionName(action.name);
        if (!name) return fail('Use a name of 1 to 32 characters.');
        await call('setPreset', { preset: { set_preset: { name, save_ptz: '1' } } });
        saved.delete(cam);
        return ready;
      }
      const preset = saved.get(cam)?.get(action.id);
      if (!preset || typeof action.id !== 'string' || !/^[a-f0-9]{32}$/.test(action.id))
        return fail('Choose a listed position.', true);
      await call('motorMoveToPreset', { preset: { goto_preset: { id: preset.token } } });
      return ready;
    } catch {
      return fail('Could not reach the camera through the TP-Link account.', true);
    }
  };
}

module.exports = { createCloudPTZ };
