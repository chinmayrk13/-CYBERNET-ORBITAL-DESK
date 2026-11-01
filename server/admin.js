const accessCard = document.getElementById('access-card');
const accessForm = document.getElementById('access-form');
const accessTitle = document.getElementById('access-title');
const accessCopy = document.getElementById('access-copy');
const accessMessage = document.getElementById('access-message');
const accessModeToggle = document.getElementById('access-mode-toggle');
const dashboard = document.getElementById('dashboard');
const serviceStatus = document.getElementById('service-status');
const setupTokenWrap = document.getElementById('setup-token-wrap');
const displayNameWrap = document.getElementById('display-name-wrap');
const inviteWrap = document.getElementById('invite-wrap');
let accessMode = 'login';
let sessionToken = sessionStorage.getItem('cybernet-admin-session') || '';
let currentAdmin = null;

async function api(endpoint, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  const response = await fetch(endpoint, { ...options, headers, cache: 'no-store' });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || `Request failed (${response.status}).`);
  return result;
}

function setMode(mode) {
  accessMode = mode;
  const setup = mode === 'setup';
  const registering = mode === 'register';
  setupTokenWrap.hidden = !setup;
  displayNameWrap.hidden = !registering && !setup;
  inviteWrap.hidden = !registering;
  document.getElementById('display-name').required = registering || setup;
  document.getElementById('setup-token').required = setup;
  document.getElementById('password').autocomplete = registering || setup ? 'new-password' : 'current-password';
  accessTitle.textContent = setup ? 'Set up the owner account' : registering ? 'Create an account' : 'Sign in';
  accessCopy.textContent = setup
    ? 'Use the one-time setup token from the server to create the first owner account.'
    : registering ? 'Create a user account, or enter an admin invite code to join as an administrator.'
      : 'Use your Cybernet administrator account to open the shared dashboard.';
  document.getElementById('access-submit').textContent = setup ? 'CREATE OWNER ACCOUNT' : registering ? 'CREATE ACCOUNT' : 'SIGN IN';
  accessModeToggle.hidden = setup;
  accessModeToggle.textContent = registering ? 'BACK TO SIGN IN' : 'CREATE AN ACCOUNT';
  accessMessage.textContent = '';
}

function showDashboard(admin) {
  currentAdmin = admin;
  accessCard.hidden = true;
  dashboard.hidden = false;
  document.getElementById('web-logout').hidden = false;
  serviceStatus.innerHTML = '<i></i> ADMIN SESSION ACTIVE';
  loadDashboard();
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

async function loadDashboard() {
  try {
    const data = await api('/api/admin/summary');
    document.getElementById('total-logins').textContent = String(data.totalLogins);
    document.getElementById('unique-users').textContent = String(data.uniqueUsers);
    document.getElementById('admin-count').textContent = String(data.users.filter((user) => ['owner', 'admin'].includes(user.role) && user.enabled).length);

    const userRows = document.getElementById('user-rows');
    userRows.replaceChildren();
    if (!data.users.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 6;
      cell.textContent = 'No accounts have signed in yet.';
      row.append(cell);
      userRows.append(row);
    }
    for (const user of data.users) {
      const row = document.createElement('tr');
      const person = document.createElement('td');
      person.innerHTML = `<strong></strong><small></small>`;
      person.querySelector('strong').textContent = user.displayName;
      person.querySelector('small').textContent = `@${user.username}`;
      const role = document.createElement('td');
      role.textContent = user.role.toUpperCase();
      const logins = document.createElement('td');
      logins.textContent = String(user.loginCount);
      const lastSeen = document.createElement('td');
      lastSeen.textContent = formatDate(user.lastLogin);
      const access = document.createElement('td');
      access.textContent = user.enabled ? 'ACTIVE' : 'DISABLED';
      const actions = document.createElement('td');
      if (user.role !== 'owner' && user.id !== currentAdmin?.id) {
        const toggle = document.createElement('button');
        toggle.className = 'table-action';
        toggle.textContent = user.enabled ? 'DISABLE' : 'ENABLE';
        toggle.addEventListener('click', () => updateUser(user.id, { enabled: !user.enabled }));
        actions.append(toggle);
        const roleButton = document.createElement('button');
        roleButton.className = 'table-action role-action';
        roleButton.textContent = user.role === 'admin' ? 'MAKE USER' : 'MAKE ADMIN';
        roleButton.addEventListener('click', () => updateUser(user.id, { role: user.role === 'admin' ? 'user' : 'admin' }));
        actions.append(roleButton);
      } else if (user.id === currentAdmin?.id) {
        actions.textContent = 'YOU';
      } else {
        actions.textContent = 'OWNER';
      }
      row.append(person, role, logins, lastSeen, access, actions);
      userRows.append(row);
    }

    const recent = document.getElementById('recent-logins');
    recent.replaceChildren();
    if (!data.recentLogins.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No successful sign-ins recorded yet.';
      recent.append(empty);
    }
    for (const event of data.recentLogins.slice(0, 20)) {
      const item = document.createElement('article');
      const person = document.createElement('strong');
      person.textContent = `${event.displayName} · @${event.username}`;
      const source = document.createElement('span');
      source.textContent = event.client === 'admin-web' ? 'ADMIN WEB' : 'CYBERNET APP';
      const time = document.createElement('time');
      time.textContent = formatDate(event.loggedInAt);
      item.append(person, source, time);
      recent.append(item);
    }
  } catch (error) {
    if (/administrator|sign in|expired/i.test(error.message)) logout(error.message);
    else accessMessage.textContent = error.message;
  }
}

async function updateUser(userId, change) {
  try {
    await api(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'PATCH', body: JSON.stringify(change) });
    await loadDashboard();
  } catch (error) {
    accessMessage.textContent = error.message;
  }
}

async function initialize() {
  try {
    const status = await api('/api/public/status');
    serviceStatus.innerHTML = '<i></i> SERVICE ONLINE';
    document.getElementById('node-status').textContent = status.ownerConfigured ? 'ONLINE' : 'SETUP REQUIRED';
    document.getElementById('node-count').textContent = `${status.userCount} LOCAL ACCOUNTS`;
    if (!status.ownerConfigured) setMode('setup');
    else setMode(new URLSearchParams(location.search).has('invite') ? 'register' : 'login');
    const invitation = new URLSearchParams(location.search).get('invite');
    if (invitation) document.getElementById('invite-code').value = invitation;

    if (sessionToken) {
      try {
        const result = await api('/api/admin/summary');
        showDashboard(result.currentAdmin);
      } catch {
        sessionToken = '';
        sessionStorage.removeItem('cybernet-admin-session');
      }
    }
  } catch {
    serviceStatus.innerHTML = '<i></i> SERVICE OFFLINE';
    document.getElementById('node-status').textContent = 'OFFLINE';
    document.getElementById('node-count').textContent = 'CHECK SERVER CONNECTION';
    setMode('login');
    accessMessage.textContent = 'The admin service is not reachable. Check the server URL and try again.';
  }
}

accessModeToggle.addEventListener('click', () => setMode(accessMode === 'register' ? 'login' : 'register'));
accessForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = document.getElementById('access-submit');
  submit.disabled = true;
  accessMessage.textContent = 'Contacting Cybernet service…';
  const payload = {
    displayName: document.getElementById('display-name').value.trim(),
    username: document.getElementById('username').value.trim(),
    password: document.getElementById('password').value,
    client: 'web',
  };
  try {
    let result;
    if (accessMode === 'setup') {
      result = await api('/api/setup/owner', { method: 'POST', body: JSON.stringify({ ...payload, setupToken: document.getElementById('setup-token').value }) });
    } else if (accessMode === 'register') {
      const inviteCode = document.getElementById('invite-code').value.trim();
      result = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ ...payload, inviteCode }) });
      if (result.user.role === 'user') {
        accessMessage.textContent = 'Account created. Only owner and invited admins can open this dashboard.';
        return;
      }
    } else {
      result = await api('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) });
      if (!['owner', 'admin'].includes(result.user.role)) throw new Error('This account does not have administrator access.');
    }
    sessionToken = result.token;
    sessionStorage.setItem('cybernet-admin-session', sessionToken);
    history.replaceState(null, '', '/');
    showDashboard(result.user);
  } catch (error) {
    accessMessage.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

document.getElementById('refresh-dashboard').addEventListener('click', loadDashboard);
document.getElementById('create-invite').addEventListener('click', async () => {
  try {
    const result = await api('/api/admin/invites', { method: 'POST', body: '{}' });
    const output = document.getElementById('invite-result');
    output.hidden = false;
    output.replaceChildren();
    const text = document.createElement('span');
    text.innerHTML = 'Admin invite: <strong></strong> <small>valid for 7 days, one use</small>';
    text.querySelector('strong').textContent = result.invite.code;
    const copy = document.createElement('button');
    copy.textContent = 'COPY';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(`${location.origin}/?invite=${encodeURIComponent(result.invite.code)}`);
        copy.textContent = 'COPIED';
      } catch {
        copy.textContent = `${location.origin}/?invite=${result.invite.code}`;
      }
    });
    output.append(text, copy);
  } catch (error) {
    accessMessage.textContent = error.message;
  }
});

function logout(message = '') {
  sessionToken = '';
  currentAdmin = null;
  sessionStorage.removeItem('cybernet-admin-session');
  dashboard.hidden = true;
  accessCard.hidden = false;
  document.getElementById('web-logout').hidden = true;
  accessMessage.textContent = message;
  setMode('login');
}

document.getElementById('web-logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch { /* Clear the browser session even if the service is offline. */ }
  logout();
});

initialize();
