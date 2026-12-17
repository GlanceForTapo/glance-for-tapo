'use strict';
(() => {
  const get = (id) => document.getElementById(id);
  const app = window.Glance;
  let step = 'checking',
    pending = false,
    sequence = 0,
    reading = false,
    expires;
  const form = get('signForm'),
    acknowledgment = get('signAcknowledgment'),
    verify = get('signCode'),
    sessionCheck = app.recovery(read),
    relay = get('relayStatus'),
    codeInput = get('signMfa');
  const failure = (message) => {
    const node = get('signFailure');
    node.textContent = message;
    node.hidden = !message;
    if (message) {
      window.GlanceMotion?.reveal(node, 'fade');
      node.scrollIntoView?.({ block: 'nearest' });
    }
  };
  function updateStart() {
    get('signStart').disabled = pending || step !== 'idle' || !acknowledgment.checked;
  }
  function busy(value) {
    pending = value;
    acknowledgment.disabled = value;
    updateStart();
    get('signAuthorize').disabled = value || step !== 'mfa';
    for (const id of ['signEmail', 'signPassword', 'reveal', 'signMfa', 'signReset', 'logout'])
      get(id).disabled = value;
    for (const el of [form, verify]) el.setAttribute('aria-busy', String(value));
    get('signStart').firstChild.textContent =
      value && step === 'idle' ? 'Signing in… ' : 'Sign in with TP-Link ';
    get('signAuthorize').textContent = value && step === 'mfa' ? 'Verifying…' : 'Verify and sign in';
  }
  function mask(show) {
    get('signPassword').type = show ? 'text' : 'password';
    get('reveal').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    get('reveal').innerHTML = app.icon(show ? 'eyeOff' : 'eye');
  }
  function render(data) {
    const previous = step;
    step = data.status;
    if (previous !== step) {
      acknowledgment.checked = false;
      codeInput.value = '';
    }
    clearTimeout(expires);
    failure('');
    sessionCheck.reset();
    relay.textContent = '';
    relay.parentElement.classList.remove('lost', 'connecting');
    document.querySelector('#gate .secure').hidden = step !== 'idle';
    form.hidden = step !== 'idle';
    verify.hidden = step !== 'mfa';
    if (step === 'signedIn') {
      get('signPassword').value = '';
      get('signEmail').value = '';
      mask(false);
      app.enter(data.email || '');
    } else {
      if (!get('dashboard').hidden) app.leave();
      get('signHeading').textContent = step === 'mfa' ? 'Check your email' : 'Welcome home';
      get('signHint').textContent =
        step !== 'mfa'
          ? 'Sign in with your TP-Link ID to bring your cameras together.'
          : data.codeSent === false
            ? 'TP-Link couldn’t confirm delivery. Enter the code if it arrived, or sign in again.'
            : 'Enter the six-digit code sent to ' + (data.hint || 'your email') + '.';
      if (previous !== step) {
        window.GlanceMotion?.reveal(document.querySelector('.signin'), 'slide');
        if (step === 'mfa') codeInput.focus();
        if (step === 'idle' && previous === 'mfa' && !pending)
          failure('Your code expired. Sign in again to get a new code.');
      }
    }
    if (data.expiresIn > 0) expires = setTimeout(read, (data.expiresIn + 1) * 1000);
    busy(false);
  }
  function expired() {
    sequence++;
    app.leave();
    render({ status: 'idle' });
    failure('Your session ended. Sign in to continue.');
  }
  async function read() {
    if (pending || reading) return;
    reading = true;
    const ticket = ++sequence;
    sessionCheck.cancel();
    try {
      const res = await window.glanceRequest('signin/state', {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout?.(8000),
      });
      if (ticket !== sequence) return;
      if (res.status === 428) return location.reload();
      if (res.status === 410) return expired();
      if (!res.ok) throw Error();
      const data = await res.json();
      if (ticket !== sequence) return;
      if (!['signedIn', 'idle', 'mfa'].includes(data.status)) throw Error();
      render(data);
    } catch {
      if (ticket !== sequence) return;
      if (!get('dashboard').hidden) return app.refresh();
      relay.textContent = 'Reconnecting…';
      relay.parentElement.classList.remove('connecting');
      relay.parentElement.classList.add('lost');
      if (step === 'checking') {
        get('signHeading').textContent = 'Reconnecting…';
        get('signHint').textContent = 'Glance will open as soon as your connection returns.';
      } else failure('Waiting for a connection…');
      sessionCheck.schedule();
    } finally {
      reading = false;
    }
  }
  async function submit(path, data) {
    if (pending) return;
    const ticket = ++sequence;
    sessionCheck.reset();
    busy(true);
    failure('');
    try {
      const res = await window.glanceRequest('signin/' + path, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout?.(45000),
        headers: { 'Content-Type': 'application/json', 'X-Perch': '1' },
        body: JSON.stringify(data),
      });
      const result = await res.json();
      if (ticket !== sequence) return;
      if (!res.ok) throw Error(result.error || 'Please try again.');
      if (path === 'logout' && step !== 'mfa') {
        if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      }
      if (result.status === 'signedIn') app.emit('signed-in');
      render(result);
    } catch (e) {
      if (ticket !== sequence) return;
      const message =
        e instanceof TypeError || e instanceof SyntaxError || e.name === 'TimeoutError'
          ? 'Check your internet connection.'
          : e.message || 'Can’t reach TP-Link. Try again.';
      if (get('dashboard').hidden) failure(message);
      else app.toast(message);
    } finally {
      if (ticket === sequence) {
        busy(false);
        if (step === 'mfa') codeInput.focus();
        else if (step === 'idle' && path === 'login') get('signPassword').focus({ preventScroll: true });
      }
    }
  }
  acknowledgment.onchange = updateStart;
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!acknowledgment.checked || get('signStart').disabled) return;
    const password = get('signPassword').value;
    get('signPassword').value = '';
    mask(false);
    submit('login', { email: get('signEmail').value.trim(), password });
  };
  codeInput.onpaste = (e) => {
    const code = e.clipboardData?.getData('text').replace(/[\s-]/g, '');
    if (!/^\d{6}$/.test(code)) return;
    e.preventDefault();
    codeInput.value = code;
  };
  verify.onsubmit = (e) => {
    e.preventDefault();
    if (get('signAuthorize').disabled) return;
    const code = codeInput.value;
    codeInput.value = '';
    submit('code', { code });
  };
  get('reveal').onclick = () => mask(get('signPassword').type === 'password');
  window.addEventListener('online', () => {
    if (!get('dashboard').hidden) app.refresh();
  });
  window.addEventListener('pagehide', () => {
    sequence++;
    reading = false;
    clearTimeout(expires);
    sessionCheck.reset();
    busy(false);
  });
  get('signReset').onclick = get('logout').onclick = () => submit('logout', {});
  window.SignIn = { read, expired };
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) read();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && step !== 'checking') read();
  });
  read();
})();

// Render the entire camera, including its glass and rings, as a point cloud.
(() => {
  const canvas = document.getElementById('cameraGraphic');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const size = 1400;

  // The WebP is a sampling reference only. Its pixels never reach the visible canvas.
  function sample(source) {
    const tmp = document.createElement('canvas');
    tmp.width = tmp.height = size;
    const ctx = tmp.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, size, size);
    const rgba = ctx.getImageData(0, 0, size, size).data;
    tmp.width = tmp.height = 0;
    const tone = new Uint8Array(size * size);
    const smooth = new Uint8Array(tone.length);
    for (let i = 0; i < tone.length; i++) {
      tone[i] = (Math.max(0, rgba[i * 4 + 1] - 18) * rgba[i * 4 + 3]) / 255;
    }
    for (let i = size + 1; i < tone.length - size - 1; i++) {
      smooth[i] =
        (4 * tone[i] +
          2 * (tone[i - 1] + tone[i + 1] + tone[i - size] + tone[i + size]) +
          tone[i - size - 1] +
          tone[i - size + 1] +
          tone[i + size - 1] +
          tone[i + size + 1]) >>
        4;
    }

    // Locate the real peaks of the curved halftone rows. Assign each sample
    // to its closest peak and integrate its brightness to size a round bead.
    const owners = new Uint32Array(tone.length);
    const distance = new Uint8Array(tone.length).fill(255);
    const groups = [null];
    const group = () => ({ weight: 0, x: 0, y: 0, peak: 0 });
    for (let y = 4; y < size - 4; y++) {
      peak: for (let x = 4; x < size - 4; x++) {
        const i = y * size + x;
        if (smooth[i] < 10) continue;
        let low = tone[i];
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const j = i + dy * size + dx;
            if (smooth[j] > smooth[i] || (smooth[j] === smooth[i] && j < i)) continue peak;
            low = Math.min(low, tone[j]);
          }
        }
        if (smooth[i] - low < 9) continue;
        const owner = groups.push(group()) - 1;
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            const j = i + dy * size + dx;
            const d = dx * dx + dy * dy;
            if (d > 12 || d >= distance[j]) continue;
            distance[j] = d;
            owners[j] = owner;
          }
        }
      }
    }

    // Resolve continuous details (iris, trim, highlights) into finer, staggered
    // dots as well. Each source sample contributes to exactly one particle.
    const columns = Math.ceil(size / 4) + 1;
    const cells = new Uint32Array(columns * Math.ceil(size / 3.5));
    for (let y = 0; y < size; y++) {
      const row = Math.floor(y / 3.5);
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const value = tone[i];
        if (value < 9) continue;
        let owner = owners[i];
        if (!owner) {
          const cell = row * columns + ((x + 2 * (row % 2)) >> 2);
          owner = cells[cell] ||= groups.push(group()) - 1;
        }
        const g = groups[owner];
        g.weight += value;
        g.peak = Math.max(g.peak, value);
        g.x += x * value;
        g.y += y * value;
      }
    }
    const points = [];
    for (const g of groups) {
      if (!g || g.weight < 50) continue;
      const x = g.x / g.weight,
        y = g.y / g.weight;
      const radius = Math.min(3.1, Math.sqrt(g.weight / (Math.PI * g.peak)));
      const light = Math.pow(g.peak / 237, 0.89);
      // Give each bead a repeatable response time and a preferred escape
      // direction. Adjacent beads can peel off the same row on different sides.
      const seed = Math.imul(points.length + 1, 0x9e3779b1) >>> 0;
      const angle = (seed >>> 16) * ((2 * Math.PI) / 65536);
      const mobility = (seed & 0xffff) / 65535;
      points.push({
        x,
        y,
        radius,
        light,
        color: spectrum((x / size * 0.78 + y / size * 0.22) * 0.88),
        prism: 0,
        mobility,
        driftX: Math.cos(angle),
        driftY: Math.sin(angle),
        dx: 0,
        dy: 0,
        vx: 0,
        vy: 0,
        axisX: 0,
        axisY: 0,
        stretch: 1,
      });
    }
    return points;
  }

  // A fixed spatial spectrum keeps color stable as the grains move.
  function spectrum(hue) {
    return [0, 2 / 3, 1 / 3].map((offset) => {
      const wave = Math.abs(((hue + offset) % 1) * 6 - 3);
      return 0.16 + 0.64 * Math.max(0, Math.min(1, wave - 1));
    });
  }

  // Stretch each bead along its own velocity. Keep the thinnest, fastest
  // beads visible even on a low-density screen.
  function renderer(count) {
    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false });
    if (!gl) return canvasRenderer();
    const program = gl.createProgram();
    function shader(type, source) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(program, s);
      gl.deleteShader(s);
    }
    shader(
      gl.VERTEX_SHADER,
      `
      attribute vec4 point;
      attribute vec3 motion;
      attribute vec4 prism;
      uniform float scale;
      varying mediump vec4 pigment;
      varying mediump vec4 bead;
      varying mediump vec2 axis;
      void main(){
        gl_Position=vec4((point.xy / 700.0 - 1.0) * vec2(1.,-1.),0.,1.);
        axis = motion.xy / max(.001, length(motion.xy));
        float r = point.z * scale;
        float side = ceil(2.0 * r * motion.z + 2.0);
        gl_PointSize = side;
        bead=vec4(r,side,point.w,motion.z);
        pigment=prism;
      }`
    );
    shader(
      gl.FRAGMENT_SHADER,
      `
      precision mediump float;
      varying mediump vec4 bead;
      varying mediump vec2 axis;
      varying mediump vec4 pigment;
      void main(){
        vec2 delta = (gl_PointCoord - .5) * bead.y;
        vec2 along = axis * dot(delta, axis);
        float d = length(along / bead.w + (delta - along) * sqrt(bead.w));
        float t = bead.z;
        float edge = 1.0-smoothstep(bead.x-.58,bead.x+.58,d);
        float alpha = edge * min(1.0,bead.x*1.9) * (.1 + .9 * t);
        vec3 color=mix(vec3(.075,.075,.09),pigment.rgb,pigment.a);
        gl_FragColor=vec4(color*alpha,alpha);
      }`
    );
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    const data = new Float32Array(count * 11);
    for (const [name, n, offset] of [
      ['point', 4, 0],
      ['motion', 3, 16],
      ['prism', 4, 28],
    ]) {
      const id = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(id);
      gl.vertexAttribPointer(id, n, gl.FLOAT, false, 44, offset);
    }
    const scale = gl.getUniformLocation(program, 'scale');
    return (points) => {
      let i = 0;
      for (const p of points) {
        data[i++] = p.x + p.dx;
        data[i++] = p.y + p.dy;
        data[i++] = p.radius;
        data[i++] = p.light;
        data[i++] = p.axisX;
        data[i++] = p.axisY;
        data[i++] = p.stretch;
        data[i++] = p.color[0];
        data[i++] = p.color[1];
        data[i++] = p.color[2];
        data[i++] = p.prism;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(scale, canvas.width / size);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, count);
    };
  }

  // Browsers without WebGL use the same particle positions and simulation.
  function canvasRenderer() {
    const ctx = canvas.getContext('2d');
    return (points) => {
      const scale = canvas.width / size;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, size, size);
      for (const p of points) {
        const color = p.color.map((c, i) => Math.round(255 * ((i === 2 ? .09 : .075) * (1 - p.prism) + c * p.prism)));
        ctx.fillStyle = `rgba(${color.join(',')},${.1 + .9 * p.light})`;
        const x = p.x + p.dx,
          y = p.y + p.dy;
        ctx.beginPath();
        if (p.stretch === 1) ctx.arc(x, y, p.radius, 0, 2 * Math.PI);
        else
          ctx.ellipse(
            x,
            y,
            p.radius * p.stretch,
            p.radius / Math.sqrt(p.stretch),
            Math.atan2(p.axisY, p.axisX),
            0,
            2 * Math.PI
          );
        ctx.fill();
      }
    };
  }

  let points, paint, frame, last, target, pointer, press, loading, pulseStart;
  const maxStretch = 3.4;
  const pulseRadius = 180;
  const pulsePeriod = 1900;
  let inView = true;

  function deflect(p, cursor, gap) {
    // Keep the whole bead clear, even when its long axis points at the mouse.
    const a = p.x + p.dx - cursor.x,
      b = p.y + p.dy - cursor.y;
    const clearance = gap + maxStretch * p.radius;
    if (a * a + b * b >= clearance * clearance) return;
    const d = Math.sqrt(a * a + b * b);
    const u = d > 0.001 ? a / d : p.driftX,
      v = d > 0.001 ? b / d : p.driftY;
    p.dx += (clearance - d) * u;
    p.dy += (clearance - d) * v;
    // Redirect some inward momentum sideways so even a head-on impact
    // slides around the pointer instead of getting pinned in front of it.
    const inward = Math.min(0, p.vx * u + p.vy * v);
    const side = Math.sign(u * p.vy - v * p.vx) || Math.sign(p.driftX);
    const slide = -inward * side * 0.45;
    p.vx -= inward * u + slide * v;
    p.vy -= inward * v - slide * u;
  }

  // Work in image coordinates, keeping the opening close to a cursor's
  // width across different canvas sizes. A tap briefly opens a wider gap.
  function step(now) {
    frame = null;
    const dt = last ? Math.min(1.5, Math.max(0.1, (now - last) / 16.67)) : 1;
    last = now;
    if (press && now - press.time >= 300) press = null;
    const cursor = target || press;
    const opening = Math.min(43, Math.max(27, (10.5 * size) / canvas.clientWidth));
    const tap = press ? Math.sin((Math.PI * Math.max(0, now - press.time)) / 300) : 0;
    const gap = opening * (1 + 0.4 * tap);
    const reach = gap * 4.8;
    const start = pointer || cursor;
    const sx = cursor ? cursor.x - start.x : 0,
      sy = cursor ? cursor.y - start.y : 0;
    const travel = Math.sqrt(sx * sx + sy * sy);
    const nx = travel ? -sy / travel : 0,
      ny = travel ? sx / travel : 0;
    const damping = Math.exp(-0.36 * dt);
    if (!pointer) pulseStart = now;
    const phase = (2 * Math.PI * (now - pulseStart)) / pulsePeriod;
    const fade = 1 - Math.exp(-0.28 * dt);
    let moving = false;

    for (const p of points) {
      let pigment = 0;
      let x = 0,
        y = 0;
      if (cursor) {
        const a = p.x - cursor.x,
          b = p.y - cursor.y;
        const d2 = a * a + b * b;
        if (d2 < reach * reach) {
          // Fan out into a band of loose grains instead of piling up on a rim.
          const d = Math.sqrt(d2);
          const w = (1 - d / reach) ** 2;
          const drift = gap * w * (0.16 + 0.36 * p.mobility ** 3);
          const u = a + p.driftX * drift,
            v = b + p.driftY * drift;
          const push = (gap * (1.06 + 1.1 * p.mobility ** 3) + maxStretch * p.radius) * w;
          const length = Math.sqrt(u * u + v * v);
          x = (length > 0.001 ? u / length : p.driftX) * (d + push) - a;
          y = (length > 0.001 ? v / length : p.driftY) * (d + push) - b;
        }
        // A soft, pointer-sized patch. The outer rows rise a little later,
        // with the same pulse driving both their height and their pigment.
        if (d2 < pulseRadius * pulseRadius) {
          const distance = d2 / (pulseRadius * pulseRadius);
          const weight = (1 - distance) ** 2;
          const beat = press && !target ? tap : 0.5 - 0.5 * Math.cos(phase - distance * 2.4);
          pigment = weight * (0.34 + 0.66 * beat);
          y -= weight * beat * (10 + 5 * p.mobility);
          moving = true;
        }
        if (travel) {
          // Sweep the whole segment between frames. Even a fast pass splits
          // a row in two, giving each bead a sideways impulse as it passes.
          const along = -(a * sx + b * sy) / travel;
          if (along >= 0 && along < travel) {
            const across = a * nx + b * ny;
            const near = Math.max(0, 1 - Math.abs(across) / (gap * 2.25));
            const side = Math.sign(across + gap * 0.25 * p.driftX) || 1;
            const kick = side * near * Math.min(travel, gap) * (0.36 + 0.34 * p.mobility);
            p.vx += nx * kick;
            p.vy += ny * kick;
          }
        }
      }
      // Drop color outside the patch even during a fast stroke. On exit
      // let the last patch fade as the springs return to rest.
      if (cursor && !pigment) p.prism = 0;
      else if (pigment || p.prism) {
        p.prism += (pigment - p.prism) * fade;
        if (Math.abs(pigment - p.prism) < 0.004) p.prism = pigment;
        else moving = true;
      }
      if (!x && !y && !p.dx && !p.dy && !p.vx && !p.vy) continue;
      const oldX = p.dx,
        oldY = p.dy;
      const spring = 0.054 + 0.1 * p.mobility;
      p.vx = (p.vx + (x - p.dx) * spring * dt) * damping;
      p.vy = (p.vy + (y - p.dy) * spring * dt) * damping;
      p.dx += p.vx * dt;
      p.dy += p.vy * dt;

      if (cursor) deflect(p, cursor, gap);

      // Use the actual path, including contact, to stretch each moving bead.
      // As it slows, the remaining tension turns it along the edge of the gap.
      if (Math.abs(x - p.dx) + Math.abs(y - p.dy) + Math.abs(p.vx) + Math.abs(p.vy) > 0.035) {
        moving = true;
        p.axisX = (p.dx - oldX) / dt;
        p.axisY = (p.dy - oldY) / dt;
      } else {
        p.dx = x;
        p.dy = y;
        p.vx = p.vy = p.axisX = p.axisY = 0;
      }
      const flight = Math.sqrt(p.axisX * p.axisX + p.axisY * p.axisY);
      let bend = 0;
      if (cursor) {
        const a = p.x + p.dx - cursor.x,
          b = p.y + p.dy - cursor.y;
        const d = Math.sqrt(a * a + b * b);
        const strain = Math.min(1, Math.sqrt(p.dx * p.dx + p.dy * p.dy) / gap);
        bend = strain * Math.max(0, 1 - d / reach) * (1.2 + p.mobility * 2.4);
        const turn = ((a * p.axisY - b * p.axisX < 0 ? -1 : 1) * bend * 3) / d;
        p.axisX -= b * turn;
        p.axisY += a * turn;
      }
      p.stretch = Math.min(maxStretch, 1 + bend + flight * (0.17 + 0.13 * p.mobility));
    }
    pointer = target;
    paint(points);
    if (moving || press) wake();
    else last = null;
  }

  function wake() {
    if (points && !frame && !reduced.matches && !document.hidden && inView && canvas.clientWidth)
      frame = requestAnimationFrame(step);
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = last = target = pointer = press = null;
    if (!points) return;
    for (const p of points) {
      p.dx = p.dy = p.vx = p.vy = p.axisX = p.axisY = 0;
      p.stretch = 1;
      p.prism = 0;
    }
  }

  function show() {
    stop();
    if (document.hidden || !inView || !canvas.clientWidth) return;
    if (!points) {
      if (loading) return;
      loading = new Image();
      loading.onerror = () => {
        loading = null;
      };
      loading.onload = () => {
        if (document.hidden || !canvas.clientWidth) {
          loading = null;
          return;
        }
        points = sample(loading);
        loading = null;
        paint = renderer(points.length);
        show();
      };
      loading.src = 'optic.webp';
      return;
    }
    const side = Math.round(canvas.clientWidth * Math.min(3, devicePixelRatio));
    if (canvas.width !== side) canvas.width = canvas.height = side;
    paint(points);
    canvas.parentElement.classList.add('ready');
  }
  function locationOf(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) * size) / bounds.width,
      y: ((event.clientY - bounds.top) * size) / bounds.height,
    };
  }
  canvas.addEventListener('pointermove', (e) => {
    if (reduced.matches || e.pointerType === 'touch' || !points) return;
    target = locationOf(e);
    wake();
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (reduced.matches || !points) return;
    const point = locationOf(e);
    if (e.pointerType !== 'touch') target = point;
    press = { ...point, time: performance.now() };
    wake();
  });
  function release() {
    target = pointer = null;
    wake();
  }
  canvas.addEventListener('pointerleave', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    stop();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    paint = renderer(points.length);
    show();
  });
  reduced.addEventListener('change', show);
  window.addEventListener('resize', show);
  window.addEventListener('blur', release);
  window.addEventListener('pagehide', stop);
  window.addEventListener('glance:section', stop);
  document.addEventListener('visibilitychange', show);
  if (window.ResizeObserver) new ResizeObserver(show).observe(canvas);
  if (window.IntersectionObserver) new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    if (inView) show(); else stop();
  }).observe(canvas);
  show();
})();
