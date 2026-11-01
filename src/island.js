function formatCountdown(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [hours, minutes, remainder].map((part) => String(part).padStart(2, '0')).join(':');
}

export function initIsland() {
  document.body.dataset.windowMode = 'island';
  const clock = document.getElementById('island-clock');
  const cityLabel = document.getElementById('island-city');
  const status = document.getElementById('island-status');
  const countdown = document.getElementById('island-countdown');
  const view = document.querySelector('.island-view');
  let endAt = null;
  let pausedSeconds = 3600;
  let isActive = false;
  const cities = {
    'Asia/Kolkata': 'BENGALURU',
    'Europe/London': 'LONDON',
    'America/New_York': 'NEW YORK',
    'America/Los_Angeles': 'LOS ANGELES',
    'Asia/Tokyo': 'TOKYO',
    'Asia/Dubai': 'DUBAI',
    'Asia/Singapore': 'SINGAPORE',
    'Australia/Sydney': 'SYDNEY',
  };
  let selectedTimeZone = 'Asia/Kolkata';

  const setTheme = (theme) => {
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
  };
  try {
    setTheme(window.localStorage.getItem('cybernet-theme'));
  } catch {
    setTheme('dark');
  }
  window.cyberSystem?.onThemeChanged?.(setTheme);

  const setTimezone = (zone) => {
    selectedTimeZone = cities[zone] ? zone : 'Asia/Kolkata';
    if (cityLabel) cityLabel.textContent = cities[selectedTimeZone];
    updateClock();
  };
  const updateClock = () => {
    if (clock) clock.textContent = new Intl.DateTimeFormat(undefined, {
      hour: '2-digit', minute: '2-digit', timeZone: selectedTimeZone,
    }).format(new Date());
  };
  try {
    setTimezone(window.localStorage.getItem('cybernet-timezone'));
  } catch {
    setTimezone('Asia/Kolkata');
  }
  window.cyberSystem?.onTimezoneChanged?.(setTimezone);

  const updateCountdown = () => {
    if (isActive && endAt) pausedSeconds = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
    if (countdown) countdown.textContent = formatCountdown(pausedSeconds);
  };

  window.cyberSystem?.onBreakState?.((state) => {
    isActive = Boolean(state.active);
    pausedSeconds = Math.max(0, Number(state.secondsLeft) || 0);
    endAt = isActive ? Date.now() + pausedSeconds * 1000 : null;
    if (status) status.textContent = state.status || 'BREAK REMINDER // READY';
    view?.classList.toggle('break-active', Boolean(state.breakDue));
    updateCountdown();
  });

  const restore = () => window.cyberSystem?.restoreWidget?.(true);
  document.getElementById('island-restore')?.addEventListener('click', restore);
  view?.setAttribute('title', 'Drag to move • select the arrow to restore');
  updateClock();
  updateCountdown();
  window.setInterval(updateClock, 1000);
  window.setInterval(updateCountdown, 1000);
}
