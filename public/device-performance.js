(() => {
  if (window.__mfhryDevicePerformanceLoaded || location.pathname.startsWith('/games/')) return;
  window.__mfhryDevicePerformanceLoaded = true;

  const SCRIPT_ID = 'mfhry-device-performance';
  const script = document.currentScript;
  if (script) script.id = SCRIPT_ID;

  const optedOut = navigator.doNotTrack === '1' ||
    navigator.globalPrivacyControl === true ||
    !window.crypto?.getRandomValues ||
    !window.requestAnimationFrame;
  if (optedOut) {
    window.dispatchEvent(new CustomEvent('mfhry:performance', { detail: { optedOut: true } }));
    return;
  }

  let stored;
  try { stored = JSON.parse(localStorage.getItem('mfhry_device_bench') || 'null'); } catch {}
  const due = !stored || Date.now() - Number(stored.updated || 0) > 86_400_000;

  const save = (value) => {
    try { localStorage.setItem('mfhry_device_bench', JSON.stringify(value)); } catch {}
  };

  const emit = (detail) => {
    window.dispatchEvent(new CustomEvent('mfhry:performance', { detail }));
  };

  const getVisitor = () => {
    try {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      const id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('mfhry_device_id', id);
      return id;
    } catch {
      return '';
    }
  };

  async function cpuTest() {
    let x = 2166136261;
    let operations = 0;
    const start = performance.now();
    const deadline = start + 140;
    do {
      for (let i = 0; i < 4096; i++) {
        x = Math.imul(x ^ (x >>> 16), 2246822519) >>> 0;
      }
      operations += 4096;
    } while (performance.now() < deadline);
    const elapsed = performance.now() - start;
    globalThis.__mfhryDeviceCpuCheck = x;
    return Math.round(operations / elapsed);
  }

  async function frameTest() {
    const frames = [];
    let previous = 0;
    await new Promise(resolve => {
      const sample = now => {
        if (document.visibilityState !== 'visible') {
          resolve(false);
          return;
        }
        if (previous) frames.push(now - previous);
        previous = now;
        if (frames.length >= 75) {
          resolve(true);
          return;
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    if (frames.length <= 15) return null;
    const intervals = frames.slice(10);
    const elapsed = intervals.reduce((a, b) => a + b, 0);
    if (!elapsed) return null;
    const sorted = intervals.slice().sort((a, b) => a - b);
    const slow = sorted.slice(Math.floor(sorted.length * 0.9));
    return {
      fps: Math.round(1000 / (elapsed / intervals.length)),
      jank: Math.round(slow.reduce((a, b) => a + b, 0) / slow.length),
    };
  }

  async function run() {
    if (document.visibilityState !== 'visible') return;
    emit({ running: true });
    const cpu = await cpuTest();
    const frames = await frameTest();
    if (!frames) return;
    const cores = Number(navigator.hardwareConcurrency || 0);
    const memory = Number(navigator.deviceMemory || 0);
    let tier = 'medium';
    if (cpu < 25_000 || frames.fps < 32 || (cores > 0 && cores <= 2) || (memory > 0 && memory <= 2)) {
      tier = 'weak';
    } else if (cpu >= 75_000 && frames.fps >= 50 && (cores >= 6 || memory >= 8)) {
      tier = 'strong';
    }
    const mobile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const result = { cpu, fps: frames.fps, jank: frames.jank, cores, memory, mobile, tier };
    const recorded = { visitor: getVisitor(), ...result, updated: Date.now() };
    save(recorded);
    emit(recorded);
    const body = JSON.stringify(recorded);
    try {
      if (navigator.sendBeacon) navigator.sendBeacon('/api/device-performance', new Blob([body], { type: 'application/json' }));
      else await fetch('/api/device-performance', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true });
    } catch {}
  }

  if (stored?.tier && stored?.visitor) emit(stored);
  let scheduled = false;
  const start = () => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
    if (!due) return;
    setTimeout(run, 0);
    }, 1400);
  };

  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && due) start();
  });
})();
