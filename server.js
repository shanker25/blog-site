const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const parsedPort = Number(process.env.PORT || 3000);
const PORT = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.resolve(ROOT, 'public');
const DB_FILE = process.env.DB_FILE ? path.resolve(process.env.DB_FILE) : path.join(ROOT, 'data', 'blog.json');
const DATA_DIR = path.dirname(DB_FILE);

const sessions = new Map();
const MAX_BODY_BYTES = 1e6;
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS'
};
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function ensureDbExists() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ users: [], posts: [], comments: [] }, null, 2));
  }
}

function readDb() {
  ensureDbExists();
  const raw = fs.readFileSync(DB_FILE, 'utf8').trim();
  const parsed = raw ? JSON.parse(raw) : {};
  return {
    users: Array.isArray(parsed.users) ? parsed.users : [],
    posts: Array.isArray(parsed.posts) ? parsed.posts : [],
    comments: Array.isArray(parsed.comments) ? parsed.comments : []
  };
}

function writeDb(db) {
  ensureDbExists();
  const payload = JSON.stringify(db, null, 2);
  const tempFile = `${DB_FILE}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempFile, payload);
    fs.renameSync(tempFile, DB_FILE);
  } catch {
    if (fs.existsSync(tempFile)) {
      try { fs.unlinkSync(tempFile); } catch {}
    }
    fs.writeFileSync(DB_FILE, payload);
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS });
  res.end(JSON.stringify(body));
}

function bodyOf(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', chunk => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        fail(new HttpError(413, 'Request body is too large.'));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'Request body must be a JSON object.'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Invalid JSON request body.'));
      }
    });

    req.on('error', () => fail(new HttpError(400, 'Could not read request body.')));
  });
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}

function verifyPassword(password, user) {
  if (!user || typeof user.salt !== 'string' || typeof user.hash !== 'string') return false;
  const computed = crypto.scryptSync(password, user.salt, 64);
  const stored = Buffer.from(user.hash, 'hex');
  return computed.length === stored.length && crypto.timingSafeEqual(computed, stored);
}

const userView = user => ({ id: user.id, name: user.name, email: user.email });
const authorView = user => ({ id: user?.id || '', name: user?.name || 'Deleted user' });
const id = () => crypto.randomUUID();

function extractToken(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : '';
}

function getUser(req, db = readDb()) {
  const token = extractToken(req);
  if (!token) return null;
  const userId = sessions.get(token);
  if (!userId) return null;
  const user = db.users.find(u => u.id === userId) || null;
  if (!user) sessions.delete(token);
  return user;
}

function serializeComment(comment, db) {
  const author = db.users.find(u => u.id === comment.userId);
  return { ...comment, author: authorView(author) };
}

function serializePost(post, db) {
  const author = db.users.find(u => u.id === post.userId);
  const comments = db.comments
    .filter(c => c.postId === post.id)
    .slice()
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .map(c => serializeComment(c, db));
  return { ...post, author: authorView(author), comments };
}

function validatePostFields(body) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!title || !content) throw new HttpError(400, 'Add a title and some writing first.');
  if (title.length > 120) throw new HttpError(400, 'Keep the title under 120 characters.');
  if (content.length > 5000) throw new HttpError(400, 'Keep the story under 5,000 characters.');
  return { title, content };
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'Malformed URL.');
  }
}

function sendFile(res, file, method) {
  fs.stat(file, (statError, stats) => {
    if (statError || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(method === 'HEAD' ? '' : 'Not found');
      return;
    }
    fs.readFile(file, (readError, data) => {
      if (readError) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(method === 'HEAD' ? '' : 'Not found');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(method === 'HEAD' ? '' : data);
    });
  });
}

function createServer() {
  ensureDbExists();

  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      return res.end();
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      return json(res, 400, { error: 'Invalid request URL.' });
    }

    const rawPath = url.pathname;
    const route = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;

    try {
      if (route.startsWith('/api/')) {
        if (route === '/api/register' && req.method === 'POST') {
          const body = await bodyOf(req);
          const name = typeof body.name === 'string' ? body.name.trim() : '';
          const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
          const password = typeof body.password === 'string' ? body.password : '';

          if (!name || !email || password.length < 6) {
            return json(res, 400, { error: 'Add your name and email, and use a password with at least 6 characters.' });
          }
          if (name.length > 80) {
            return json(res, 400, { error: 'Keep your name under 80 characters.' });
          }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return json(res, 400, { error: 'Please enter a valid email address.' });
          }
          if (password.length > 128) {
            return json(res, 400, { error: 'Keep your password under 128 characters.' });
          }

          const db = readDb();
          if (db.users.some(u => String(u.email || '').toLowerCase() === email)) {
            return json(res, 409, { error: 'An account with that email already exists.' });
          }

          const credentials = hashPassword(password);
          const user = {
            id: id(),
            name,
            email,
            ...credentials,
            createdAt: new Date().toISOString()
          };
          db.users.push(user);
          writeDb(db);

          const token = crypto.randomBytes(32).toString('hex');
          sessions.set(token, user.id);
          return json(res, 201, { token, user: userView(user) });
        }

        if (route === '/api/login' && req.method === 'POST') {
          const body = await bodyOf(req);
          const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
          const password = typeof body.password === 'string' ? body.password : '';
          if (!email || !password) {
            return json(res, 400, { error: 'Enter your email and password.' });
          }

          const db = readDb();
          const user = db.users.find(u => String(u.email || '').toLowerCase() === email);
          if (!user || !verifyPassword(password, user)) {
            return json(res, 401, { error: 'Email or password is incorrect.' });
          }

          const token = crypto.randomBytes(32).toString('hex');
          sessions.set(token, user.id);
          return json(res, 200, { token, user: userView(user) });
        }

        if (route === '/api/me' && req.method === 'GET') {
          const user = getUser(req);
          return user ? json(res, 200, { user: userView(user) }) : json(res, 401, { error: 'Please log in.' });
        }

        if (route === '/api/logout' && req.method === 'POST') {
          const token = extractToken(req);
          if (token) sessions.delete(token);
          return json(res, 200, { ok: true });
        }

        if (route === '/api/posts') {
          if (req.method === 'GET') {
            const db = readDb();
            const posts = db.posts
              .slice()
              .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
              .map(post => serializePost(post, db));
            return json(res, 200, { posts });
          }
          if (req.method === 'POST') {
            const db = readDb();
            const user = getUser(req, db);
            if (!user) return json(res, 401, { error: 'Please log in to write a post.' });
            const { title, content } = validatePostFields(await bodyOf(req));
            const now = new Date().toISOString();
            const post = { id: id(), userId: user.id, title, content, createdAt: now, updatedAt: now };
            db.posts.push(post);
            writeDb(db);
            return json(res, 201, { post: serializePost(post, db) });
          }
          return json(res, 405, { error: 'Method not allowed.' });
        }

        const postMatch = route.match(/^\/api\/posts\/([^/]+)$/);
        if (postMatch) {
          const postId = decodeSegment(postMatch[1]);
          const db = readDb();
          const post = db.posts.find(p => p.id === postId);
          if (!post) return json(res, 404, { error: 'Post not found.' });

          if (req.method === 'GET') {
            return json(res, 200, { post: serializePost(post, db) });
          }

          const user = getUser(req, db);
          if (req.method === 'PUT') {
            if (!user) return json(res, 401, { error: 'Please log in to edit this post.' });
            if (user.id !== post.userId) return json(res, 403, { error: 'Only the author can edit this post.' });
            const { title, content } = validatePostFields(await bodyOf(req));
            post.title = title;
            post.content = content;
            post.updatedAt = new Date().toISOString();
            writeDb(db);
            return json(res, 200, { post: serializePost(post, db) });
          }

          if (req.method === 'DELETE') {
            if (!user) return json(res, 401, { error: 'Please log in to delete this post.' });
            if (user.id !== post.userId) return json(res, 403, { error: 'Only the author can delete this post.' });
            db.posts = db.posts.filter(p => p.id !== post.id);
            db.comments = db.comments.filter(c => c.postId !== post.id);
            writeDb(db);
            return json(res, 200, { ok: true });
          }

          return json(res, 405, { error: 'Method not allowed.' });
        }

        const commentMatch = route.match(/^\/api\/posts\/([^/]+)\/comments$/);
        if (commentMatch) {
          const postId = decodeSegment(commentMatch[1]);
          const db = readDb();
          if (!db.posts.some(p => p.id === postId)) {
            return json(res, 404, { error: 'Post not found.' });
          }

          if (req.method === 'GET') {
            const comments = db.comments
              .filter(c => c.postId === postId)
              .slice()
              .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
              .map(c => serializeComment(c, db));
            return json(res, 200, { comments });
          }

          if (req.method === 'POST') {
            const user = getUser(req, db);
            if (!user) return json(res, 401, { error: 'Please log in to comment.' });
            const body = await bodyOf(req);
            const content = typeof body.content === 'string' ? body.content.trim() : '';
            if (!content) return json(res, 400, { error: 'Write a comment first.' });
            if (content.length > 1000) return json(res, 400, { error: 'Keep your comment under 1,000 characters.' });

            const comment = {
              id: id(),
              postId,
              userId: user.id,
              content,
              createdAt: new Date().toISOString()
            };
            db.comments.push(comment);
            writeDb(db);
            return json(res, 201, { comment: serializeComment(comment, db) });
          }

          return json(res, 405, { error: 'Method not allowed.' });
        }

        return json(res, 404, { error: 'API route not found.' });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Method not allowed');
      }

      const decodedPath = decodeSegment(route);
      if (decodedPath === '/favicon.ico') {
        const faviconFile = path.join(PUBLIC_DIR, 'favicon.ico');
        if (!fs.existsSync(faviconFile)) {
          res.writeHead(204);
          return res.end();
        }
      }

      const safePath = decodedPath === '/' ? '/index.html' : decodedPath;
      const file = path.resolve(PUBLIC_DIR, `.${safePath}`);
      if (!file.startsWith(PUBLIC_DIR + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden');
      }
      return sendFile(res, file, req.method);
    } catch (error) {
      if (error instanceof HttpError) {
        return json(res, error.status, { error: error.message });
      }
      console.error(error);
      return json(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  });
}

if (require.main === module) {
  const server = createServer();
  server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the other server or run with PORT=3001.`);
    } else {
      console.error('Failed to start server:', error);
    }
    process.exit(1);
  });
  server.listen(PORT, () => {
    console.log(`Small Stories is running at http://localhost:${PORT}`);
  });
}

module.exports = { createServer };
