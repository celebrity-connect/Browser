const http = require('http');
const https = require('https');
const url = require('url');
const path = require('path');

// ─── Shared Session State ───────────────────────────────────────────────────
let sharedState = {
  currentUrl: 'https://www.google.com',
  pageContent: '',
  pageTitle: 'New Tab',
  loading: false,
  history: [],
  historyIndex: -1
};

let clients = []; // SSE clients for real-time sync

// ─── Fetch a URL and rewrite links to go through proxy ──────────────────────
function fetchPage(targetUrl, callback) {
  try {
    const parsed = url.parse(targetUrl);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const options = {
      hostname: parsed.hostname,
      path: parsed.path || '/',
      port: parsed.port || (isHttps ? 443 : 80),
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'identity',
        'Connection': 'close'
      },
      timeout: 15000
    };

    const req = lib.request(options, (res) => {
      // Follow redirects
      if ((res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 303 || res.statusCode === 307) && res.headers.location) {
        let redirectUrl = res.headers.location;
        if (redirectUrl.startsWith('/')) {
          redirectUrl = `${parsed.protocol}//${parsed.hostname}${redirectUrl}`;
        }
        return fetchPage(redirectUrl, callback);
      }

      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        // Rewrite links and resources to go through proxy
        const base = `${parsed.protocol}//${parsed.hostname}`;
        let rewritten = data
          // Rewrite absolute href links
          .replace(/href="(https?:\/\/[^"]+)"/g, (m, u) => `href="/proxy?url=${encodeURIComponent(u)}"`)
          // Rewrite relative href links
          .replace(/href="(\/[^"]+)"/g, (m, u) => `href="/proxy?url=${encodeURIComponent(base + u)}"`)
          // Rewrite absolute src
          .replace(/src="(https?:\/\/[^"]+)"/g, (m, u) => `src="/proxy?url=${encodeURIComponent(u)}"`)
          // Rewrite relative src
          .replace(/src="(\/[^"]+)"/g, (m, u) => `src="/proxy?url=${encodeURIComponent(base + u)}"`)
          // Rewrite action forms
          .replace(/action="(https?:\/\/[^"]+)"/g, (m, u) => `action="/proxy?url=${encodeURIComponent(u)}"`)
          .replace(/action="(\/[^"]+)"/g, (m, u) => `action="/proxy?url=${encodeURIComponent(base + u)}"`);

        // Extract title
        const titleMatch = rewritten.match(/<title[^>]*>([^<]*)<\/title>/i);
        const pageTitle = titleMatch ? titleMatch[1].trim() : parsed.hostname;

        callback(null, rewritten, pageTitle);
      });
    });

    req.on('error', (e) => callback(e));
    req.on('timeout', () => { req.destroy(); callback(new Error('Request timed out')); });
    req.end();

  } catch (e) {
    callback(e);
  }
}

// ─── Broadcast state to all SSE clients ─────────────────────────────────────
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  clients = clients.filter(res => {
    try { res.write(msg); return true; } catch (e) { return false; }
  });
}

// ─── Main UI HTML ────────────────────────────────────────────────────────────
function getUI() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
<title>CloudBrowser</title>
<style>
  :root {
    --bg: #0f0f0f;
    --surface: #1a1a1a;
    --border: #2a2a2a;
    --accent: #3b82f6;
    --accent2: #60a5fa;
    --text: #e5e5e5;
    --muted: #6b7280;
    --danger: #ef4444;
    --success: #22c55e;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif;
    height: 100dvh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    user-select: none;
  }

  /* ── Top Bar ── */
  #topbar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    min-height: 56px;
    flex-shrink: 0;
  }
  .nav-btn {
    background: var(--bg);
    border: 1px solid var(--border);
    color: var(--text);
    width: 36px;
    height: 36px;
    border-radius: 8px;
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: background 0.15s, border-color 0.15s;
    -webkit-tap-highlight-color: transparent;
  }
  .nav-btn:active { background: var(--border); }
  .nav-btn:disabled { opacity: 0.3; }

  #url-wrap {
    flex: 1;
    display: flex;
    align-items: center;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 0 10px;
    height: 36px;
    transition: border-color 0.2s;
  }
  #url-wrap:focus-within { border-color: var(--accent); }
  #url-input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--text);
    font-size: 14px;
    min-width: 0;
    /* Forces native keyboard on iOS */
    -webkit-appearance: none;
    appearance: none;
  }
  #url-input::placeholder { color: var(--muted); }
  #go-btn {
    background: var(--accent);
    border: none;
    color: white;
    padding: 0 14px;
    height: 36px;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
    -webkit-tap-highlight-color: transparent;
    transition: background 0.15s;
  }
  #go-btn:active { background: var(--accent2); }

  /* ── Status Bar ── */
  #statusbar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 12px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    font-size: 11px;
    color: var(--muted);
    flex-shrink: 0;
  }
  #status-dot {
    width: 7px; height: 7px;
    border-radius: 50%;
    background: var(--success);
    flex-shrink: 0;
  }
  #status-dot.loading { background: var(--accent); animation: pulse 1s infinite; }
  #status-dot.error { background: var(--danger); }
  #users-count {
    margin-left: auto;
    background: var(--border);
    padding: 2px 8px;
    border-radius: 20px;
    font-size: 11px;
    color: var(--text);
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; } 50% { opacity: 0.3; }
  }

  /* ── Content Frame ── */
  #content-wrap {
    flex: 1;
    overflow: hidden;
    position: relative;
    background: white;
  }
  #page-frame {
    width: 100%;
    height: 100%;
    border: none;
    background: white;
  }
  #loading-overlay {
    position: absolute;
    inset: 0;
    background: var(--bg);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    z-index: 10;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s;
  }
  #loading-overlay.visible { opacity: 1; pointer-events: all; }
  .spinner {
    width: 36px; height: 36px;
    border: 3px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  #loading-text { color: var(--muted); font-size: 13px; }

  /* ── Error View ── */
  #error-view {
    display: none;
    position: absolute;
    inset: 0;
    background: var(--bg);
    align-items: center;
    justify-content: center;
    flex-direction: column;
    gap: 12px;
    text-align: center;
    padding: 24px;
    z-index: 11;
  }
  #error-view.visible { display: flex; }
  #error-icon { font-size: 40px; }
  #error-msg { color: var(--muted); font-size: 14px; }
  #retry-btn {
    background: var(--accent);
    border: none;
    color: white;
    padding: 10px 24px;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    margin-top: 4px;
  }
</style>
</head>
<body>

<div id="topbar">
  <button class="nav-btn" id="back-btn" title="Back" disabled>&#8592;</button>
  <button class="nav-btn" id="fwd-btn" title="Forward" disabled>&#8594;</button>
  <div id="url-wrap">
    <input
      id="url-input"
      type="url"
      inputmode="url"
      autocomplete="off"
      autocorrect="off"
      autocapitalize="none"
      spellcheck="false"
      placeholder="Enter a URL..."
    />
  </div>
  <button id="go-btn">Go</button>
</div>

<div id="statusbar">
  <div id="status-dot"></div>
  <span id="status-text">Ready</span>
  <span id="users-count">👥 1</span>
</div>

<div id="content-wrap">
  <div id="loading-overlay">
    <div class="spinner"></div>
    <div id="loading-text">Loading...</div>
  </div>
  <div id="error-view">
    <div id="error-icon">⚠️</div>
    <div id="error-msg">Could not load this page.</div>
    <button id="retry-btn">Try Again</button>
  </div>
  <iframe id="page-frame" sandbox="allow-same-origin allow-forms allow-scripts"></iframe>
</div>

<script>
  const urlInput = document.getElementById('url-input');
  const goBtn = document.getElementById('go-btn');
  const backBtn = document.getElementById('back-btn');
  const fwdBtn = document.getElementById('fwd-btn');
  const pageFrame = document.getElementById('page-frame');
  const loadingOverlay = document.getElementById('loading-overlay');
  const loadingText = document.getElementById('loading-text');
  const errorView = document.getElementById('error-view');
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const usersCount = document.getElementById('users-count');
  const retryBtn = document.getElementById('retry-btn');

  // ── SSE for real-time sync ──────────────────────────────────────────────
  const evtSource = new EventSource('/events');

  evtSource.addEventListener('state', (e) => {
    const state = JSON.parse(e.data);
    applyState(state);
  });

  evtSource.addEventListener('users', (e) => {
    const { count } = JSON.parse(e.data);
    usersCount.textContent = '👥 ' + count;
  });

  evtSource.addEventListener('loading', (e) => {
    const { loading, url: loadUrl } = JSON.parse(e.data);
    if (loading) {
      showLoading(loadUrl);
    } else {
      hideLoading();
    }
  });

  evtSource.addEventListener('error_event', (e) => {
    const { message } = JSON.parse(e.data);
    showError(message);
  });

  // ── Apply shared state ──────────────────────────────────────────────────
  function applyState(state) {
    urlInput.value = state.currentUrl || '';
    if (state.pageContent) {
      const blob = new Blob([state.pageContent], { type: 'text/html' });
      const blobUrl = URL.createObjectURL(blob);
      pageFrame.src = blobUrl;
      hideLoading();
      errorView.classList.remove('visible');
    }
    document.title = state.pageTitle || 'CloudBrowser';
    backBtn.disabled = state.historyIndex <= 0;
    fwdBtn.disabled = state.historyIndex >= state.history.length - 1;
    setStatus('Ready', '');
  }

  // ── Navigate ────────────────────────────────────────────────────────────
  function navigate(rawUrl) {
    let target = rawUrl.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) {
      // If it looks like a domain, add https
      if (/^[\w-]+\.[\w.-]+/.test(target)) {
        target = 'https://' + target;
      } else {
        // Treat as Google search
        target = 'https://www.google.com/search?q=' + encodeURIComponent(target);
      }
    }
    urlInput.value = target;
    urlInput.blur();
    showLoading(target);
    fetch('/navigate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: target })
    }).catch(() => showError('Network error'));
  }

  goBtn.addEventListener('click', () => navigate(urlInput.value));
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); navigate(urlInput.value); }
  });

  backBtn.addEventListener('click', () => {
    fetch('/back', { method: 'POST' }).catch(() => {});
  });

  fwdBtn.addEventListener('click', () => {
    fetch('/forward', { method: 'POST' }).catch(() => {});
  });

  retryBtn.addEventListener('click', () => {
    navigate(urlInput.value);
  });

  // ── UI Helpers ──────────────────────────────────────────────────────────
  function showLoading(loadUrl) {
    errorView.classList.remove('visible');
    loadingOverlay.classList.add('visible');
    loadingText.textContent = 'Loading ' + (loadUrl || '...');
    statusDot.className = 'loading';
    statusText.textContent = 'Loading...';
  }

  function hideLoading() {
    loadingOverlay.classList.remove('visible');
    statusDot.className = '';
    statusText.textContent = 'Ready';
  }

  function showError(msg) {
    loadingOverlay.classList.remove('visible');
    errorView.classList.add('visible');
    document.getElementById('error-msg').textContent = msg || 'Could not load this page.';
    statusDot.className = 'error';
    statusText.textContent = 'Error';
  }

  function setStatus(text, type) {
    statusText.textContent = text;
    statusDot.className = type || '';
  }

  // ── Fetch initial state on load ─────────────────────────────────────────
  fetch('/state')
    .then(r => r.json())
    .then(state => applyState(state))
    .catch(() => setStatus('Could not connect', 'error'));
</script>
</body>
</html>`;
}

// ─── HTTP Server ─────────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;

  // ── CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');

  // ── Serve UI
  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(getUI());
    return;
  }

  // ── SSE — real-time state sync
  if (pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(':\n\n'); // keep-alive comment

    clients.push(res);
    const userCount = clients.length;
    broadcast('users', { count: userCount });

    // Send current state to new client
    res.write(`event: state\ndata: ${JSON.stringify(sharedState)}\n\n`);

    // Keep-alive ping every 20s
    const ping = setInterval(() => {
      try { res.write(':\n\n'); } catch (e) { clearInterval(ping); }
    }, 20000);

    req.on('close', () => {
      clearInterval(ping);
      clients = clients.filter(c => c !== res);
      broadcast('users', { count: clients.length });
    });
    return;
  }

  // ── Get current state (REST)
  if (pathname === '/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(sharedState));
    return;
  }

  // ── Navigate — POST { url }
  if (pathname === '/navigate' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { url: targetUrl } = JSON.parse(body);
        if (!targetUrl) { res.writeHead(400); res.end('Missing url'); return; }

        // Push to history
        if (sharedState.historyIndex < sharedState.history.length - 1) {
          sharedState.history = sharedState.history.slice(0, sharedState.historyIndex + 1);
        }
        sharedState.history.push(targetUrl);
        sharedState.historyIndex = sharedState.history.length - 1;
        sharedState.currentUrl = targetUrl;
        sharedState.loading = true;

        broadcast('loading', { loading: true, url: targetUrl });

        fetchPage(targetUrl, (err, html, title) => {
          sharedState.loading = false;
          if (err) {
            broadcast('error_event', { message: 'Could not load: ' + err.message });
          } else {
            sharedState.pageContent = html;
            sharedState.pageTitle = title;
            broadcast('state', sharedState);
          }
        });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400); res.end('Bad request');
      }
    });
    return;
  }

  // ── Back
  if (pathname === '/back' && req.method === 'POST') {
    if (sharedState.historyIndex > 0) {
      sharedState.historyIndex--;
      const targetUrl = sharedState.history[sharedState.historyIndex];
      sharedState.currentUrl = targetUrl;
      broadcast('loading', { loading: true, url: targetUrl });
      fetchPage(targetUrl, (err, html, title) => {
        if (!err) {
          sharedState.pageContent = html;
          sharedState.pageTitle = title;
          broadcast('state', sharedState);
        } else {
          broadcast('error_event', { message: 'Could not load: ' + err.message });
        }
      });
    }
    res.writeHead(200); res.end('ok');
    return;
  }

  // ── Forward
  if (pathname === '/forward' && req.method === 'POST') {
    if (sharedState.historyIndex < sharedState.history.length - 1) {
      sharedState.historyIndex++;
      const targetUrl = sharedState.history[sharedState.historyIndex];
      sharedState.currentUrl = targetUrl;
      broadcast('loading', { loading: true, url: targetUrl });
      fetchPage(targetUrl, (err, html, title) => {
        if (!err) {
          sharedState.pageContent = html;
          sharedState.pageTitle = title;
          broadcast('state', sharedState);
        } else {
          broadcast('error_event', { message: 'Could not load: ' + err.message });
        }
      });
    }
    res.writeHead(200); res.end('ok');
    return;
  }

  // ── Proxy — fetch a resource (images, css, etc.)
  if (pathname === '/proxy') {
    const targetUrl = parsed.query.url;
    if (!targetUrl) { res.writeHead(400); res.end('Missing url'); return; }
    try {
      const parsedTarget = url.parse(decodeURIComponent(targetUrl));
      const isHttps = parsedTarget.protocol === 'https:';
      const lib = isHttps ? https : http;
      const options = {
        hostname: parsedTarget.hostname,
        path: parsedTarget.path || '/',
        port: parsedTarget.port || (isHttps ? 443 : 80),
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
          'Accept': '*/*',
          'Connection': 'close'
        },
        timeout: 10000
      };
      const proxyReq = lib.request(options, (proxyRes) => {
        res.writeHead(proxyRes.statusCode, {
          'Content-Type': proxyRes.headers['content-type'] || 'application/octet-stream',
          'Access-Control-Allow-Origin': '*'
        });
        proxyRes.pipe(res);
      });
      proxyReq.on('error', () => { res.writeHead(502); res.end('Proxy error'); });
      proxyReq.on('timeout', () => { proxyReq.destroy(); res.writeHead(504); res.end('Timeout'); });
      proxyReq.end();
    } catch (e) {
      res.writeHead(400); res.end('Bad proxy url');
    }
    return;
  }

  res.writeHead(404); res.end('Not found');
});

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('╔══════════════════════════════════════╗');
  console.log('║       CloudBrowser is running!       ║');
  console.log('╠══════════════════════════════════════╣');
  console.log(`║  Local:  http://localhost:${PORT}       ║`);
  console.log('║  Share:  Run localtunnel (see below) ║');
  console.log('╚══════════════════════════════════════╝');
  console.log('');
  console.log('To get a shareable link, open a new iSH tab and run:');
  console.log('  npx localtunnel --port 3000');
  console.log('');
});
