const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4782);
const dataDirectory = process.env.CYBERNET_DATA_DIR || path.join(__dirname, 'data');
const databasePath = path.join(dataDirectory, 'database.json');
const setupToken = process.env.CYBERNET_SETUP_TOKEN || '';
const sessionLifetimeMs = 24 * 60 * 60 * 1000;
const maxBodyBytes = 64 * 1024;
const loginWindows = new Map();
let database = { users: [], logins: [], sessions: [], invites: [] };
let saveQueue = Promise.resolve();

function normalizeUsername(value) {
  return String(value || '').trim().replace(/^@/, '').toLowerCase();
}

function cleanText(value, limit) {
  return String(value || '').trim().replace(/[\r\n\t]+/g, ' ').slice(0, limit);
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

function reject(response, status, message) {
  sendJson(response, status, { ok: false, message });
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) throw Object.assign(new Error('Request body is too large.'), { statusCode: 413 });
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 });
  }
}

function persistDatabase() {
  saveQueue = saveQueue.then(async () => {
    await fs.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    const temporaryPath = `${databasePath}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(database), { mode: 0o600 });
    await fs.rename(temporaryPath, databasePath);
  });
  return saveQueue;
}

function createUser({ displayName, username, password, role = 'user' }) {
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
  return {
    id: crypto.randomUUID(),
    displayName,
    username,
    salt,
    passwordHash,
    role,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
}

function createSession(user) {
  const token = crypto.randomBytes(32).toString('base64url');
  database.sessions = database.sessions.filter((session) => session.expiresAt > Date.now());
  database.sessions.push({ tokenHash: crypto.createHash('sha256').update(token).digest('hex'), userId: user.id, expiresAt: Date.now() + sessionLifetimeMs });
  return token;
}

function recordLogin(user, client) {
  database.logins.push({
    id: crypto.randomUUID(),
    userId: user.id,
    displayName: user.displayName,
    username: user.username,
    client: client === 'web' ? 'admin-web' : 'cybernet-app',
    loggedInAt: new Date().toISOString(),
  });
  if (database.logins.length > 100000) database.logins.splice(0, database.logins.length - 100000);
}

function rateLimited(request) {
  const address = request.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const window = loginWindows.get(address) || { startedAt: now, count: 0 };
  if (now - window.startedAt > 60000) {
    window.startedAt = now;
    window.count = 0;
  }
  window.count += 1;
  loginWindows.set(address, window);
  return window.count > 40;
}

function parseCredentials(body) {
  const displayName = cleanText(body.displayName, 40);
  const username = normalizeUsername(body.username);
  const password = String(body.password || '');
  if (!/^[a-zA-Z0-9_]{2,24}$/.test(username)) throw Object.assign(new Error('Use a username with 2–24 letters, numbers, or underscores.'), { statusCode: 400 });
  if (password.length < 8 || password.length > 128) throw Object.assign(new Error('Use a passphrase with 8–128 characters.'), { statusCode: 400 });
  if (body.displayName !== undefined && !displayName) throw Object.assign(new Error('Enter a display name.'), { statusCode: 400 });
  return { displayName, username, password };
}

function getAuthenticatedUser(request) {
  const token = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1] || '';
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const session = database.sessions.find((item) => safeEqual(item.tokenHash, tokenHash) && item.expiresAt > Date.now());
  const user = session && database.users.find((item) => item.id === session.userId && item.enabled);
  return user && ['owner', 'admin'].includes(user.role) ? user : null;
}

function staticFile(response, name, contentType) {
  fs.readFile(path.join(__dirname, name)).then((contents) => {
    response.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer',
    });
    response.end(contents);
  }).catch(() => reject(response, 404, 'Page not found.'));
}

async function route(request, response) {
  const parsed = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(parsed.pathname);
  if (request.method === 'GET' && pathname === '/') return staticFile(response, 'admin.html', 'text/html; charset=utf-8');
  if (request.method === 'GET' && pathname === '/admin.js') return staticFile(response, 'admin.js', 'text/javascript; charset=utf-8');
  if (request.method === 'GET' && pathname === '/admin.css') return staticFile(response, 'admin.css', 'text/css; charset=utf-8');
  if (request.method === 'GET' && pathname === '/health') return sendJson(response, 200, { ok: true });
  if (request.method === 'GET' && pathname === '/api/public/status') {
    return sendJson(response, 200, { ok: true, ownerConfigured: database.users.some((user) => user.role === 'owner'), userCount: database.users.length });
  }

  let body = {};
  if (['POST', 'PATCH'].includes(request.method)) body = await readBody(request);

  if (request.method === 'POST' && pathname === '/api/setup/owner') {
    if (!setupToken) return reject(response, 503, 'Owner setup is disabled. Configure CYBERNET_SETUP_TOKEN on the server first.');
    if (database.users.some((user) => user.role === 'owner')) return reject(response, 409, 'The owner account is already set up.');
    if (!safeEqual(body.setupToken, setupToken)) return reject(response, 403, 'Setup token did not match.');
    let credentials;
    try { credentials = parseCredentials(body); } catch (error) { return reject(response, error.statusCode || 400, error.message); }
    const user = createUser({ ...credentials, role: 'owner' });
    database.users.push(user);
    recordLogin(user, 'web');
    const token = createSession(user);
    await persistDatabase();
    return sendJson(response, 201, { ok: true, token, user: publicUser(user) });
  }

  if (request.method === 'POST' && pathname === '/api/auth/register') {
    if (!database.users.some((user) => user.role === 'owner')) return reject(response, 403, 'The site owner must finish setup before accounts can be created.');
    let credentials;
    try { credentials = parseCredentials(body); } catch (error) { return reject(response, error.statusCode || 400, error.message); }
    if (database.users.some((user) => user.username.toLowerCase() === credentials.username.toLowerCase())) return reject(response, 409, 'That username is already in use.');
    let role = 'user';
    if (body.inviteCode) {
      const invite = database.invites.find((item) => item.code === String(body.inviteCode).trim().toUpperCase() && !item.usedAt && item.expiresAt > Date.now());
      if (!invite) return reject(response, 400, 'That administrator invite is invalid or expired.');
      role = 'admin';
      invite.usedAt = Date.now();
    }
    const user = createUser({ ...credentials, role });
    database.users.push(user);
    recordLogin(user, body.client);
    const token = createSession(user);
    await persistDatabase();
    return sendJson(response, 201, { ok: true, token, user: publicUser(user) });
  }

  if (request.method === 'POST' && pathname === '/api/auth/login') {
    if (rateLimited(request)) return reject(response, 429, 'Too many requests. Wait a minute and try again.');
    let credentials;
    try { credentials = parseCredentials({ username: body.username, password: body.password }); } catch (error) { return reject(response, error.statusCode || 400, error.message); }
    const user = database.users.find((item) => item.username.toLowerCase() === credentials.username.toLowerCase());
    const candidate = crypto.scryptSync(credentials.password, user?.salt || 'cybernet-cloud-invalid-user-salt', 64);
    const expected = user ? Buffer.from(user.passwordHash, 'hex') : Buffer.alloc(64);
    const matches = candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
    if (!matches || !user.enabled) return reject(response, 401, 'Username or passphrase did not match.');
    recordLogin(user, body.client);
    const token = createSession(user);
    await persistDatabase();
    return sendJson(response, 200, { ok: true, token, user: publicUser(user) });
  }

  if (request.method === 'POST' && pathname === '/api/auth/logout') {
    const token = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1] || '';
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    database.sessions = database.sessions.filter((session) => !safeEqual(session.tokenHash, tokenHash));
    await persistDatabase();
    return sendJson(response, 200, { ok: true });
  }

  const admin = getAuthenticatedUser(request);
  if (!admin) return reject(response, 401, 'Sign in with an administrator account to continue.');

  if (request.method === 'GET' && pathname === '/api/admin/summary') {
    const loginCounts = new Map();
    for (const login of database.logins) loginCounts.set(login.userId, (loginCounts.get(login.userId) || 0) + 1);
    const users = database.users.map((user) => ({
      ...publicUser(user),
      loginCount: loginCounts.get(user.id) || 0,
      lastLogin: [...database.logins].reverse().find((login) => login.userId === user.id)?.loggedInAt || '',
    })).sort((a, b) => b.loginCount - a.loginCount);
    return sendJson(response, 200, {
      ok: true,
      totalLogins: database.logins.length,
      uniqueUsers: database.users.length,
      users,
      recentLogins: database.logins.slice(-100).reverse(),
      pendingInvites: database.invites.filter((invite) => !invite.usedAt && invite.expiresAt > Date.now()).map(({ code, role, expiresAt }) => ({ code, role, expiresAt })),
      currentAdmin: publicUser(admin),
    });
  }

  if (request.method === 'POST' && pathname === '/api/admin/invites') {
    const invite = {
      code: crypto.randomBytes(6).toString('hex').toUpperCase(),
      role: 'admin',
      createdBy: admin.id,
      createdAt: Date.now(),
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      usedAt: 0,
    };
    database.invites.push(invite);
    await persistDatabase();
    return sendJson(response, 201, { ok: true, invite: { code: invite.code, role: invite.role, expiresAt: invite.expiresAt } });
  }

  const userMatch = pathname.match(/^\/api\/admin\/users\/([0-9a-f-]+)$/i);
  if (request.method === 'PATCH' && userMatch) {
    const target = database.users.find((user) => user.id === userMatch[1]);
    if (!target) return reject(response, 404, 'User not found.');
    if (target.role === 'owner') return reject(response, 403, 'The owner account cannot be changed from this page.');
    if (typeof body.enabled === 'boolean') target.enabled = body.enabled;
    if (['user', 'admin'].includes(body.role)) target.role = body.role;
    if (body.displayName !== undefined) target.displayName = cleanText(body.displayName, 40);
    await persistDatabase();
    return sendJson(response, 200, { ok: true, user: publicUser(target) });
  }

  return reject(response, 404, 'Endpoint not found.');
}

function publicUser(user) {
  return { id: user.id, displayName: user.displayName, username: user.username, role: user.role, enabled: user.enabled, createdAt: user.createdAt };
}

async function loadDatabase() {
  await fs.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  try {
    const saved = JSON.parse(await fs.readFile(databasePath, 'utf8'));
    database = {
      users: Array.isArray(saved.users) ? saved.users : [],
      logins: Array.isArray(saved.logins) ? saved.logins : [],
      sessions: Array.isArray(saved.sessions) ? saved.sessions : [],
      invites: Array.isArray(saved.invites) ? saved.invites : [],
    };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await persistDatabase();
  }
}

const server = http.createServer((request, response) => {
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  Promise.resolve(route(request, response)).catch((error) => {
    if (!response.headersSent) reject(response, error.statusCode || 500, error.statusCode ? error.message : 'The server could not complete that request.');
    else response.destroy();
    if (!error.statusCode) process.stderr.write(`${new Date().toISOString()} server error: ${error.message}\n`);
  });
});

loadDatabase().then(() => {
  server.listen(port, host, () => process.stdout.write(`Cybernet admin service listening on http://${host}:${port}\n`));
}).catch((error) => {
  process.stderr.write(`Could not load Cybernet data: ${error.message}\n`);
  process.exitCode = 1;
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
