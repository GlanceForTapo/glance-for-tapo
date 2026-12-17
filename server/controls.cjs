'use strict';
// Camera settings the Tapo app sends over the account connection.
// Passwords, third-party account binding, diagnostics, and factory reset stay out.

const NIGHT_FROM = {
  md_night_vision: 'auto',
  inf_night_vision: 'on',
  wtl_night_vision: 'off',
};
const NIGHT_TO = {
  auto: 'md_night_vision',
  on: 'inf_night_vision',
  off: 'wtl_night_vision',
};
const LEVEL = { low: '20', medium: '50', high: '80' };

const DETECTION = {
  motion: ['getDetectionConfig', { motion_detection: { name: ['motion_det'] } }, 'motion_detection', 'motion_det', 'setDetectionConfig', 'motion'],
  person: ['getPersonDetectionConfig', { people_detection: { name: ['detection'] } }, 'people_detection', 'detection', 'setPersonDetectionConfig', 'number'],
  vehicle: ['getVehicleDetectionConfig', { vehicle_detection: { name: ['detection'] } }, 'vehicle_detection', 'detection', 'setVehicleDetectionConfig', 'number'],
  pet: ['getPetDetectionConfig', { pet_detection: { name: ['detection'] } }, 'pet_detection', 'detection', 'setPetDetectionConfig', 'number'],
  package: ['getPackageDetectionConfig', { package_detection: { name: ['detection'] } }, 'package_detection', 'detection', 'setPackageDetectionConfig', 'number'],
  line: ['getLinecrossingDetectionConfig', { linecrossing_detection: { name: ['detection'] } }, 'linecrossing_detection', 'detection', 'setLinecrossingDetectionConfig', 'flag'],
  tamper: ['getTamperDetectionConfig', { tamper_detection: { name: ['tamper_det'] } }, 'tamper_detection', 'tamper_det', 'setTamperDetectionConfig', 'word'],
  baby: ['getBCDConfig', { sound_detection: { name: ['bcd'] } }, 'sound_detection', 'bcd', 'setBCDConfig', 'word'],
  bark: ['getBarkDetectionConfig', { bark_detection: { name: ['detection'] } }, 'bark_detection', 'detection', 'setBarkDetectionConfig', 'number'],
  meow: ['getMeowDetectionConfig', { meow_detection: { name: ['detection'] } }, 'meow_detection', 'detection', 'setMeowDetectionConfig', 'number'],
  glass: ['getGlassDetectionConfig', { glass_detection: { name: ['detection'] } }, 'glass_detection', 'detection', 'setGlassDetectionConfig', 'number'],
};

function flag(on) {
  return on ? 'on' : 'off';
}
function enabled(value) {
  if (value === 'on' || value === true || value === 1 || value === '1') return true;
  if (value === 'off' || value === false || value === 0 || value === '0') return false;
  return null;
}
function plain(value, max = 48) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max || /[\u0000-\u001f]/.test(text)) return null;
  if (/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(text)) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) return null;
  if (/^[0-9a-f]{12,}$/i.test(text)) return null;
  return text;
}
function levelOf(raw) {
  if (raw == null || raw === '') return null;
  const text = String(raw).toLowerCase();
  if (text === 'low' || text === '20') return 'low';
  if (text === 'medium' || text === 'normal' || text === '50') return 'medium';
  if (text === 'high' || text === '80') return 'high';
  const n = Number(text);
  if (!Number.isFinite(n)) return null;
  if (n <= 33) return 'low';
  if (n <= 66) return 'medium';
  return 'high';
}
function whole(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null;
}
function bool(value) {
  return typeof value === 'boolean' ? value : null;
}
function imageSwitch(result) {
  const image = result?.image;
  if (!image || typeof image !== 'object') return null;
  if (image.switch && typeof image.switch === 'object') return image.switch;
  const channels = image.switch_chn;
  if (!channels || typeof channels !== 'object') return null;
  return Object.values(channels).find((item) => item && typeof item === 'object') || null;
}
function imageCommon(result) {
  const image = result?.image;
  if (!image || typeof image !== 'object') return null;
  if (image.common && typeof image.common === 'object') return image.common;
  const channels = image.common_chn;
  if (!channels || typeof channels !== 'object') return null;
  return Object.values(channels).find((item) => item && typeof item === 'object') || null;
}
function detection(block) {
  if (!block || typeof block !== 'object') return null;
  const on = enabled(block.enabled);
  if (on === null) return null;
  const sensitivity = levelOf(block.sensitivity ?? block.digital_sensitivity);
  return sensitivity ? { enabled: on, sensitivity } : { enabled: on };
}
function put(bag, key, value) {
  if (value !== null && value !== undefined) bag[key] = value;
}
function amount(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const n = Number(obj[key]);
    if (Number.isFinite(n) && n >= 0 && n < 1e15) return Math.round(n);
  }
  return null;
}

function audioSettings(result) {
  const audio = result?.audio_config;
  const bag = {};
  if (!audio || typeof audio !== 'object') return bag;
  put(bag, 'micMute', enabled(audio.microphone?.mute));
  put(bag, 'noise', enabled(audio.microphone?.noise_cancelling));
  put(bag, 'micVolume', whole(audio.microphone?.volume));
  put(bag, 'speaker', whole(audio.speaker?.volume));
  put(bag, 'recordAudio', enabled(audio.record_audio?.enabled));
  return bag;
}
function lampSettings(result) {
  const sw = imageSwitch(result);
  const bag = {};
  put(bag, 'ldc', enabled(sw?.ldc));
  put(bag, 'light', enabled(sw?.force_wtl_state));
  put(bag, 'lampLevel', whole(sw?.wtl_intensity_level));
  return bag;
}
function diskSettings(result) {
  const info = result?.harddisk_manage?.hd_info;
  const disk = Array.isArray(info) ? info.find((item) => item && typeof item === 'object') : info;
  if (!disk || typeof disk !== 'object') return null;
  const storage = {};
  const status = plain(typeof disk.status === 'string' ? disk.status : '', 24);
  if (status) storage.status = status;
  const total = amount(disk, ['total_space', 'total', 'totalSpace', 'capacity']);
  const free = amount(disk, ['free_space', 'free', 'freeSpace', 'available']);
  if (total !== null) storage.total = total;
  if (free !== null) storage.free = free;
  return Object.keys(storage).length ? storage : null;
}
function deviceSettings(result) {
  const info = result?.device_info?.basic_info;
  if (!info || typeof info !== 'object') return null;
  const device = {};
  const model = plain(info.device_model);
  const firmware = plain(info.sw_version || info.fw_version);
  if (model) device.model = model;
  if (firmware) device.firmware = firmware;
  return Object.keys(device).length ? device : null;
}
function floodSettings(result) {
  const bag = {};
  const status = result?.floodlight?.get_floodlight_status ?? result?.floodlight?.status;
  const source = status && typeof status === 'object' ? status : { status };
  put(bag, 'floodlight', enabled(source.status ?? source.state ?? source.enabled ?? status));
  return bag;
}
function floodLevel(result) {
  return whole(result?.floodlight?.config?.intensity_level);
}
function nightlightSettings(result) {
  const bag = {};
  const status = result?.nightlight?.get_nightlight_status ?? result?.nightlight?.status;
  const source = status && typeof status === 'object' ? status : { state: status };
  put(bag, 'nightlight', enabled(source.state ?? source.status ?? source.enabled));
  put(bag, 'nightlightLevel', whole(source.intensity));
  return bag;
}
function musicSettings(result) {
  const raw = result?.music?.get_music_config ?? result?.music?.config ?? result?.music;
  const bag = {};
  if (!raw || typeof raw !== 'object') return bag;
  if (raw.state === 1 || raw.state === '1') bag.music = true;
  else if (raw.state === 2 || raw.state === '2') bag.music = false;
  put(bag, 'musicVolume', whole(raw.volume));
  return bag;
}
function patrolOf(result) {
  const patrol = result?.patrol;
  if (!patrol || typeof patrol !== 'object') return null;
  const direct = enabled(
    patrol.patrol_status ?? patrol.get_patrol_action?.value ?? patrol.status ?? patrol.value
  );
  if (direct !== null) return direct;
  const nested = patrol.patrol;
  if (nested && typeof nested === 'object') return enabled(nested.enabled ?? nested.value ?? nested.status);
  return null;
}

function writeDetection(spec, value) {
  const [, , root, key, method, scale] = spec;
  if (!value || typeof value !== 'object' || typeof value.enabled !== 'boolean') return null;
  const body = { enabled: flag(value.enabled) };
  if (scale !== 'flag' && value.sensitivity != null) {
    if (value.sensitivity !== 'low' && value.sensitivity !== 'medium' && value.sensitivity !== 'high') return null;
    if (scale === 'motion') {
      body.digital_sensitivity = LEVEL[value.sensitivity];
      body.sensitivity = value.sensitivity;
    } else if (scale === 'word') body.sensitivity = value.sensitivity;
    else body.sensitivity = LEVEL[value.sensitivity];
  }
  return [method, { [root]: { [key]: body } }];
}
function micWrite(fields) {
  return ['setMicrophoneVolume', { method: 'set', audio_config: { microphone: fields } }];
}

const WRITES = {
  privacy: (value) =>
    bool(value) === null
      ? null
      : ['setLensMaskConfig', { lens_mask: { lens_mask_info: { enabled: flag(value) } } }],
  led: (value) =>
    bool(value) === null ? null : ['setLedStatus', { led: { config: { enabled: flag(value) } } }],
  night: (value) =>
    NIGHT_TO[value]
      ? ['setNightVisionModeConfig', { image: { switch: { night_vision_mode: NIGHT_TO[value] } } }]
      : null,
  flip: (value) =>
    bool(value) === null
      ? null
      : ['setRotationStatus', { image: { switch: { flip_type: value ? 'center' : 'off' } } }],
  ldc: (value) =>
    bool(value) === null ? null : ['setLdc', { image: { switch: { ldc: flag(value) } } }],
  light: (value) =>
    bool(value) === null
      ? null
      : ['setLdc', { image: { switch: { force_wtl_state: flag(value) } } }],
  lampLevel: (value) =>
    whole(value) === null
      ? null
      : ['setWhitelampConfig', { image: { switch: { wtl_intensity_level: String(whole(value)) } } }],
  flicker: (value) =>
    value === 'auto' || value === '50' || value === '60'
      ? ['setLightFrequencyInfo', { image: { common: { light_freq_mode: value } } }]
      : null,
  hdr: (value) =>
    bool(value) === null
      ? null
      : ['setHDR', { video: { set_hdr: { hdr: value ? 1 : 0, secname: 'main' } } }],
  micMute: (value) => (bool(value) === null ? null : micWrite({ mute: flag(value) })),
  noise: (value) => (bool(value) === null ? null : micWrite({ noise_cancelling: flag(value) })),
  micVolume: (value) => (whole(value) === null ? null : micWrite({ volume: String(whole(value)) })),
  speaker: (value) =>
    whole(value) === null
      ? null
      : ['setSpeakerVolume', { method: 'set', audio_config: { speaker: { volume: String(whole(value)) } } }],
  recordAudio: (value) =>
    bool(value) === null
      ? null
      : ['setRecordAudio', { audio_config: { record_audio: { enabled: flag(value) } } }],
  music: (value) =>
    bool(value) === null
      ? null
      : ['setMusicState', { music: { set_music_play_state: { state: value ? 1 : 2 } } }],
  musicVolume: (value) =>
    whole(value) === null ? null : ['setMusicConfig', { music: { config: { volume: whole(value) } } }],
  track: (value) =>
    bool(value) === null
      ? null
      : ['setTargetTrackConfig', { target_track: { target_track_info: { enabled: flag(value) } } }],
  patrol: (value) =>
    bool(value) === null
      ? null
      : ['setPatrolStatus', { patrol: { set_patrol_status: { value: flag(value) } } }],
  pir: (value) =>
    bool(value) === null
      ? null
      : ['setPirDetConfig', { pir_detection: { pir_det: { enabled: flag(value) } } }],
  record: (value) =>
    bool(value) === null
      ? null
      : ['setRecordPlan', { record_plan: { chn1_channel: { enabled: flag(value) } } }],
  loop: (value) =>
    bool(value) === null
      ? null
      : ['setCircularRecordingConfig', { harddisk_manage: { harddisk: { loop: flag(value) } } }],
  floodlight: (value) =>
    bool(value) === null
      ? null
      : ['manualFloodlightOp', { floodlight: { manual_floodlight_op: { action: value ? 'start' : 'stop' } } }],
  floodLevel: (value) =>
    whole(value) === null
      ? null
      : ['setFloodlightConfig', { floodlight: { config: { intensity_level: String(whole(value)) } } }],
  nightlight: (value) =>
    bool(value) === null
      ? null
      : ['manualNightlightOp', { nightlight: { manual_nightlight_op: { state: flag(value) } } }],
  nightlightLevel: (value) =>
    whole(value) === null
      ? null
      : ['setNightlightConfig', { nightlight: { config: { intensity: whole(value) } } }],
  siren: (value) =>
    bool(value) === null ? null : ['setSirenStatus', { msg_alarm: { status: flag(value) } }],
  calibrate: (value) => (value === true ? ['manualCalibrate', { motor: { manual_cali: '' } }] : null),
  reboot: (value) => (value === true ? ['rebootDevice', { system: { reboot: 'null' } }] : null),
  format: (value) => (value === true ? ['formatSdCard', { harddisk_manage: { format_hd: '1' } }] : null),
};
for (const [name, spec] of Object.entries(DETECTION)) WRITES[name] = (value) => writeDetection(spec, value);

const ACTIONS = [
  { control: 'hdr', value: true, label: 'Turn HDR on' },
  { control: 'hdr', value: false, label: 'Turn HDR off' },
  { control: 'siren', value: true, label: 'Sound the alarm' },
  { control: 'siren', value: false, label: 'Stop the alarm' },
  { control: 'patrol', value: true, label: 'Start patrol', unless: 'patrol' },
  { control: 'patrol', value: false, label: 'Stop patrol', unless: 'patrol' },
  {
    control: 'calibrate',
    value: true,
    label: 'Calibrate pan and tilt',
    confirm: 'Calibrate pan and tilt? The camera will move through its range.',
  },
  {
    control: 'reboot',
    value: true,
    label: 'Reboot camera',
    confirm: 'Reboot this camera? The live picture drops until it starts again.',
  },
  {
    control: 'format',
    value: true,
    label: 'Format memory card',
    confirm: 'Format the memory card on this camera? Recordings stored on the card will be erased.',
    tone: 'danger',
  },
];

async function pool(jobs, limit) {
  const out = new Array(jobs.length);
  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const index = cursor++;
      try {
        out[index] = await jobs[index]();
      } catch {
        out[index] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, () => worker()));
  return out;
}

function ask(cloud, auth, method, params) {
  return cloud.thing(auth, auth.deviceId, method, params);
}

async function readCamera(cloud, auth) {
  const settings = {};
  let info = null;
  let storage = null;
  const jobs = [
    async () => {
      const result = await ask(cloud, auth, 'getLensMaskConfig', { lens_mask: { name: ['lens_mask_info'] } });
      return { privacy: enabled(result?.lens_mask?.lens_mask_info?.enabled) };
    },
    async () => {
      const result = await ask(cloud, auth, 'getLedStatus', { led: { name: ['config'] } });
      return { led: enabled(result?.led?.config?.enabled) };
    },
    async () => {
      const result = await ask(cloud, auth, 'getNightVisionModeConfig', { image: { name: ['switch'] } });
      return { night: NIGHT_FROM[imageSwitch(result)?.night_vision_mode] || null };
    },
    async () => {
      const result = await ask(cloud, auth, 'getRotationStatus', { image: { name: ['switch'] } });
      const flip = imageSwitch(result)?.flip_type;
      return { flip: flip === 'center' ? true : flip === 'off' ? false : null };
    },
    async () => ask(cloud, auth, 'getLdc', { image: { name: ['switch'] } }).then(lampSettings),
    async () => {
      const result = await ask(cloud, auth, 'getLightFrequencyInfo', { image: { name: 'common' } });
      const mode = imageCommon(result)?.light_freq_mode;
      return { flicker: mode === 'auto' || mode === '50' || mode === '60' ? mode : null };
    },
    async () => ask(cloud, auth, 'getAudioConfig', { audio_config: { name: ['speaker', 'microphone', 'record_audio'] } }).then(audioSettings),
    async () => {
      const result = await ask(cloud, auth, 'getTargetTrackConfig', { target_track: { name: ['target_track_info'] } });
      return { track: enabled(result?.target_track?.target_track_info?.enabled) };
    },
    async () => {
      const result = await ask(cloud, auth, 'getPatrolAction', { patrol: { get_patrol_action: {} } });
      return { patrol: patrolOf(result) };
    },
    async () => {
      const result = await ask(cloud, auth, 'getPirDetConfig', { pir_detection: { name: 'pir_det' } });
      return { pir: enabled(result?.pir_detection?.pir_det?.enabled) };
    },
    async () => {
      const result = await ask(cloud, auth, 'getRecordPlan', { record_plan: { name: ['chn1_channel'] } });
      return { record: enabled(result?.record_plan?.chn1_channel?.enabled) };
    },
    async () => {
      const result = await ask(cloud, auth, 'getCircularRecordingConfig', { harddisk_manage: { name: 'harddisk' } });
      return { loop: enabled(result?.harddisk_manage?.harddisk?.loop) };
    },
    async () => {
      storage = diskSettings(await ask(cloud, auth, 'getSdCardStatus', { harddisk_manage: { table: ['hd_info'] } }));
      return null;
    },
    async () => {
      info = deviceSettings(await ask(cloud, auth, 'getDeviceInfo', { device_info: { name: ['basic_info'] } }));
      return null;
    },
    async () => ask(cloud, auth, 'getFloodlightStatus', { floodlight: { get_floodlight_status: '' } }).then(floodSettings),
    async () => {
      const level = floodLevel(await ask(cloud, auth, 'getFloodlightConfig', { floodlight: { name: 'config' } }));
      return { floodLevel: level };
    },
    async () => ask(cloud, auth, 'getNightlightStatus', { nightlight: { get_nightlight_status: 0 } }).then(nightlightSettings),
    async () => ask(cloud, auth, 'getMusicConfig', { music: { get_music_config: 0 } }).then(musicSettings),
  ];
  for (const [name, spec] of Object.entries(DETECTION)) {
    const [method, params, root, key] = spec;
    jobs.push(async () => {
      const result = await ask(cloud, auth, method, params);
      return { [name]: detection(result?.[root]?.[key]) };
    });
  }
  const parts = await pool(jobs, 5);
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    for (const [key, value] of Object.entries(part)) put(settings, key, value);
  }
  const actions = ACTIONS.filter((action) => !action.unless || settings[action.unless] == null).map(
    ({ control, value, label, confirm, tone }) => ({
      control,
      value,
      label,
      ...(confirm ? { confirm } : {}),
      ...(tone ? { tone } : {}),
    })
  );
  return {
    ok: true,
    settings,
    info,
    storage,
    actions,
  };
}

async function cameraControl(cloud, auth, body) {
  if (!auth?.deviceId || typeof cloud?.thing !== 'function') throw Error('Open a camera from your TP-Link account first.');
  if (body?.read === true) return readCamera(cloud, auth);
  const control = body?.control;
  const write = typeof control === 'string' ? WRITES[control] : null;
  if (!write) throw Error('That control is not on this camera.');
  const call = write(body.value);
  if (!call) throw Error('That value is not valid for this control.');
  try {
    await cloud.thing(auth, auth.deviceId, call[0], call[1]);
  } catch {
    throw Error('The camera declined that change.');
  }
  return { ok: true };
}

module.exports = { cameraControl };
