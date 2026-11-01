const MIN_HOURS = 1;
const MAX_HOURS = 12;

function clampHours(value) {
  return Math.max(MIN_HOURS, Math.min(MAX_HOURS, Math.round(Number(value) || 1)));
}

function formatTime(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':');
}

export function initBreakTimer() {
  const input = document.getElementById('break-interval-hours');
  const countdown = document.getElementById('break-countdown');
  const toggleButton = document.getElementById('break-toggle');
  const resetButton = document.getElementById('break-reset');
  const status = document.getElementById('break-status');
  const panel = document.querySelector('.break-panel');
  if (!input || !countdown || !toggleButton || !resetButton || !status || !panel) return;

  try {
    const savedHours = window.localStorage.getItem('cybernet-break-interval-hours');
    if (savedHours) input.value = String(clampHours(savedHours));
  } catch {
    // The hourly default remains available when storage is disabled.
  }

  let intervalHours = clampHours(input.value);
  let remainingSeconds = intervalHours * 3600;
  let endAt = 0;
  let timer = null;
  let isPaused = false;
  let isBreakDue = false;
  let alertTimeout = null;
  let lastPublishedState = '';

  const render = () => {
    countdown.textContent = formatTime(remainingSeconds);
    const state = {
      secondsLeft: remainingSeconds,
      active: Boolean(timer),
      breakDue: isBreakDue,
      status: status.textContent,
    };
    const signature = JSON.stringify(state);
    if (signature !== lastPublishedState) {
      lastPublishedState = signature;
      window.cyberSystem?.updateBreakState?.(state);
    }
  };

  const setIntervalHours = () => {
    intervalHours = clampHours(input.value);
    input.value = String(intervalHours);
    remainingSeconds = intervalHours * 3600;
    isPaused = false;
    panel.classList.remove('break-complete');
    status.textContent = `REPEAT // EVERY ${intervalHours} HOUR${intervalHours === 1 ? '' : 'S'}`;
    toggleButton.textContent = 'START REMINDERS';
    render();
    try {
      window.localStorage.setItem('cybernet-break-interval-hours', String(intervalHours));
    } catch {
      // The selected interval remains active for this session.
    }
  };

  const remind = () => {
    panel.classList.add('break-complete');
    isBreakDue = true;
    status.textContent = 'BREAK TIME // REST YOUR EYES';
    window.cyberSystem?.notifyBreakComplete?.();
    window.clearTimeout(alertTimeout);
    alertTimeout = window.setTimeout(() => {
      panel.classList.remove('break-complete');
      isBreakDue = false;
      if (timer) status.textContent = `NEXT BREAK // ${intervalHours}H CYCLE`;
      render();
    }, 12000);
  };

  const tick = () => {
    remainingSeconds = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
    if (remainingSeconds === 0) {
      remind();
      remainingSeconds = intervalHours * 3600;
      endAt = Date.now() + remainingSeconds * 1000;
    }
    render();
  };

  input.addEventListener('input', () => {
    if (timer) return;
    intervalHours = clampHours(input.value);
    remainingSeconds = intervalHours * 3600;
    isPaused = false;
    status.textContent = `REPEAT // EVERY ${intervalHours} HOUR${intervalHours === 1 ? '' : 'S'}`;
    toggleButton.textContent = 'START REMINDERS';
    render();
  });
  input.addEventListener('change', setIntervalHours);

  toggleButton.addEventListener('click', () => {
    if (timer) {
      remainingSeconds = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      window.clearInterval(timer);
      timer = null;
      isPaused = true;
      input.disabled = false;
      toggleButton.textContent = 'RESUME';
      status.textContent = 'REMINDERS PAUSED';
      render();
      return;
    }

    if (!isPaused || remainingSeconds <= 0) {
      intervalHours = clampHours(input.value);
      remainingSeconds = intervalHours * 3600;
      panel.classList.remove('break-complete');
    }
    isPaused = false;
    endAt = Date.now() + remainingSeconds * 1000;
    input.disabled = true;
    toggleButton.textContent = 'PAUSE';
    status.textContent = `NEXT BREAK // ${intervalHours}H CYCLE`;
    timer = window.setInterval(tick, 250);
    tick();
  });

  resetButton.addEventListener('click', () => {
    window.clearInterval(timer);
    window.clearTimeout(alertTimeout);
    timer = null;
    isPaused = false;
    intervalHours = clampHours(input.value);
    remainingSeconds = intervalHours * 3600;
    input.disabled = false;
    panel.classList.remove('break-complete');
    isBreakDue = false;
    status.textContent = `REPEAT // EVERY ${intervalHours} HOUR${intervalHours === 1 ? '' : 'S'}`;
    toggleButton.textContent = 'START REMINDERS';
    render();
  });

  input.value = String(intervalHours);
  status.textContent = `REPEAT // EVERY ${intervalHours} HOUR${intervalHours === 1 ? '' : 'S'}`;
  render();
}
