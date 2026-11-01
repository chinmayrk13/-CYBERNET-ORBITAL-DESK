import './style.css';
import { initMusicAnalyzer } from './music-analyzer.js';
import { initSystemHud } from './hud.js';
import { initBreakTimer } from './break-timer.js';
import { initIsland } from './island.js';

const TIME_ZONES = [
  { zone: 'Asia/Kolkata', city: 'BENGALURU' },
  { zone: 'Europe/London', city: 'LONDON' },
  { zone: 'America/New_York', city: 'NEW YORK' },
  { zone: 'America/Los_Angeles', city: 'LOS ANGELES' },
  { zone: 'Asia/Tokyo', city: 'TOKYO' },
  { zone: 'Asia/Dubai', city: 'DUBAI' },
  { zone: 'Asia/Singapore', city: 'SINGAPORE' },
  { zone: 'Australia/Sydney', city: 'SYDNEY' },
];

window.addEventListener('DOMContentLoaded', () => {
  if (new URLSearchParams(window.location.search).get('mode') === 'island') {
    initIsland();
    return;
  }
  document.body.dataset.windowMode = 'main';
  const profileOverlay = document.getElementById('profile-onboarding');
  const profileForm = document.getElementById('profile-form');
  const profileNameInput = document.getElementById('profile-display-name');
  const profileUsernameInput = document.getElementById('profile-username');
  const profilePassphraseInput = document.getElementById('profile-passphrase');
  const profileTitle = document.getElementById('profile-title');
  const profileNameDisplay = document.getElementById('profile-name-display');
  const profileCancel = document.getElementById('profile-cancel');
  const profileFeedback = document.getElementById('profile-feedback');
  const profileServerUrl = document.getElementById('profile-server-url');
  const profileDisplayLabel = document.getElementById('profile-display-label');
  let profile = null;
  let cachedProfile = null;
  let authMode = 'login';
  let remoteAuthEnabled = false;
  const readProfile = () => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('cybernet-profile') || 'null');
      if (saved && typeof saved.displayName === 'string' && typeof saved.username === 'string') return saved;
    } catch { /* Show the profile form when no valid profile is stored. */ }
    return null;
  };
  const editProfile = () => {
    profileTitle.textContent = profile ? 'Switch local account.' : cachedProfile ? 'Sign in to your orbital desk.' : 'Welcome to your orbital desk.';
    profileNameInput.value = cachedProfile?.displayName || '';
    profileUsernameInput.value = cachedProfile?.username || '';
    profilePassphraseInput.value = '';
    profileFeedback.textContent = '';
    profileCancel.hidden = !profile;
    profileCancel.textContent = profile ? 'SIGN OUT' : 'CANCEL';
    profileOverlay.hidden = false;
    if (authMode === 'register') profileNameInput.focus();
    else profileUsernameInput.focus();
  };
  const setAuthMode = (mode) => {
    authMode = mode;
    const isRegistering = mode === 'register';
    profileDisplayLabel.hidden = !isRegistering;
    profileNameInput.hidden = !isRegistering;
    profileNameInput.disabled = !isRegistering;
    profileNameInput.required = isRegistering;
    profilePassphraseInput.autocomplete = isRegistering ? 'new-password' : 'current-password';
    document.getElementById('profile-intro').textContent = remoteAuthEnabled
      ? (isRegistering ? 'Create a shared Cybernet account. Successful sign-ins are recorded on your server.' : 'Sign in with your shared Cybernet account.')
      : (isRegistering ? 'Create a local account for this computer. Login counts stay on this device.' : 'Sign in to continue, or switch to account creation for this computer.');
    document.getElementById('profile-submit').textContent = isRegistering ? 'CREATE ACCOUNT' : 'SIGN IN';
    document.getElementById('profile-mode-toggle').textContent = isRegistering ? 'I ALREADY HAVE AN ACCOUNT' : 'CREATE A LOCAL ACCOUNT';
  };
  const applyProfile = (authenticatedProfile) => {
    profile = authenticatedProfile;
    cachedProfile = authenticatedProfile;
    profileNameDisplay.textContent = authenticatedProfile.displayName.toUpperCase();
    profileNameDisplay.title = `@${authenticatedProfile.username}`;
    try { window.localStorage.setItem('cybernet-profile', JSON.stringify(authenticatedProfile)); } catch { /* Keep the profile for this session. */ }
    profileOverlay.hidden = true;
    const captureButton = document.getElementById('audio-system-toggle');
    if (captureButton && captureButton.textContent !== 'STOP CAPTURE' && !captureButton.disabled) captureButton.click();
  };
  cachedProfile = readProfile();
  setAuthMode('login');
  editProfile();
  Promise.all([window.cyberSystem?.getAuthStatus?.(), window.cyberSystem?.getAuthServerUrl?.()]).then(([authState, serverUrl]) => {
    remoteAuthEnabled = Boolean(authState?.remote || serverUrl);
    if (profileServerUrl) profileServerUrl.value = serverUrl || '';
    if (authState?.message) profileFeedback.textContent = authState.message;
    setAuthMode(authState?.hasAccounts ? 'login' : 'register');
    if (!authState?.hasAccounts) editProfile();
  }).catch(() => { profileFeedback.textContent = 'Local sign-in requires the Electron app.'; });
  document.getElementById('profile-open')?.addEventListener('click', editProfile);
  document.getElementById('profile-mode-toggle')?.addEventListener('click', () => {
    setAuthMode(authMode === 'login' ? 'register' : 'login');
    profileFeedback.textContent = '';
    if (authMode === 'register') profileNameInput.focus();
    else profileUsernameInput.focus();
  });
  profileCancel?.addEventListener('click', () => {
    if (profile) {
      const captureButton = document.getElementById('audio-system-toggle');
      if (captureButton?.textContent === 'STOP CAPTURE') captureButton.click();
      profile = null;
      editProfile();
    } else {
      profileOverlay.hidden = true;
    }
  });
  profileForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const displayName = profileNameInput.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    const username = profileUsernameInput.value.trim().replace(/^@/, '').slice(0, 24);
    if (!/^[A-Za-z0-9_]{2,24}$/.test(username)) {
      profileFeedback.textContent = 'Use 2–24 letters, numbers, or underscores for your username.';
      return;
    }
    const submit = document.getElementById('profile-submit');
    submit.disabled = true;
    profileFeedback.textContent = authMode === 'register' ? 'Creating your account…' : 'Signing in…';
    try {
      const savedServer = await window.cyberSystem?.setAuthServerUrl?.(profileServerUrl?.value || '');
      if (!savedServer?.ok) {
        profileFeedback.textContent = savedServer?.message || 'Could not save the shared server address.';
        return;
      }
      remoteAuthEnabled = Boolean(savedServer.url);
      setAuthMode(authMode);
      const result = authMode === 'register'
        ? await window.cyberSystem?.registerLocalAccount?.({ displayName, username, passphrase: profilePassphraseInput.value })
        : await window.cyberSystem?.loginLocalAccount?.({ username, passphrase: profilePassphraseInput.value });
      if (!result?.ok) {
        profileFeedback.textContent = result?.message || 'Local sign-in is available in the Electron app.';
        return;
      }
      applyProfile(result.profile);
    } catch (error) {
      profileFeedback.textContent = `Could not sign in: ${error.message || error}`;
    } finally {
      submit.disabled = false;
    }
  });
  window.addEventListener('error', (event) => {
    window.cyberSystem?.reportRuntimeError?.(event.message || 'Unknown renderer error');
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason?.stack || event.reason?.message || event.reason || 'Unhandled promise rejection';
    window.cyberSystem?.reportRuntimeError?.(reason);
  });
  initSystemHud('canvas-container');
  initMusicAnalyzer('canvas-container');
  initBreakTimer();
  const clock = document.getElementById('local-clock');
  const date = document.getElementById('local-date');
  const timezoneSelect = document.getElementById('timezone-select');
  let selectedTimeZone = 'Asia/Kolkata';
  const updateClock = () => {
    const now = new Date();
    if (clock) clock.textContent = new Intl.DateTimeFormat(undefined, {
      hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: selectedTimeZone,
    }).format(now);
    if (date) date.textContent = new Intl.DateTimeFormat(undefined, {
      month: 'short', day: '2-digit', weekday: 'short', timeZone: selectedTimeZone,
    }).format(now).toUpperCase();
  };
  const setTimezone = (zone) => {
    selectedTimeZone = TIME_ZONES.some((item) => item.zone === zone) ? zone : 'Asia/Kolkata';
    if (timezoneSelect) timezoneSelect.value = selectedTimeZone;
    window.cyberSystem?.updateTimezone?.(selectedTimeZone);
    try {
      window.localStorage.setItem('cybernet-timezone', selectedTimeZone);
    } catch {
      // The selected city remains active for this session.
    }
    updateClock();
  };
  let savedTimezone = 'Asia/Kolkata';
  try {
    savedTimezone = window.localStorage.getItem('cybernet-timezone') || 'Asia/Kolkata';
  } catch {
    // Bengaluru is the default when storage is unavailable.
  }
  setTimezone(savedTimezone);
  timezoneSelect?.addEventListener('change', () => setTimezone(timezoneSelect.value));
  updateClock();
  window.setInterval(updateClock, 1000);

  const themeButton = document.getElementById('theme-toggle');
  const applyTheme = (theme) => {
    document.documentElement.dataset.theme = theme;
    window.cyberSystem?.updateTheme?.(theme);
    if (themeButton) {
      const isDark = theme === 'dark';
      themeButton.textContent = isDark ? '☼' : '☾';
      themeButton.setAttribute('aria-label', `Switch to ${isDark ? 'light' : 'dark'} mode`);
      themeButton.setAttribute('aria-pressed', String(!isDark));
    }
    try {
      window.localStorage.setItem('cybernet-theme', theme);
    } catch {
      // Theme switching still works for this session if storage is unavailable.
    }
  };
  let savedTheme = 'dark';
  try {
    savedTheme = window.localStorage.getItem('cybernet-theme') === 'light' ? 'light' : 'dark';
  } catch {
    // Default to dark mode when local storage is unavailable.
  }
  applyTheme(savedTheme);
  themeButton?.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  document.getElementById('window-close')?.addEventListener('click', () => {
    window.cyberSystem?.closeWindow?.();
  });
  document.getElementById('window-minimize')?.addEventListener('click', () => {
    window.cyberSystem?.minimizeWindow?.();
  });
  const fullscreenButton = document.getElementById('window-fullscreen');
  const updateFullscreenButton = (isFullscreen) => {
    fullscreenButton?.setAttribute('aria-pressed', String(Boolean(isFullscreen)));
    fullscreenButton?.setAttribute('aria-label', isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen');
    if (fullscreenButton) fullscreenButton.textContent = isFullscreen ? '⤢' : '⛶';
  };
  window.cyberSystem?.onFullscreenChanged?.(updateFullscreenButton);
  fullscreenButton?.addEventListener('click', async () => {
    fullscreenButton.disabled = true;
    try {
      const isFullscreen = await window.cyberSystem?.toggleFullscreen?.();
      updateFullscreenButton(isFullscreen);
      if (!isFullscreen) window.cyberSystem?.reportRuntimeError?.('Fullscreen request was rejected by the window manager');
    } catch (error) {
      window.cyberSystem?.reportRuntimeError?.(`Fullscreen request failed: ${error.message || error}`);
    } finally {
      fullscreenButton.disabled = false;
    }
  });

  const assistantPanel = document.getElementById('assistant-panel');
  const assistantForm = document.getElementById('assistant-form');
  const assistantQuestion = document.getElementById('assistant-question');
  const assistantAnswer = document.getElementById('assistant-answer');
  const assistantModel = document.getElementById('assistant-model');
  const assistantEngineStatus = document.getElementById('assistant-engine-status');
  const refreshAssistantModels = async () => {
    if (!assistantModel || !assistantEngineStatus) return;
    assistantEngineStatus.textContent = 'CHECKING LOCAL ENGINE…';
    try {
      const models = await window.cyberSystem?.getAssistantModels?.() || [];
      let savedModel = '';
      try { savedModel = window.localStorage.getItem('cybernet-ai-model') || ''; } catch { /* Use first available model. */ }
      assistantModel.replaceChildren();
      if (models.length) {
        for (const model of models) {
          const option = document.createElement('option');
          option.value = model;
          option.textContent = model;
          assistantModel.append(option);
        }
        assistantModel.disabled = false;
        assistantModel.value = models.includes(savedModel) ? savedModel : models[0];
        assistantEngineStatus.textContent = 'OLLAMA CONNECTED';
        document.getElementById('assistant-setup').hidden = true;
      } else {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'Offline diagnostics';
        assistantModel.append(option);
        assistantModel.disabled = true;
        assistantEngineStatus.textContent = 'OLLAMA OFFLINE // SETUP BELOW';
        document.getElementById('assistant-setup').hidden = false;
      }
    } catch {
      assistantEngineStatus.textContent = 'OLLAMA OFFLINE // SETUP BELOW';
      document.getElementById('assistant-setup').hidden = false;
    }
  };
  assistantModel?.addEventListener('change', () => {
    try { window.localStorage.setItem('cybernet-ai-model', assistantModel.value); } catch { /* Session only. */ }
  });
  document.getElementById('assistant-refresh')?.addEventListener('click', refreshAssistantModels);
  document.getElementById('assistant-copy-setup')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const commands = 'sudo pacman -S ollama\nollama run qwen2.5:3b';
    try {
      await navigator.clipboard.writeText(commands);
      button.textContent = 'COPIED TO CLIPBOARD';
      window.setTimeout(() => { button.textContent = 'COPY SETUP COMMANDS'; }, 1800);
    } catch {
      assistantAnswer.textContent = `Run these commands in a terminal:\n\n${commands}`;
    }
  });
  document.getElementById('assistant-open')?.addEventListener('click', () => {
    assistantPanel.hidden = false;
    refreshAssistantModels();
    assistantQuestion?.focus();
  });
  document.getElementById('assistant-close')?.addEventListener('click', () => {
    assistantPanel.hidden = true;
  });
  assistantForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const question = assistantQuestion?.value.trim();
    if (!question || !assistantAnswer) return;
    assistantAnswer.textContent = 'Checking recent errors and local diagnostics…';
    const submit = document.getElementById('assistant-submit');
    if (submit) submit.disabled = true;
    try {
      assistantAnswer.textContent = await window.cyberSystem?.askAssistant?.(question, assistantModel?.value, profile)
        || 'The assistant is only available inside the Electron app.';
    } catch (error) {
      assistantAnswer.textContent = `Could not run diagnostics: ${error.message || error}`;
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  const adminPanel = document.getElementById('admin-panel');
  const adminForm = document.getElementById('admin-pin-form');
  const adminPin = document.getElementById('admin-pin');
  const adminConfirm = document.getElementById('admin-pin-confirm');
  const adminConfirmLabel = document.getElementById('admin-confirm-label');
  const adminFeedback = document.getElementById('admin-feedback');
  const adminDashboard = document.getElementById('admin-dashboard-view');
  let adminSessionToken = '';
  let adminConfigured = false;
  let adminSessionTimer = null;
  const resetAdminLockTimer = () => {
    window.clearTimeout(adminSessionTimer);
    adminSessionTimer = window.setTimeout(lockAdmin, 15 * 60 * 1000);
  };
  const setAdminFormMode = (configured) => {
    adminConfigured = configured;
    adminConfirm.hidden = configured;
    adminConfirmLabel.hidden = configured;
    document.getElementById('admin-pin-intro').textContent = configured
      ? 'Enter your owner passphrase to view local login activity.'
      : 'Create your private owner passphrase before sharing this app with anyone.';
    document.getElementById('admin-pin-submit').textContent = configured ? 'UNLOCK ADMIN VIEW' : 'CREATE OWNER ACCESS';
    adminPin.autocomplete = configured ? 'current-password' : 'new-password';
    adminPin.value = '';
    adminConfirm.value = '';
  };
  const renderAdminSummary = async () => {
    const summary = await window.cyberSystem?.getAdminSummary?.(adminSessionToken);
    if (!summary?.ok) {
      adminFeedback.textContent = summary?.message || 'Could not read local login activity.';
      adminDashboard.hidden = true;
      adminForm.hidden = false;
      adminSessionToken = '';
      window.clearTimeout(adminSessionTimer);
      return;
    }
    resetAdminLockTimer();
    document.getElementById('admin-total-logins').textContent = String(summary.totalLogins);
    document.getElementById('admin-unique-users').textContent = String(summary.uniqueUsers);
    const rows = document.getElementById('admin-user-rows');
    rows.replaceChildren();
    if (!summary.users.length) {
      const row = document.createElement('tr');
      const empty = document.createElement('td');
      empty.colSpan = 4;
      empty.textContent = 'No app logins have been recorded yet.';
      row.append(empty);
      rows.append(row);
      return;
    }
    for (const user of summary.users) {
      const row = document.createElement('tr');
      const lastSeen = user.lastLogin ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(user.lastLogin)) : '—';
      for (const value of [user.displayName || '—', `@${user.username}`, String(user.loginCount), lastSeen]) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      rows.append(row);
    }
  };
  const openAdmin = async () => {
    assistantPanel.hidden = true;
    const serverUrl = await window.cyberSystem?.getAuthServerUrl?.();
    if (serverUrl) {
      await window.cyberSystem?.openAdminDashboard?.();
      return;
    }
    adminPanel.hidden = false;
    adminFeedback.textContent = '';
    adminDashboard.hidden = true;
    adminForm.hidden = false;
    try {
      const state = await window.cyberSystem?.getAdminStatus?.();
      setAdminFormMode(Boolean(state?.configured));
      adminPin.focus();
    } catch {
      adminFeedback.textContent = 'Admin access is available in the Electron app only.';
    }
  };
  const lockAdmin = () => {
    window.clearTimeout(adminSessionTimer);
    window.cyberSystem?.adminLogout?.();
    adminSessionToken = '';
    adminDashboard.hidden = true;
    adminForm.hidden = false;
    adminPanel.hidden = true;
    adminPin.value = '';
    adminConfirm.value = '';
  };
  document.getElementById('admin-open')?.addEventListener('click', openAdmin);
  document.getElementById('admin-close')?.addEventListener('click', lockAdmin);
  document.getElementById('admin-logout')?.addEventListener('click', lockAdmin);
  document.getElementById('admin-refresh')?.addEventListener('click', renderAdminSummary);
  adminForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    adminFeedback.textContent = '';
    const passphrase = adminPin.value;
    if (!adminConfigured && adminConfirm.value !== passphrase) {
      adminFeedback.textContent = 'The confirmation passphrase does not match.';
      return;
    }
    const submit = document.getElementById('admin-pin-submit');
    submit.disabled = true;
    try {
      if (!adminConfigured) {
        const created = await window.cyberSystem?.setupAdminPin?.(passphrase);
        if (!created?.ok) {
          adminFeedback.textContent = created?.message || 'Could not create owner access.';
          return;
        }
        adminConfigured = true;
      }
      const result = await window.cyberSystem?.adminLogin?.(passphrase);
      if (!result?.ok) {
        adminFeedback.textContent = result?.message || 'Could not unlock admin view.';
        return;
      }
      adminSessionToken = result.sessionToken;
      adminForm.hidden = true;
      adminDashboard.hidden = false;
      adminPin.value = '';
      adminConfirm.value = '';
      await renderAdminSummary();
    } catch (error) {
      adminFeedback.textContent = `Admin access failed: ${error.message || error}`;
    } finally {
      submit.disabled = false;
    }
  });
});
