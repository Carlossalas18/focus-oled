(() => {
  // --- Estado y Configuración Persistente ---
  const DEFAULT_CONFIG = {
    work: 25,
    short: 5,
    long: 15,
    cdHours: 1,
    cdMins: 0,
    bgType: 'black',       // 'black' | 'polka' | 'watercolor' | 'mesh' | 'sunset' | 'custom'
    customBgData: '',      // Data URL de la galería (< 4 MB)
    clockColor: '#FFFFFF'  // Color de los números
  };

  let savedCfg = {};
  try {
    savedCfg = JSON.parse(localStorage.getItem('focus_oled_cfg') || '{}');
  } catch (_) {}

  let config = { ...DEFAULT_CONFIG, ...savedCfg };
  let draftBgType = config.bgType;
  let draftCustomBg = config.customBgData;
  let draftClockColor = config.clockColor;

  let mode = 'pomodoro'; // 'pomodoro' | 'countdown'
  let phase = 'work';    // 'work' | 'short' | 'long'

  function getDefaultDurationForKey(key) {
    if (key === 'work') return (config.work || 25) * 60;
    if (key === 'short') return (config.short || 5) * 60;
    if (key === 'long') return (config.long || 15) * 60;
    const total = (config.cdHours * 3600) + (config.cdMins * 60);
    return total > 0 ? total : 60;
  }

  // --- Estados Independientes por cada Temporizador ---
  const timers = {
    work: { remaining: getDefaultDurationForKey('work'), started: false, completed: false },
    short: { remaining: getDefaultDurationForKey('short'), started: false, completed: false },
    long: { remaining: getDefaultDurationForKey('long'), started: false, completed: false },
    countdown: { remaining: getDefaultDurationForKey('countdown'), started: false, completed: false }
  };

  function getActiveKey() {
    return mode === 'pomodoro' ? phase : 'countdown';
  }

  let isRunning = false;
  let endTime = null;
  let timerInterval = null;
  let wakeLock = null;
  let pipWindow = null;

  // --- Elementos del DOM ---
  const appEl = document.getElementById('app');
  const metaThemeColor = document.getElementById('meta-theme-color');
  const timeDisplay = document.getElementById('time-display');
  const statusHint = document.getElementById('status-hint');
  const toggleBtn = document.getElementById('toggle-btn');
  const resetBtn = document.getElementById('reset-btn');
  const clockArea = document.getElementById('clock-area');
  const modeBtns = document.querySelectorAll('.mode-btn');
  const phaseBar = document.getElementById('pomodoro-phases');
  const phaseBtns = document.querySelectorAll('.phase-btn');
  const pipBtn = document.getElementById('pip-btn');
  const settingsBtn = document.getElementById('settings-btn');
  const settingsDialog = document.getElementById('settings-dialog');
  const settingsForm = document.getElementById('settings-form');
  const closeSettingsBtn = document.getElementById('close-settings');
  const testSoundBtn = document.getElementById('test-sound-btn');

  // Elementos de Personalización (Estilo y Fondos)
  const bgSwatches = document.querySelectorAll('.bg-swatch[data-bg]');
  const customBgTile = document.getElementById('custom-bg-tile');
  const bgFileInput = document.getElementById('bg-file-input');
  const uploadFeedback = document.getElementById('upload-feedback');
  const colorDots = document.querySelectorAll('.color-dot');

  const BG_CLASSES = ['bg-black', 'bg-polka', 'bg-watercolor', 'bg-mesh', 'bg-sunset', 'bg-custom'];
  const THEME_META_COLORS = {
    black: '#000000',
    polka: '#FDF9C4',
    watercolor: '#CBE8F8',
    mesh: '#E1BEE7',
    sunset: '#F6D3E0',
    custom: '#000000'
  };

  // --- 1. Aplicación de Tema, Fondos y Color ---
  function applyAppearance(bgType, customData, clockColor) {
    appEl.classList.remove(...BG_CLASSES);
    appEl.style.backgroundImage = '';

    if (bgType === 'custom' && customData) {
      appEl.classList.add('bg-custom');
      appEl.style.backgroundImage = `url("${customData}")`;
    } else {
      const validBg = BG_CLASSES.includes(`bg-${bgType}`) ? bgType : 'black';
      appEl.classList.add(`bg-${validBg}`);
    }

    const isLightTheme = bgType !== 'black';
    appEl.dataset.theme = isLightTheme ? 'light' : 'dark';

    document.documentElement.style.setProperty('--clock-color', clockColor || '#FFFFFF');

    if (metaThemeColor) {
      metaThemeColor.setAttribute('content', THEME_META_COLORS[bgType] || '#000000');
    }

    syncPiPAppearance(bgType, clockColor);
  }

  function syncPiPAppearance(activeBg = config.bgType, activeColor = config.clockColor) {
    if (!pipWindow || pipWindow.closed) return;
    const doc = pipWindow.document;
    const computed = getComputedStyle(appEl);

    doc.body.style.backgroundColor = computed.backgroundColor;
    doc.body.style.backgroundImage = computed.backgroundImage;
    doc.body.style.backgroundSize = activeBg === 'polka' ? '36px 36px' : computed.backgroundSize;
    doc.body.style.backgroundPosition = activeBg === 'polka' ? '0 0, 18px 18px' : computed.backgroundPosition;
    doc.body.style.backgroundRepeat = activeBg === 'custom' ? 'no-repeat' : 'repeat';

    const pipTime = doc.getElementById('pip-time');
    const pipStatus = doc.getElementById('pip-status');
    const isLight = activeBg !== 'black';

    if (pipTime) {
      pipTime.style.color = activeColor;
      pipTime.style.textShadow = isLight ? '0 2px 12px rgba(0, 0, 0, 0.25)' : 'none';
    }
    if (pipStatus) {
      pipStatus.style.color = isLight ? 'rgba(30, 30, 30, 0.75)' : '#555555';
    }
  }

  function syncModalSelectionUI() {
    bgSwatches.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.bg === draftBgType);
    });

    if (draftCustomBg) {
      customBgTile.style.backgroundImage = `url("${draftCustomBg}")`;
      customBgTile.classList.toggle('active', draftBgType === 'custom');
    } else {
      customBgTile.style.backgroundImage = '';
      customBgTile.classList.remove('active');
    }

    colorDots.forEach((dot) => {
      dot.classList.toggle('active', dot.dataset.color.toUpperCase() === draftClockColor.toUpperCase());
    });
  }

  // --- 2. Formateo, Indicadores de Pestaña y Renderizado ---
  function formatTime(totalSecs) {
    const secs = Math.max(0, Math.ceil(totalSecs));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;

    const pad = (n) => String(n).padStart(2, '0');
    if (h > 0) {
      return { text: `${pad(h)}:${pad(m)}:${pad(s)}`, hasHours: true };
    }
    return { text: `${pad(m)}:${pad(s)}`, hasHours: false };
  }

  function updateTabIndicators() {
    const activeKey = getActiveKey();

    phaseBtns.forEach((btn) => {
      const p = btn.dataset.phase;
      btn.classList.toggle('has-progress', p !== activeKey && timers[p].started && !timers[p].completed);
    });

    const hasPomodoroProgress = ['work', 'short', 'long'].some(
      (k) => k !== activeKey && timers[k].started && !timers[k].completed
    );
    const hasCountdownProgress = activeKey !== 'countdown' && timers.countdown.started && !timers.countdown.completed;

    modeBtns.forEach((btn) => {
      if (btn.dataset.mode === 'pomodoro') {
        btn.classList.toggle('has-progress', mode !== 'pomodoro' && hasPomodoroProgress);
      } else {
        btn.classList.toggle('has-progress', mode !== 'countdown' && hasCountdownProgress);
      }
    });
  }

  function updateDisplay() {
    const current = timers[getActiveKey()];
    const { text, hasHours } = formatTime(current.remaining);
    timeDisplay.textContent = text;
    timeDisplay.classList.toggle('has-hours', hasHours);
    document.title = `${text} — Focus OLED`;

    if (pipWindow && !pipWindow.closed) {
      const pipTime = pipWindow.document.getElementById('pip-time');
      const pipStatus = pipWindow.document.getElementById('pip-status');
      if (pipTime) {
        pipTime.textContent = text;
        pipTime.style.fontSize = hasHours ? '22vw' : '31vw';
      }
      if (pipStatus) {
        pipStatus.textContent = isRunning ? 'EN MARCHA' : 'PAUSADO';
      }
    }
  }

  function syncUIFromActiveTimer() {
    const current = timers[getActiveKey()];
    appEl.dataset.running = isRunning ? 'true' : 'false';

    if (isRunning) {
      toggleBtn.textContent = 'Pausar';
      statusHint.textContent = 'TOCA PARA PAUSAR';
    } else if (current.completed) {
      toggleBtn.textContent = 'Iniciar';
      statusHint.textContent = 'CICLO COMPLETADO';
    } else if (current.started) {
      toggleBtn.textContent = 'Reanudar';
      statusHint.textContent = 'PAUSADO — TOCA PARA SEGUIR';
    } else {
      toggleBtn.textContent = 'Iniciar';
      statusHint.textContent = 'TOCA PARA INICIAR';
    }

    updateTabIndicators();
    updateDisplay();
  }

  // --- 3. Screen Wake Lock API (Pantalla siempre encendida) ---
  async function requestWakeLock() {
    if ('wakeLock' in navigator && isRunning) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => {
          wakeLock = null;
        });
      } catch (_) {}
    }
  }

  async function releaseWakeLock() {
    if (wakeLock) {
      try {
        await wakeLock.release();
        wakeLock = null;
      } catch (_) {}
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isRunning) {
      requestWakeLock();
    }
  });

  // --- 4. Aviso Sonoro Elegante (Web Audio API) ---
  function playChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      const frequencies = [523.25, 783.99, 1318.51];
      frequencies.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);

        gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.14 / (idx + 1), now + idx * 0.14 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 1.8);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 1.85);
      });
    } catch (_) {}
  }

  // --- 5. Control del Temporizador (Con estados independientes) ---
  function startTimer() {
    if (isRunning) return;
    const key = getActiveKey();
    const current = timers[key];

    if (current.remaining <= 0 || current.completed) {
      current.remaining = getDefaultDurationForKey(key);
      current.completed = false;
    }

    current.started = true;
    isRunning = true;
    endTime = Date.now() + current.remaining * 1000;
    requestWakeLock();
    syncUIFromActiveTimer();

    timerInterval = setInterval(() => {
      const activeTimer = timers[getActiveKey()];
      const diff = (endTime - Date.now()) / 1000;
      if (diff <= 0) {
        activeTimer.remaining = 0;
        completeCycle();
      } else {
        activeTimer.remaining = diff;
        updateDisplay();
      }
    }, 200);
  }

  function pauseTimer() {
    if (!isRunning) return;
    const current = timers[getActiveKey()];
    isRunning = false;
    clearInterval(timerInterval);
    current.remaining = Math.max(0, (endTime - Date.now()) / 1000);
    releaseWakeLock();
    syncUIFromActiveTimer();
  }

  function toggleTimer() {
    if (isRunning) pauseTimer();
    else startTimer();
  }

  // Solo reinicia el temporizador activo cuando el usuario lo pulsa explícitamente
  function resetCurrentTimer() {
    isRunning = false;
    clearInterval(timerInterval);
    releaseWakeLock();

    const key = getActiveKey();
    timers[key] = {
      remaining: getDefaultDurationForKey(key),
      started: false,
      completed: false
    };

    syncUIFromActiveTimer();
  }

  function completeCycle() {
    isRunning = false;
    clearInterval(timerInterval);
    releaseWakeLock();

    const key = getActiveKey();
    timers[key] = {
      remaining: 0,
      started: false,
      completed: true
    };

    syncUIFromActiveTimer();
    playChime();
  }

  // --- 6. Document Picture-in-Picture (Ventana Flotante Escritorio) ---
  if ('documentPictureInPicture' in window) {
    pipBtn.classList.remove('hidden');
  }

  async function openPiP() {
    if (!('documentPictureInPicture' in window)) return;

    if (pipWindow && !pipWindow.closed) {
      pipWindow.close();
      return;
    }

    try {
      pipWindow = await window.documentPictureInPicture.requestWindow({
        width: 320,
        height: 160
      });

      const doc = pipWindow.document;
      doc.body.style.cssText = `
        margin: 0;
        width: 100vw;
        height: 100vh;
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
        cursor: pointer;
        user-select: none;
        overflow: hidden;
      `;

      const timeEl = doc.createElement('div');
      timeEl.id = 'pip-time';
      timeEl.style.cssText = 'font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1; letter-spacing: -0.04em;';

      const statusEl = doc.createElement('div');
      statusEl.id = 'pip-status';
      statusEl.style.cssText = 'margin-top: 8px; font-family: -apple-system, sans-serif; font-size: 10px; font-weight: 600; letter-spacing: 0.2em;';

      doc.body.append(timeEl, statusEl);
      doc.body.addEventListener('click', toggleTimer);

      syncPiPAppearance();
      updateDisplay();
    } catch (err) {
      console.error('Error abriendo ventana flotante:', err);
    }
  }

  // --- 7. Eventos de Interfaz y Cambio de Pestañas sin Reinicio ---
  clockArea.addEventListener('click', toggleTimer);
  clockArea.addEventListener('keydown', (e) => {
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      toggleTimer();
    }
  });

  toggleBtn.addEventListener('click', toggleTimer);
  resetBtn.addEventListener('click', resetCurrentTimer);
  pipBtn.addEventListener('click', openPiP);

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextMode = btn.dataset.mode;
      if (nextMode === mode) return;

      // Pausar automáticamente el modo actual conservando sus minutos/segundos exactos
      if (isRunning) pauseTimer();

      modeBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      mode = nextMode;
      phaseBar.classList.toggle('hidden', mode !== 'pomodoro');

      syncUIFromActiveTimer();
    });
  });

  phaseBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextPhase = btn.dataset.phase;
      if (nextPhase === phase) return;

      // Pausar automáticamente la fase actual conservando su progreso en memoria
      if (isRunning) pauseTimer();

      phaseBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      phase = nextPhase;

      syncUIFromActiveTimer();
    });
  });

  // Selección de miniaturas de fondo (previsualización inmediata)
  bgSwatches.forEach((btn) => {
    btn.addEventListener('click', () => {
      draftBgType = btn.dataset.bg;
      uploadFeedback.classList.add('hidden');
      syncModalSelectionUI();
      applyAppearance(draftBgType, draftCustomBg, draftClockColor);
    });
  });

  // Subida de foto propia (< 4 MB)
  bgFileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    const maxBytes = 4 * 1024 * 1024;
    if (file.size > maxBytes) {
      uploadFeedback.textContent = 'La imagen supera los 4 MB. Elige una más ligera.';
      uploadFeedback.classList.remove('hidden');
      bgFileInput.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      draftCustomBg = reader.result;
      draftBgType = 'custom';
      uploadFeedback.textContent = 'Foto cargada. Pulsa Guardar para conservarla.';
      uploadFeedback.classList.remove('hidden');
      syncModalSelectionUI();
      applyAppearance(draftBgType, draftCustomBg, draftClockColor);
    };
    reader.readAsDataURL(file);
  });

  // Selección de color de números (previsualización inmediata)
  colorDots.forEach((dot) => {
    dot.addEventListener('click', () => {
      draftClockColor = dot.dataset.color;
      syncModalSelectionUI();
      applyAppearance(draftBgType, draftCustomBg, draftClockColor);
    });
  });

  // Apertura y cierre del Modal de Ajustes
  settingsBtn.addEventListener('click', () => {
    document.getElementById('cfg-work').value = config.work;
    document.getElementById('cfg-short').value = config.short;
    document.getElementById('cfg-long').value = config.long;
    document.getElementById('cfg-cd-hours').value = config.cdHours;
    document.getElementById('cfg-cd-mins').value = config.cdMins;

    draftBgType = config.bgType;
    draftCustomBg = config.customBgData;
    draftClockColor = config.clockColor;
    uploadFeedback.classList.add('hidden');
    syncModalSelectionUI();
    settingsDialog.showModal();
  });

  function cancelSettings() {
    settingsDialog.close();
    applyAppearance(config.bgType, config.customBgData, config.clockColor);
  }

  closeSettingsBtn.addEventListener('click', cancelSettings);
  settingsDialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    cancelSettings();
  });

  testSoundBtn.addEventListener('click', playChime);

  settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const prevWork = config.work;
    const prevShort = config.short;
    const prevLong = config.long;
    const prevHours = config.cdHours;
    const prevMins = config.cdMins;

    const nextConfig = {
      work: Math.max(1, parseInt(document.getElementById('cfg-work').value, 10) || 25),
      short: Math.max(1, parseInt(document.getElementById('cfg-short').value, 10) || 5),
      long: Math.max(1, parseInt(document.getElementById('cfg-long').value, 10) || 15),
      cdHours: Math.max(0, parseInt(document.getElementById('cfg-cd-hours').value, 10) || 0),
      cdMins: Math.max(0, parseInt(document.getElementById('cfg-cd-mins').value, 10) || 0),
      bgType: draftBgType,
      customBgData: draftCustomBg,
      clockColor: draftClockColor
    };

    try {
      localStorage.setItem('focus_oled_cfg', JSON.stringify(nextConfig));
    } catch (_) {
      nextConfig.bgType = nextConfig.bgType === 'custom' ? 'black' : nextConfig.bgType;
      nextConfig.customBgData = '';
      localStorage.setItem('focus_oled_cfg', JSON.stringify(nextConfig));
      alert('La foto era demasiado pesada para la memoria del navegador. Se guardó el resto de ajustes.');
    }

    config = nextConfig;
    applyAppearance(config.bgType, config.customBgData, config.clockColor);
    settingsDialog.close();

    // Actualizar únicamente los temporizadores cuya duración haya sido modificada
    if (prevWork !== config.work) {
      if (isRunning && getActiveKey() === 'work') pauseTimer();
      timers.work = { remaining: getDefaultDurationForKey('work'), started: false, completed: false };
    }
    if (prevShort !== config.short) {
      if (isRunning && getActiveKey() === 'short') pauseTimer();
      timers.short = { remaining: getDefaultDurationForKey('short'), started: false, completed: false };
    }
    if (prevLong !== config.long) {
      if (isRunning && getActiveKey() === 'long') pauseTimer();
      timers.long = { remaining: getDefaultDurationForKey('long'), started: false, completed: false };
    }
    if (prevHours !== config.cdHours || prevMins !== config.cdMins) {
      if (isRunning && getActiveKey() === 'countdown') pauseTimer();
      timers.countdown = { remaining: getDefaultDurationForKey('countdown'), started: false, completed: false };
    }

    syncUIFromActiveTimer();
  });

  // Registro del Service Worker para funcionamiento Offline
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Inicialización
  applyAppearance(config.bgType, config.customBgData, config.clockColor);
  syncUIFromActiveTimer();
})();