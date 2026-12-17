/* ============================================================
   THE VELVET — Dev Server  (server.js)
   Zero dependencies. Plain Node.js static file server.
   Run:  npm run dev      (ya:  node server.js)

   MASTER CONTROL API (sirf is server ke saath kaam karta hai):
     POST /api/replace-text  → sab HTML files mein text change
     POST /api/upload-image  → nayi image file save karta hai
   Token sirf gateway.html mein inject hota hai, aur Master
   Control UI sirf Ahtisham (Super Admin) ko dikhta hai.
   ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 5173;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;

/* Random token per server start — Master Control API isi token
   ke saath chalti hai. Token sirf gateway.html mein inject hota
   hai jab wo server se serve ho. */
const EDITOR_TOKEN = 'vet_' + crypto.randomBytes(24).toString('hex');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.webp': 'image/webp',
  '.ico':  'image/x-icon',
  '.mp3':  'audio/mpeg',
  '.mp4':  'video/mp4',
  '.txt':  'text/plain; charset=utf-8',
  '.md':   'text/markdown; charset=utf-8'
};

/* ============================================================
   TEXT REPLACEMENT ENGINE
   ============================================================ */
function jsonEscape(s) {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (code === 10) out += '\\n';
    else if (code === 13) out += '\\r';
    else if (code === 9) out += '\\t';
    else if (code === 8) out += '\\b';
    else if (code === 12) out += '\\f';
    else if (code < 32 || code > 126) {
      if (code > 0xFFFF) {
        const H = Math.floor((code - 0x10000) / 0x400) + 0xD800;
        const L = ((code - 0x10000) % 0x400) + 0xDC00;
        out += '\\u' + H.toString(16).padStart(4, '0') + '\\u' + L.toString(16).padStart(4, '0');
      } else {
        out += '\\u' + code.toString(16).padStart(4, '0');
      }
    } else out += ch;
  }
  return out.split('</').join('<\\/');
}

function countOccurrences(hay, needle) {
  if (!needle) return 0;
  let n = 0, i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

function collectHtmlFiles(dir, skipDirs) {
  let out = [];
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.') || skipDirs.includes(name)) continue;
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) out = out.concat(collectHtmlFiles(full, skipDirs));
    else if (name.toLowerCase().endsWith('.html')) out.push(full);
  }
  return out;
}

function validatePairs(pairs) {
  if (!Array.isArray(pairs) || !pairs.length) return 'Koi text pair nahi mila.';
  if (pairs.length > 25) return 'Ek baar mein zyada se zyada 25 pairs.';
  for (const p of pairs) {
    if (!p || typeof p[0] !== 'string' || typeof p[1] !== 'string') return 'Har pair mein purana aur naya text dono hon.';
    const oldT = p[0], newT = p[1];
    if (!oldT.trim()) return 'Purana text khali hai.';
    if (oldT === newT) return 'Purana aur naya text same hain.';
    if (oldT.length > 400) return 'Purana text bohat lamba hai (max 400 chars).';
    if (newT.length > 2000) return 'Naya text bohat lamba hai (max 2000 chars).';
    if (/[\n\r]/.test(oldT) || /[\n\r]/.test(newT)) return 'Text mein line-break allowed nahi (single-line).';
  }
  return null;
}

function runTextReplacement(pairs) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupDir = path.join(ROOT, '.text-backups', stamp);
  fs.mkdirSync(backupDir, { recursive: true });

  const files = collectHtmlFiles(ROOT, ['node_modules']);
  const results = [];
  let touched = 0;

  for (const file of files) {
    let content = fs.readFileSync(file, 'utf8');
    const original = content;
    const changes = [];

    for (const [oldText, newText] of pairs) {
      const c1 = countOccurrences(content, oldText);
      if (c1 > 0) {
        content = content.split(oldText).join(newText);
        changes.push({ old: oldText.slice(0, 60), count: c1 });
      }
      const escOld = jsonEscape(oldText);
      if (escOld !== oldText) {
        const c2 = countOccurrences(content, escOld);
        if (c2 > 0) {
          content = content.split(escOld).join(jsonEscape(newText));
          changes.push({ old: oldText.slice(0, 60) + ' (master-bundle)', count: c2 });
        }
      }
    }

    if (content !== original) {
      const rel = path.relative(ROOT, file);
      const safeName = rel.replace(/[\\/]/g, '__');
      fs.writeFileSync(path.join(backupDir, safeName), original, 'utf8');
      fs.writeFileSync(file, content, 'utf8');
      touched++;
      results.push({ file: rel, changes });
    }
  }
  return { ok: true, touched, backup: '.text-backups/' + stamp, files: results };
}

/* ============================================================
   IMAGE UPLOAD (Master Control → images/ folder)
   ============================================================ */
function saveUploadedImage(name, dataUrl) {
  const m = /^data:(image\/(png|jpeg|jpg|gif|webp|svg\+xml));base64,(.+)$/.exec(dataUrl || '');
  if (!m) return { error: 'Sirf image files (png/jpg/gif/webp/svg) allowed hain.' };
  const extMap = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' };
  const ext = extMap[m[1]] || '.png';
  let safe = String(name || 'image')
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'image';
  const fileName = safe + '-' + Date.now().toString(36) + ext;
  const dir = path.join(ROOT, 'images');
  fs.mkdirSync(dir, { recursive: true });
  const buf = Buffer.from(m[3], 'base64');
  if (buf.length > 8 * 1024 * 1024) return { error: 'Image 8MB se chhoti honi chahiye.' };
  fs.writeFileSync(path.join(dir, fileName), buf);
  return { path: 'images/' + fileName };
}

/* ============================================================
   SERVER
   ============================================================ */
function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req, cb) {
  let body = '';
  let tooBig = false;
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 14 * 1024 * 1024) { tooBig = true; req.destroy(); }
  });
  req.on('end', () => { if (!tooBig) cb(body); });
}

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

  /* ---------- MASTER CONTROL API ---------- */
  if (req.method === 'POST' && urlPath === '/api/replace-text') {
    if (req.headers['x-editor-token'] !== EDITOR_TOKEN) {
      return sendJSON(res, 403, { ok: false, error: 'Invalid editor token. Site ko server (npm run dev) ke saath hi kholo.' });
    }
    readBody(req, (body) => {
      let payload;
      try { payload = JSON.parse(body); }
      catch (_) { return sendJSON(res, 400, { ok: false, error: 'Invalid JSON.' }); }
      const err = validatePairs(payload.pairs || []);
      if (err) return sendJSON(res, 400, { ok: false, error: err });
      try {
        const result = runTextReplacement(payload.pairs);
        console.log('[MASTER] text replaced: ' + result.touched + ' file(s) — backup: ' + result.backup);
        sendJSON(res, 200, result);
      } catch (e) {
        sendJSON(res, 500, { ok: false, error: 'Replace failed: ' + e.message });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/upload-image') {
    if (req.headers['x-editor-token'] !== EDITOR_TOKEN) {
      return sendJSON(res, 403, { ok: false, error: 'Invalid editor token. Site ko server (npm run dev) ke saath hi kholo.' });
    }
    readBody(req, (body) => {
      let payload;
      try { payload = JSON.parse(body); }
      catch (_) { return sendJSON(res, 400, { ok: false, error: 'Invalid JSON.' }); }
      const result = saveUploadedImage(payload.name, payload.dataUrl);
      if (result.error) return sendJSON(res, 400, { ok: false, error: result.error });
      console.log('[MASTER] image saved: ' + result.path);
      sendJSON(res, 200, { ok: true, path: result.path });
    });
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/ping') {
    return sendJSON(res, 200, { ok: true, service: 'velvet-master-control' });
  }

  /* ---------- STATIC FILES ---------- */
  urlPath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  if (urlPath === '/' || urlPath === '\\') urlPath = '/index.html';

  let filePath = path.join(ROOT, urlPath);
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403); res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (!err && stat.isDirectory()) filePath = path.join(filePath, 'index.html');
    fs.readFile(filePath, (err2, data) => {
      if (err2) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 — Not Found: ' + urlPath);
        return;
      }
      /* gateway.html mein live Master Control token inject karo */
      if (filePath.endsWith('gateway.html')) {
        data = Buffer.from(data.toString('utf8').split('__EDITOR_TOKEN__').join(EDITOR_TOKEN), 'utf8');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(data);
    });
  });
});

server.listen(PORT, HOST, () => {
  console.log('┌──────────────────────────────────────────────────┐');
  console.log('│           THE VELVET — System Online             │');
  console.log('└──────────────────────────────────────────────────┘');
  console.log('  Official Site : http://localhost:' + PORT + '/index.html');
  console.log('  Apply Page    : http://localhost:' + PORT + '/apply.html');
  console.log('  Secure Gateway: http://localhost:' + PORT + '/gateway.html');
  console.log('  Master File   : http://localhost:' + PORT + '/master/THE_VELVET_MASTER.html');
  console.log('  Master Control: gateway dashboard (sirf Ahtisham) 🎛️');
  console.log('');
  console.log('  Server chal raha hai. Band karne ke liye Ctrl+C dabayen.');
});
