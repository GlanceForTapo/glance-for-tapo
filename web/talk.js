'use strict';
(() => {
  const app = window.Glance;
  const seconds = 12;
  const maxSamples = 8000 * seconds;
  const minSamples = 8000 * 0.3; // Ignore quick taps.
  let active = null;

  function samplesFrom(input, rate) {
    const step = rate / 8000;
    const values = [];
    for (let index = 0; index + step <= input.length; index += step) {
      const sample = Math.max(-1, Math.min(1, input[index | 0]));
      values.push(sample < 0 ? sample * 32768 : sample * 32767);
    }
    return values;
  }
  function encode(values) {
    const bytes = new Uint8Array(values.length * 2);
    const view = new DataView(bytes.buffer);
    values.forEach((value, index) => view.setInt16(index * 2, value, true));
    let text = '';
    for (let index = 0; index < bytes.length; index += 0x8000)
      text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(text);
  }

  function micError(error) {
    if (error.name === 'NotAllowedError')
      return 'Allow microphone access in your browser’s site settings.';
    if (error.name === 'NotFoundError') return 'No microphone found.';
    if (error.name === 'NotReadableError') return 'Microphone busy. Close other apps using it and try again.';
    return 'Couldn’t start the microphone. Try again.';
  }

  function stopMic(press) {
    clearInterval(press.clock);
    clearTimeout(press.limit);
    press.stream?.getTracks().forEach((track) => track.stop());
    press.context?.close();
    press.stream = press.context = null;
  }

  function attach(button, camera) {
    const tile = button.closest('.tile');
    const feedback = document.createElement('div');
    feedback.className = 'talkFeedback';
    feedback.hidden = true;
    feedback.innerHTML = `
      <span class="talkStatus" role="status"></span>
      <span class="talkTime" aria-hidden="true"></span>
      <small></small>`;
    tile.append(feedback);
    const status = feedback.querySelector('.talkStatus');
    const time = feedback.querySelector('.talkTime');
    const hint = feedback.querySelector('small');
    let notice, attempt = 0;
    button.title = 'Hold to record up to 12 seconds. Release to send.';
    button.setAttribute('aria-pressed', 'false');

    function show(text, detail = '', duration = 0) {
      clearTimeout(notice);
      status.textContent = text;
      hint.textContent = detail;
      time.textContent = '';
      feedback.hidden = !text;
      if (text && duration) notice = setTimeout(() => show(''), duration);
    }

    function available() {
      const Audio = window.AudioContext || window.webkitAudioContext;
      const policy = document.permissionsPolicy || document.featurePolicy;
      const cam = camera();
      return app.state?.admin && cam.cloud && cam.state === 'live' &&
        navigator.mediaDevices?.getUserMedia && Audio?.prototype?.createScriptProcessor &&
        policy?.allowsFeature?.('microphone') !== false;
    }

    function current(press) {
      return press.attempt === attempt && !document.hidden && app.section === 'fleet' &&
        button.isConnected && !button.hidden && !tile.hidden && available() &&
        app.accountKey === press.account && camera().id === press.id && camera().version === press.version;
    }

    function cancel(message = '') {
      if (active?.button !== button) return;
      const press = active;
      active = null;
      stopMic(press);
      button.setAttribute('aria-pressed', 'false');
      show(message, '', 1600);
    }

    async function start(event) {
      if (active || button.hasAttribute('aria-disabled') || button.hidden) return;
      const { id, version } = camera();
      const press = {
        id, version, account: app.accountKey, attempt: ++attempt, button, cancel, current,
        pointer: event.pointerId, key: event.key, taken: [],
      };
      if (!current(press)) return;
      active = press;
      show('Starting microphone…');
      try {
        if (press.pointer != null) button.setPointerCapture?.(press.pointer);
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        // Granting permission often requires letting go of the button.
        // Never start a recording for a hold that has already ended.
        if (active !== press || !current(press)) {
          stream.getTracks().forEach((track) => track.stop());
          if (active === press) cancel();
          else if (current(press)) show('Mic ready. Hold to talk.', '', 2400);
          return;
        }
        press.stream = stream;
        for (const track of stream.getTracks())
          track.addEventListener?.('ended', () => {
            if (active === press) cancel('Microphone disconnected.');
          });
        const Audio = window.AudioContext || window.webkitAudioContext;
        const context = new Audio();
        press.context = context;
        const source = context.createMediaStreamSource(stream);
        const processor = context.createScriptProcessor(2048, 1, 1);
        const gain = context.createGain();
        gain.gain.value = 0;
        const detail = press.key ? 'Esc to cancel' : 'Slide away to cancel';
        // Cap the recording even when the audio graph stalls. Only release
        // can send it, so the user can still cancel after the countdown.
        function limit() {
          if (active !== press || !press.stream) return;
          if (press.taken.length < minSamples) return cancel('No audio recorded. Try again.');
          stopMic(press);
          button.setAttribute('aria-pressed', 'false');
          show('Recording stopped', 'Release to send');
        }
        button.setAttribute('aria-pressed', 'true');
        show('Release to send', detail);
        let left = seconds;
        const tick = () => { time.textContent = '0:' + String(left).padStart(2, '0'); };
        tick();
        press.clock = setInterval(() => { left--; tick(); }, 1000);
        press.limit = setTimeout(limit, seconds * 1000);
        processor.onaudioprocess = (audio) => {
          if (active !== press || !press.stream) return;
          press.taken.push(...samplesFrom(audio.inputBuffer.getChannelData(0), context.sampleRate));
          if (press.taken.length >= maxSamples) limit();
        };
        source.connect(processor);
        processor.connect(gain);
        gain.connect(context.destination);
        if (context.state === 'suspended') await context.resume();
      } catch (error) {
        if (active === press) cancel();
        if (current(press)) show(micError(error), '', 4800);
      }
    }

    async function release() {
      const press = active;
      cancel();
      if (!current(press)) return;
      if (press.taken.length < minSamples) {
        show('Hold to talk', 'Release to send. 12 seconds max.', 2600);
        return;
      }
      button.setAttribute('aria-disabled', 'true');
      show('Sending…');
      try {
        await app.post('talk', { id: press.id, pcm: encode(press.taken.slice(0, maxSamples)) });
        if (current(press)) show('Sent', '', 1600);
      } catch (error) {
        if (current(press)) show(error.message, '', 4800);
      } finally {
        if (!current(press)) show('');
        button.removeAttribute('aria-disabled');
      }
    }

    const matches = (e) => active?.button === button && active.pointer === e.pointerId;
    button.oncontextmenu = (e) => e.preventDefault();
    button.onpointerdown = (e) => {
      if (e.button === 0 && !e.ctrlKey) start(e);
    };
    button.onpointermove = button.onpointerup = (e) => {
      if (!matches(e)) return;
      const rect = button.getBoundingClientRect();
      const margin = 16;
      if (e.clientX < rect.left - margin || e.clientX > rect.right + margin ||
          e.clientY < rect.top - margin || e.clientY > rect.bottom + margin)
        return cancel('Cancelled');
      if (e.type === 'pointerup') release();
    };
    button.onpointercancel = button.onlostpointercapture = (e) => {
      if (matches(e)) cancel();
    };
    button.onkeydown = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== ' ' && e.key !== 'Enter')) return;
      e.preventDefault();
      if (!e.repeat) start(e);
    };
    button.onkeyup = (e) => {
      if (active?.button === button && active.key === e.key) release();
    };
    button.onblur = () => {
      if (active?.key) cancel();
    };

    return (live) => {
      const hidden = !live || !available();
      if (hidden && button.hidden) return;
      if (button.hidden !== hidden) button.hidden = hidden;
      const label = 'Hold to talk to ' + camera().name + '. Release to send.';
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      if (hidden) {
        attempt++;
        cancel();
        show('');
      }
    };
  }

  const interrupt = () => active?.cancel();
  for (const event of ['blur', 'pagehide', 'glance:camera', 'glance:panel', 'glance:offline', 'glance:section'])
    window.addEventListener(event, interrupt);
  window.addEventListener('glance:state', () => {
    if (active && !active.current(active)) interrupt();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) interrupt();
  });
  window.addEventListener('keydown', (event) => {
    if (active && event.key === 'Escape') {
      event.preventDefault();
      active.cancel('Cancelled');
    }
  }, true);
  window.GlanceTalk = { attach };
})();
