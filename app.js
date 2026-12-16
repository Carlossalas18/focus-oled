(() => {
  // --- Estado y Configuración Persistente ---
  const DEFAULT_CONFIG = {
    work: 25,
    short: 5,
    long: 15,
    cdHours: 1,
    cdMins: 0
  };

  let config = { ...DEFAULT_CONFIG, ...JSON.parse(localStorage.getItem('focus_oled_cfg') || '{}') };
  let mode = 'pomodoro'; // 'pomodoro' | 'countdown'
  let phase = 'work';    // 'work' | 'short' | 'long'
  let isRunning = false;
  let remainingSeconds = config.work * 60;
  let endTime = null;
  let timerInterval = null;
  let wakeLock = null;
  let pipWindow = null;

  // --- Elementos del DOM ---
  const appEl = document.getElementById('app');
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

  // --- 1. Formateo y Renderizado ---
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

  function updateDisplay() {
    const { text, hasHours } = formatTime(remainingSeconds);
    timeDisplay.textContent = text;
    timeDisplay.classList.toggle('has-hours', hasHours);
    document.title = `${text} — Focus OLED`;

    // Actualizar ventana flotante PiP si está abierta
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

  function setDurationFromState() {
    if (mode === 'pomodoro') {
      remainingSeconds = (config[phase] || 25) * 60;
    } else {
      const total = (config.cdHours * 3600) + (config.cdMins * 60);
      remainingSeconds = total > 0 ? total : 60;
    }
    updateDisplay();
  }

  // --- 2. Screen Wake Lock API (Pantalla siempre encendida) ---
  async function requestWakeLock() {
    if ('wakeLock' in navigator && isRunning) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => {
          wakeLock = null;
        });
      } catch (err) {
        // Silencioso si el sistema restringe el bloqueo por batería baja
      }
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

  // --- 3. Aviso Sonoro Elegante (Web Audio API) ---
  function playChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      // Acorde suave de campana (C5 + G5 + E6)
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

  // --- 4. Control del Temporizador (Precisión con Date.now) ---
  function startTimer() {
    if (isRunning) return;
    if (remainingSeconds <= 0) setDurationFromState();

    isRunning = true;
    endTime = Date.now() + remainingSeconds * 1000;
    appEl.dataset.running = 'true';
    toggleBtn.textContent = 'Pausar';
    statusHint.textContent = 'TOCA PARA PAUSAR';
    requestWakeLock();

    timerInterval = setInterval(() => {
      const diff = (endTime - Date.now()) / 1000;
      if (diff <= 0) {
        remainingSeconds = 0;
        updateDisplay();
        completeCycle();
      } else {
        remainingSeconds = diff;
        updateDisplay();
      }
    }, 200);
  }

  function pauseTimer() {
    if (!isRunning) return;
    isRunning = false;
    clearInterval(timerInterval);
    remainingSeconds = Math.max(0, (endTime - Date.now()) / 1000);
    appEl.dataset.running = 'false';
    toggleBtn.textContent = 'Reanudar';
    statusHint.textContent = 'PAUSADO — TOCA PARA SEGUIR';
    releaseWakeLock();
    updateDisplay();
  }

  function toggleTimer() {
    if (isRunning) pauseTimer();
    else startTimer();
  }

  function resetTimer() {
    isRunning = false;
    clearInterval(timerInterval);
    appEl.dataset.running = 'false';
    toggleBtn.textContent = 'Iniciar';
    statusHint.textContent = 'TOCA PARA INICIAR';
    releaseWakeLock();
    setDurationFromState();
  }

  function completeCycle() {
    isRunning = false;
    clearInterval(timerInterval);
    appEl.dataset.running = 'false';
    toggleBtn.textContent = 'Iniciar';
    statusHint.textContent = 'CICLO COMPLETADO';
    releaseWakeLock();
    playChime();
  }

  // --- 5. Document Picture-in-Picture (Ventana Flotante Escritorio) ---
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
        background: #000000;
        color: #ffffff;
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
      statusEl.style.cssText = 'margin-top: 8px; font-family: -apple-system, sans-serif; font-size: 10px; letter-spacing: 0.2em; color: #555555;';

      doc.body.append(timeEl, statusEl);
      doc.body.addEventListener('click', toggleTimer);

      updateDisplay();
    } catch (err) {
      console.error('Error abriendo ventana flotante:', err);
    }
  }

  // --- 6. Eventos de Interfaz ---
  clockArea.addEventListener('click', toggleTimer);
  clockArea.addEventListener('keydown', (e) => {
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      toggleTimer();
    }
  });

  toggleBtn.addEventListener('click', toggleTimer);
  resetBtn.addEventListener('click', resetTimer);
  pipBtn.addEventListener('click', openPiP);

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      modeBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      mode = btn.dataset.mode;
      phaseBar.classList.toggle('hidden', mode !== 'pomodoro');
      resetTimer();
    });
  });

  phaseBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      phaseBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      phase = btn.dataset.phase;
      resetTimer();
    });
  });

  // Configuración Modal
  settingsBtn.addEventListener('click', () => {
    document.getElementById('cfg-work').value = config.work;
    document.getElementById('cfg-short').value = config.short;
    document.getElementById('cfg-long').value = config.long;
    document.getElementById('cfg-cd-hours').value = config.cdHours;
    document.getElementById('cfg-cd-mins').value = config.cdMins;
    settingsDialog.showModal();
  });

  closeSettingsBtn.addEventListener('click', () => settingsDialog.close());
  testSoundBtn.addEventListener('click', playChime);

  settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    config = {
      work: Math.max(1, parseInt(document.getElementById('cfg-work').value, 10) || 25),
      short: Math.max(1, parseInt(document.getElementById('cfg-short').value, 10) || 5),
      long: Math.max(1, parseInt(document.getElementById('cfg-long').value, 10) || 15),
      cdHours: Math.max(0, parseInt(document.getElementById('cfg-cd-hours').value, 10) || 0),
      cdMins: Math.max(0, parseInt(document.getElementById('cfg-cd-mins').value, 10) || 0)
    };
    localStorage.setItem('focus_oled_cfg', JSON.stringify(config));
    settingsDialog.close();
    resetTimer();
  });

  // Registro del Service Worker para funcionamiento Offline
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Inicialización
  setDurationFromState();
})();