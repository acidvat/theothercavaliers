/* ---------- OPTIONAL CONFIG ----------
   Leave blank to auto-detect from the URL this page is loaded from.
   Or set manually, or pass ?user=...&repo=...&ref=... in the URL. */
const CONFIG = { user: "", repo: "", ref: "" };

const IMG = ["png","jpg","jpeg","gif","webp","svg","ico","bmp","avif"];
const VIDEO = ["mp4","webm","ogv","mov"];
const AUDIO = ["mp3","wav","ogg","m4a","flac"];
const BINARY = ["zip","gz","tgz","tar","7z","rar","bz2","xz","exe","dll","so","dylib","bin","iso","dmg","apk","jar",
  "class","pyc","wasm","woff","woff2","ttf","otf","eot","doc","docx","xls","xlsx","ppt","pptx","psd","sqlite","db","mkv","avi"];
const HIDDEN = ["index.svg", "index.html", "viewer.js", "style.css", "files.json"];
const XHTML = "http://www.w3.org/1999/xhtml";
const SVGNS = "http://www.w3.org/2000/svg";
const MAX_TEXT = 1500000;
const GRACE_MS = 600;   // how long to wait before showing the loading screen

const $ = id => document.querySelector("#" + id);
let repo = {}, files = [], currentPath = null, currentText = "", showSource = false, token = 0, blobUrl = null;
let loadDone = false;

/* Build XHTML elements (innerHTML is strict XML in SVG documents, so avoid it) */
function h(tag, props = {}, ...kids) {
  const el = document.createElementNS(XHTML, tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.setAttribute("class", v);
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el[k] = v;
    else el.setAttribute(k, v);
  }
  kids.forEach(c => el.append(c));
  return el;
}
const setContent = (...nodes) => $("view").replaceChildren(...nodes);
const msg = (text, error) => h("div", { class: "msg" + (error ? " error" : ""), text });
const status = text => { const m = $("repoMeta"); if (m) m.textContent = text; };
/* Saved settings (title, favicon, panic key…). Wrapped in try/catch: storage can be blocked. */
const Store = {
  get(k, d) { try { const v = localStorage.getItem("repo-viewer:" + k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem("repo-viewer:" + k, JSON.stringify(v)); } catch (_) {} }
};
/* Close every top-bar menu except one */
function closeMenus(except) {
  document.querySelectorAll(".cloak-menu.open").forEach(m => { if (m !== except) m.classList.remove("open"); });
  document.querySelectorAll(".tab").forEach(t => {
    const m = t.parentNode && t.parentNode.querySelector(".cloak-menu");
    t.setAttribute("aria-expanded", m && m.classList.contains("open") ? "true" : "false");
  });
}
const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : n > 1024 ? Math.round(n / 1024) + " KB" : n + " B";

/* ======================================================================
   Loading screen + Minesweeper
   Shown only if the file buttons are not on the sidebar shortly after
   start-up. It never closes by itself: once the files are on the sidebar
   it offers a "Go to files list" button instead.
   ====================================================================== */
const Loader = (() => {
  const TITLE_WAIT  = "Files not loaded yet, play minesweeper while you wait";
  const TITLE_READY = "Files loaded";
  const TITLE_FAIL  = "Couldn’t load the files";

  const CSS = `
    .ms-overlay { position: absolute; top: 0; right: 0; bottom: 0; left: 0; z-index: 50; display: none;
      flex-direction: column; align-items: center; gap: 10px; padding: 16px 14px 12px; overflow: auto;
      background: rgba(0, 0, 0, .9); color: var(--text); }
    .ms-title { font-size: 18px; font-weight: 700; text-align: center; line-height: 1.3; max-width: 560px; }
    .ms-ready { display: none; align-items: center; justify-content: center; gap: 12px; flex-wrap: wrap;
      padding: 8px 12px; border-radius: 8px; border: 1px solid var(--accent); background: var(--accent-bg); font-size: 14px; }
    .tbtn.ms-go { background: var(--accent); border-color: var(--accent); color: #000; font-size: 14px; font-weight: 700; padding: 7px 16px; }
    .tbtn.ms-go:hover { color: #000; filter: brightness(1.12); }
    .ms-error { display: none; max-width: 560px; text-align: center; color: var(--danger); font-size: 13px; line-height: 1.5; }
    .ms-error > div { margin-bottom: 4px; }
    .ms-actions { display: flex; gap: 8px; justify-content: center; margin-top: 10px; }
    .ms-hint { font-size: 12px; color: var(--muted); text-align: center; }
    .ms-wrap { flex: 1; min-height: 260px; width: 100%; display: flex; justify-content: center; }
    .ms-svg { flex: 1 1 auto; min-width: 0; max-width: 560px; align-self: stretch; }
    .ms-svg text { pointer-events: none; user-select: none; -webkit-user-select: none; }
    .ms-svg .u { cursor: pointer; }
    .ms-svg .u:hover { fill: #bfe17d; }
    .ms-svg .btn { cursor: pointer; }
    .ms-svg .mi { cursor: pointer; }
    .ms-svg .mi:hover { fill: #6a9e44; }
    .ms-svg .pa:hover { fill: #f1d9bc; }
  `;

  let overlay, titleEl, readyBox, errBox;
  let mounted = false, shown = false, dismissed = false, poll = null, grace = null;

  /* Are the file buttons really on the sidebar? (checks the page itself, not just the download) */
  const filesVisible = () => document.querySelectorAll("#fileList .file-btn").length > 0;
  /* A repo with nothing else in it counts as "loaded" too */
  const sidebarReady = () => filesVisible() || (loadDone && files.length === 0);

  function mount() {
    if (mounted) return;
    mounted = true;
    const style = h("style");
    style.textContent = CSS;
    $("app").appendChild(style);

    titleEl  = h("div", { class: "ms-title", text: TITLE_WAIT });
    readyBox = h("div", { class: "ms-ready" },
      h("span", { text: "The files list is ready." }),
      h("button", { class: "tbtn ms-go", onclick: dismiss, text: "Go to files list" }));
    errBox   = h("div", { class: "ms-error" });
    const hint = h("div", { class: "ms-hint", text: "Click to dig. Right-click to flag a mine." });
    const wrap = h("div", { class: "ms-wrap" });
    overlay  = h("div", { class: "ms-overlay" }, titleEl, readyBox, errBox, hint, wrap);
    $("body").appendChild(overlay);

    try { createMinesweeper(wrap); }
    catch (e) { wrap.append(msg("Minesweeper couldn’t start: " + e.message, true)); }
  }

  function show() {
    if (dismissed) return;
    mount();
    overlay.style.display = "flex";
    shown = true;
  }

  function dismiss() {
    dismissed = true;
    clearInterval(poll); clearTimeout(grace);
    if (overlay) overlay.style.display = "none";
  }

  function check() {
    if (!sidebarReady()) return;
    clearInterval(poll); clearTimeout(grace);
    if (shown && !dismissed) {
      titleEl.textContent = TITLE_READY;
      errBox.style.display = "none";
      readyBox.style.display = "flex";   // offer the button; do NOT leave the game automatically
    }
  }

  function start() {
    clearInterval(poll); clearTimeout(grace);
    if (mounted) {
      titleEl.textContent = TITLE_WAIT;
      readyBox.style.display = "none";
      errBox.style.display = "none";
    }
    grace = setTimeout(() => { if (!sidebarReady()) show(); }, GRACE_MS);
    poll = setInterval(check, 400);
  }

  function fail(lines) {
    clearInterval(poll); clearTimeout(grace);
    if (dismissed) return;
    show();
    titleEl.textContent = TITLE_FAIL;
    readyBox.style.display = "none";
    errBox.replaceChildren(
      ...lines.map(t => h("div", { class: t.startsWith("$ ") ? "code" : "", text: t })),
      h("div", { class: "ms-actions" },
        h("button", { class: "tbtn", onclick: () => init(), text: "Retry" }),
        h("button", { class: "tbtn", onclick: dismiss, text: "Show details" })));
    errBox.style.display = "block";
  }

  const isOpen = () => shown && !dismissed;

  return { start, check, fail, isOpen };
})();

/* ---------- Minesweeper (embedded) ---------- */
function createMinesweeper(parent) {
  const NS = SVGNS, W = 450, H0 = 56;
  const LV = { Easy: [10, 8, 10], Medium: [18, 14, 40], Hard: [24, 20, 99] };
  const COL = ['','#1976d2','#388e3c','#d32f2f','#7b1fa2','#ff8f00','#0097a7','#424242','#9e9e9e'];
  const MC = ['#e53935','#1e88e5','#fb8c00','#8e24aa','#00acc1','#fdd835','#ec407a'];
  let lv = 'Easy', C, R, M, cs, grid, all, over, started, timer, t, flags, rev;

  function el(tag, a, p) { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); p && p.appendChild(e); return e; }
  function clear(g) { while (g.firstChild) g.removeChild(g.firstChild); }
  const nb = c => { const a = []; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { if (!i && !j) continue; const x = grid[c.r + i] && grid[c.r + i][c.c + j]; x && a.push(x); } return a; };

  /* ----- static interface ----- */
  const svg = el('svg', { viewBox: '0 0 450 416', class: 'ms-svg', 'font-family': "Roboto,'Google Sans',Arial,sans-serif" }, parent);
  const bg = el('rect', { width: 450, height: 416, fill: '#578a34' }, svg);
  el('rect', { width: 450, height: 56, fill: '#4a752c' }, svg);

  const dd = el('g', { class: 'btn' }, svg);
  el('rect', { x: 12, y: 12, width: 104, height: 32, rx: 4, fill: '#578a34' }, dd);
  const lvl = el('text', { x: 26, y: 29, fill: '#fff', 'font-size': 15, 'font-weight': 700, 'dominant-baseline': 'central' }, dd);
  lvl.textContent = 'Easy';
  el('polygon', { points: '94,26 106,26 100,33', fill: '#fff' }, dd);

  const flagIcon = el('g', { transform: 'translate(196,14)' }, svg);
  el('rect', { x: 2, y: 1, width: 3, height: 26, rx: 1, fill: '#f5f5f5' }, flagIcon);
  el('path', { d: 'M5 1 L22 9 L5 17Z', fill: '#f44336' }, flagIcon);
  const fc = el('text', { x: 228, y: 29, fill: '#fff', 'font-size': 22, 'font-weight': 700, 'dominant-baseline': 'central' }, svg);
  fc.textContent = '10';

  const clockIcon = el('g', { transform: 'translate(300,14)' }, svg);
  el('circle', { cx: 14, cy: 16, r: 10, fill: 'none', stroke: '#fff', 'stroke-width': 3 }, clockIcon);
  el('rect', { x: 11, y: 0, width: 6, height: 4, rx: 1, fill: '#fff' }, clockIcon);
  el('path', { d: 'M14 16 L14 10', stroke: '#fff', 'stroke-width': 2.5, 'stroke-linecap': 'round' }, clockIcon);
  const tm = el('text', { x: 332, y: 29, fill: '#fff', 'font-size': 22, 'font-weight': 700, 'dominant-baseline': 'central' }, svg);
  tm.textContent = '0';

  const board = el('g', { transform: 'translate(0,56)' }, svg);
  const end = el('g', { transform: 'translate(0,56)' }, svg);
  const menu = el('g', { display: 'none' }, svg);
  el('rect', { x: 12, y: 46, width: 104, height: 102, rx: 4, fill: '#4a752c' }, menu);

  /* ----- game ----- */
  function newGame() {
    [C, R, M] = LV[lv]; cs = W / C; clearInterval(timer);
    t = 0; started = false; over = false; flags = 0; rev = 0;
    const bh = R * cs, H = H0 + bh;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    bg.setAttribute('height', H);
    lvl.textContent = lv; tm.textContent = 0; fc.textContent = M;
    clear(end); clear(board);
    grid = []; all = [];
    for (let r = 0; r < R; r++) {
      grid[r] = [];
      for (let c = 0; c < C; c++) {
        const g = el('g', {}, board);
        const k = { r, c, mine: false, n: 0, open: false, flag: false };
        k.rect = el('rect', { x: c * cs, y: r * cs, width: cs + .5, height: cs + .5 }, g);
        k.content = el('g', {}, g);
        g.addEventListener('click', () => click(k));
        g.addEventListener('contextmenu', e => { e.preventDefault(); toggle(k); });
        grid[r][c] = k; all.push(k); draw(k);
      }
    }
  }

  function draw(k) {
    const odd = (k.r + k.c) % 2, x = (k.c + .5) * cs, y = (k.r + .5) * cs, g = k.content;
    clear(g);
    k.rect.setAttribute('fill', k.open ? (odd ? '#d7b899' : '#e5c29f') : (odd ? '#a2d149' : '#aad751'));
    k.rect.setAttribute('class', k.open ? '' : 'u');
    if (k.open && k.mine) {
      el('circle', { cx: x, cy: y, r: cs * .3, fill: k.mc }, g);
      el('circle', { cx: x - cs * .09, cy: y - cs * .09, r: cs * .08, fill: '#fff', 'fill-opacity': .55 }, g);
    } else if (k.open && k.n) {
      const tx = el('text', { x, y: y + cs * .03, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': cs * .6, 'font-weight': 700, fill: COL[k.n] }, g);
      tx.textContent = k.n;
    } else if (!k.open && k.flag) {
      el('rect', { x: x - cs * .14, y: y - cs * .3, width: cs * .07, height: cs * .6, rx: cs * .02, fill: '#5d4037' }, g);
      el('path', { d: `M${x - cs * .07} ${y - cs * .3} L${x + cs * .27} ${y - cs * .14} L${x - cs * .07} ${y + cs * .02}Z`, fill: '#e53935' }, g);
      el('rect', { x: x - cs * .22, y: y + cs * .27, width: cs * .28, height: cs * .06, rx: cs * .02, fill: '#5d4037' }, g);
    }
  }

  function start(c0) {
    const safe = new Set([c0, ...nb(c0)]);
    const pool = all.filter(k => !safe.has(k));
    for (let i = 0; i < M; i++) {
      const j = Math.floor(Math.random() * pool.length);
      const k = pool.splice(j, 1)[0];
      k.mine = true; k.mc = MC[Math.floor(Math.random() * MC.length)];
    }
    all.forEach(k => k.n = nb(k).filter(x => x.mine).length);
    started = true;
    timer = setInterval(() => { t = Math.min(999, t + 1); tm.textContent = t; }, 1000);
  }

  function reveal(c0) {
    const st = [c0];
    while (st.length && !over) {
      const k = st.pop();
      if (k.open || k.flag) continue;
      k.open = true; rev++; draw(k);
      if (k.mine) { lose(); return; }
      if (!k.n) nb(k).forEach(x => !x.open && !x.flag && st.push(x));
    }
  }

  function click(k) {
    closeMenu();
    if (over || k.flag) return;
    if (k.open) {
      if (k.n && nb(k).filter(x => x.flag).length === k.n) nb(k).forEach(x => !over && reveal(x));
    } else {
      if (!started) start(k);
      reveal(k);
    }
    if (!over && rev === C * R - M) win();
  }

  function toggle(k) {
    if (over || k.open) return;
    k.flag = !k.flag; flags += k.flag ? 1 : -1;
    fc.textContent = M - flags; draw(k);
  }

  function lose() {
    over = true; clearInterval(timer);
    all.forEach(k => { if (k.mine && !k.flag) { k.open = true; draw(k); } });
    setTimeout(() => finish(false), 700);
  }
  function win() {
    over = true; clearInterval(timer);
    all.forEach(k => { if (k.mine && !k.flag) { k.flag = true; draw(k); } });
    flags = M; fc.textContent = 0;
    setTimeout(() => finish(true), 500);
  }

  function finish(won) {
    const g = end, bh = R * cs, cx = W / 2, cy = bh / 2;
    el('rect', { width: W, height: bh, fill: '#000', 'fill-opacity': .35 }, g);
    el('rect', { x: cx - 125, y: cy - 85, width: 250, height: 170, rx: 10, fill: '#4a752c' }, g);
    const tx = (s, y, sz, w) => { const e = el('text', { x: cx, y, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': sz, 'font-weight': w, fill: '#fff' }, g); e.textContent = s; };
    tx(won ? 'You win!' : 'Game over', cy - 48, 28, 700);
    tx(won ? `Cleared in ${t} seconds` : `${lv} · ${M} mines`, cy - 12, 15, 400);
    const b = el('g', { class: 'btn' }, g);
    el('rect', { class: 'pa', x: cx - 80, y: cy + 22, width: 160, height: 42, rx: 6, fill: '#e5c29f' }, b);
    const bt = el('text', { x: cx, y: cy + 43, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 17, 'font-weight': 700, fill: '#4a752c' }, b);
    bt.textContent = 'Play again';
    b.addEventListener('click', newGame);
  }

  /* difficulty menu */
  Object.keys(LV).forEach((n, i) => {
    const g = el('g', {}, menu);
    el('rect', { class: 'mi', x: 12, y: 46 + i * 34, width: 104, height: 34, fill: '#4a752c' }, g);
    const tt = el('text', { x: 26, y: 63 + i * 34, 'dominant-baseline': 'central', 'font-size': 15, 'font-weight': 500, fill: '#fff' }, g);
    tt.textContent = n;
    g.addEventListener('click', e => { e.stopPropagation(); lv = n; closeMenu(); newGame(); });
  });
  function closeMenu() { menu.setAttribute('display', 'none'); }
  dd.addEventListener('click', e => { e.stopPropagation(); menu.setAttribute('display', menu.getAttribute('display') === 'none' ? 'inline' : 'none'); });
  svg.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('click', closeMenu);

  newGame();
}

/* ======================================================================
   Binary rain background (green 1s and 0s)
   ====================================================================== */
function startRain(canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const FONT = 16;
  const still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let w = 0, hgt = 0, cols = 0, drops = [], last = 0;
  const bit = () => (Math.random() < 0.5 ? "0" : "1");

  function resize() {
    w = canvas.clientWidth; hgt = canvas.clientHeight;
    if (!w || !hgt) return;
    canvas.width = w; canvas.height = hgt;
    cols = Math.ceil(w / FONT);
    drops = Array.from({ length: cols }, () => Math.random() * -40);
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, hgt);
    ctx.font = FONT + "px ui-monospace, Menlo, Consolas, monospace";
    if (still) drawStill();
  }
  function drawStill() {   // reduced-motion: one quiet frame instead of animation
    ctx.fillStyle = "rgba(0,255,65,.16)";
    for (let i = 0; i < cols * 14; i++) ctx.fillText(bit(), Math.floor(Math.random() * cols) * FONT, Math.random() * hgt);
  }
  function frame(t) {
    requestAnimationFrame(frame);
    if (still || document.hidden || !w || t - last < 55) return;
    last = t;
    ctx.fillStyle = "rgba(0,0,0,.085)";   // fades older digits into trails
    ctx.fillRect(0, 0, w, hgt);
    for (let i = 0; i < cols; i++) {
      const y = drops[i] * FONT;
      if (y > 0) {
        ctx.fillStyle = Math.random() < 0.08 ? "#c9ffd4" : "#00ff41";
        ctx.fillText(bit(), i * FONT, y);
      }
      if (y > hgt && Math.random() > 0.975) drops[i] = 0;
      drops[i] += 1;
    }
  }
  if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas);
  window.addEventListener("resize", resize);
  requestAnimationFrame(() => { resize(); requestAnimationFrame(frame); });
}

/* ======================================================================
   Cloaking: about:blank / Blob URL / data:text
   The viewer is placed inside an iframe on a page with the chosen kind of
   address. The iframe URL carries ?cloak=<type> so the viewer knows it is
   cloaked and can show the status box.
   ====================================================================== */
const Cloak = (() => {
  const TYPES = {
    about: { label: "about:blank", text: "Opens the viewer inside an about:blank page, so the address bar reads about:blank. It opens in a new tab and replaces this one." },
    blob:  { label: "Blob URL",    text: "Switches this tab to a blob: address that your browser generates on the fly." },
    data:  { label: "data:text",   text: "Switches this tab to a data:text/html address. Most browsers block this, so you may need to paste the address in yourself." }
  };
  const esc = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  function detect() {
    let framed = false;
    try { framed = window.top !== window.self; } catch (_) { framed = true; }
    if (!framed) return null;
    const p = new URLSearchParams(location.search).get("cloak");
    if (p && TYPES[p]) return p;
    try {   // same-origin parents can be recognised by their protocol
      const proto = window.top.location.protocol;
      if (proto === "blob:") return "blob";
      if (proto === "about:") return "about";
    } catch (_) {}
    return null;
  }

  const active = detect();
  let menu, tabBtn, titleInput, iconInput, noteEl, optBtns = [];

  const frameSrc = key => { const u = new URL(location.href); u.searchParams.set("cloak", key); return u.href; };
  /* Favicon must be a full http(s) address or a data:image URL. "" = none, null = invalid */
  function cleanIcon(v) {
    v = String(v || "").trim();
    if (!v) return "";
    if (/^https?:\/\/\S+$/i.test(v) || /^data:image\/[a-z0-9.+-]+[;,]/i.test(v)) return v;
    return null;
  }
  const pageHtml = (src, title, icon) =>
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>" + esc(title) + "</title>" +
    (icon ? '<link rel="icon" href="' + esc(icon) + '">' : "") + "<style>html,body{margin:0;height:100%;background:#000}" +
    "iframe{display:block;border:0;width:100%;height:100%}</style></head><body>" +
    '<iframe src="' + esc(src) + '" allow="fullscreen; clipboard-write" allowfullscreen></iframe></body></html>';

  function setNote(text, isErr) {
    noteEl.className = "cm-note" + (isErr ? " err" : "");
    noteEl.replaceChildren(document.createTextNode(text || ""));
  }

  /* If this page is still here shortly after, the browser refused to navigate */
  function watchNavigation(onStuck) {
    let left = false;
    const mark = () => { left = true; };
    window.addEventListener("pagehide", mark, { once: true });
    window.addEventListener("beforeunload", mark, { once: true });
    setTimeout(() => { if (!left) onStuck(); }, 1200);
  }

  function openBlob(html) {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    setNote("Switching this tab to a blob: address…");
    watchNavigation(() => setNote("Your browser didn’t switch to the blob: address.", true));
    location.assign(url);
  }

  function openAbout(title, src, icon) {
    /* A page can’t turn its own tab into about:blank and fill it, so the
       blank page opens in a new tab and this tab is then closed or blanked.
       The page is built with DOM calls (not document.write), which keeps its
       address as plain about:blank. */
    const w = window.open("about:blank", "_blank");
    if (!w) { setNote("Pop-up blocked. Allow pop-ups for this site, then try again.", true); return; }
    const d = w.document;
    d.title = title;
    if (icon) {
      const lk = d.createElement("link");
      lk.setAttribute("rel", "icon");
      lk.setAttribute("href", icon);
      d.head.appendChild(lk);
    }
    const st = d.createElement("style");
    st.textContent = "html,body{margin:0;height:100%;background:#000}iframe{display:block;border:0;width:100%;height:100%}";
    d.head.appendChild(st);
    const fr = d.createElement("iframe");
    fr.setAttribute("allow", "fullscreen; clipboard-write");
    fr.setAttribute("allowfullscreen", "");
    fr.src = src;
    d.body.appendChild(fr);
    setNote("Opened in a new about:blank tab. This tab is being closed.");
    setTimeout(() => {
      try { window.close(); } catch (_) {}
      setTimeout(() => location.replace("about:blank"), 250);   // if the browser won’t close it
    }, 450);
  }

  function copyText(text, btn, input) {
    const done = () => { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy"; }, 1500); };
    const old = () => { try { input.select(); if (document.execCommand("copy")) done(); } catch (_) {} };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, old);
    else old();
  }

  function dataFallback(url) {
    const input = h("input", { class: "cm-input", type: "text", readonly: "readonly", value: url, "aria-label": "data: address" });
    const copy = h("button", { class: "tbtn", text: "Copy" });
    copy.onclick = () => copyText(url, copy, input);
    noteEl.className = "cm-note";
    noteEl.replaceChildren(
      h("div", { text: "Browsers block a page from switching its own tab to a data: address, so nothing changed. Copy the address below, paste it into the address bar and press Enter." }),
      h("div", { class: "cm-copy" }, input, copy));
    copyText(url, copy, input);
  }

  function openData(html) {
    const url = "data:text/html;charset=utf-8," + encodeURIComponent(html);
    setNote("Trying the data: address…");
    watchNavigation(() => dataFallback(url));
    location.href = url;
  }

  function startCloak(key) {
    if (active) return;
    setNote("");
    const title = titleInput.value.trim() || document.title || "Repo Viewer";
    const icon = cleanIcon(iconInput.value);
    if (icon === null) { setNote("The favicon must be a full address starting with https:// (or a data:image/ URL).", true); return; }
    let src;
    try { src = frameSrc(key); }
    catch (e) { setNote("Couldn’t build the cloak page: " + e.message, true); return; }
    if (key === "about") openAbout(title, src, icon);
    else if (key === "blob") openBlob(pageHtml(src, title, icon));
    else openData(pageHtml(src, title, icon));
  }

  const isOpen = () => menu.classList.contains("open");
  function close() { menu.classList.remove("open"); tabBtn.setAttribute("aria-expanded", "false"); }
  function toggle() {
    const open = !isOpen();
    closeMenus(menu);
    menu.classList.toggle("open", open);
    tabBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function mount(topbar) {
    tabBtn = h("button", { class: "tab", id: "cloakTab", "aria-haspopup": "true", "aria-expanded": "false", text: "Cloaking" });
    tabBtn.onclick = e => { e.stopPropagation(); toggle(); };

    const status = h("div", { class: "cloak-status", role: "status" },
      h("span", { class: "dot" + (active ? " on" : "") }),
      h("span", { text: active ? "Cloaking active" : "Cloaking inactive" }));
    if (active) status.append(h("span", { class: "cs-type", text: TYPES[active].label }));

    titleInput = h("input", { class: "cm-input", type: "text", maxlength: "60",
      placeholder: "Optional tab title, e.g. My Notes", "aria-label": "Tab title" });
    iconInput = h("input", { class: "cm-input", type: "text",
      placeholder: "Optional favicon URL (https://…)", "aria-label": "Favicon URL" });
    const saved = Store.get("cloak", {});
    titleInput.value = saved.title || "";
    iconInput.value = saved.icon || "";
    const persist = () => Store.set("cloak", { title: titleInput.value, icon: iconInput.value });
    titleInput.addEventListener("input", persist);
    iconInput.addEventListener("input", persist);
    noteEl = h("div", { class: "cm-note" });
    optBtns = Object.keys(TYPES).map(key => {
      const b = h("button", { class: "cm-opt", "data-type": key },
        h("span", { class: "cm-name", text: TYPES[key].label }),
        h("span", { class: "cm-text", text: TYPES[key].text }));
      b.onclick = () => startCloak(key);
      return b;
    });
    if (active) {
      optBtns.forEach(b => { b.disabled = true; });
      setNote("Cloaking is already active in this tab (" + TYPES[active].label + ").");
    }

    menu = h("div", { class: "cloak-menu", id: "cloakMenu", role: "dialog", "aria-label": "Cloaking" },
      h("div", { class: "cm-desc", text: "Select Cloaking" }), titleInput, iconInput, ...optBtns, noteEl);
    menu.addEventListener("click", e => e.stopPropagation());

    topbar.append(h("div", { class: "tabwrap" }, tabBtn, menu), h("div", { class: "spacer" }), status);
    document.addEventListener("click", close);
    document.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
  }

  return { mount };
})();

/* ======================================================================
   Panic key
   Press the panic key: the screen turns fully white. It stays white until
   the unlock combination (keys typed in order) is entered.
   ====================================================================== */
const Panic = (() => {
  const MOD_KEYS = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock", "ScrollLock", "OS", "Hyper", "Super"];
  const MAX_STEPS = 12;
  const isMod = e => MOD_KEYS.includes(e.key);
  const idOf = e => e.code || ("key:" + String(e.key).toLowerCase());          // physical key, falls back to the character
  const modsOf = e => (e.ctrlKey ? "C" : "") + (e.altKey ? "A" : "") + (e.shiftKey ? "S" : "") + (e.metaKey ? "M" : "");
  function labelOf(e) {
    const c = e.code || "";
    let m;
    if ((m = /^Key([A-Z])$/.exec(c))) return m[1];
    if ((m = /^Digit(\d)$/.exec(c))) return m[1];
    if (c === "Space" || e.key === " ") return "Space";
    if (c === "Backquote") return "`";
    return c || (e.key && e.key.length === 1 ? e.key.toUpperCase() : e.key);
  }
  const specOf = e => ({ c: idOf(e), m: modsOf(e), l: labelOf(e) });
  const nice = s => (s.m.includes("C") ? "Ctrl+" : "") + (s.m.includes("A") ? "Alt+" : "") +
    (s.m.includes("S") ? "Shift+" : "") + (s.m.includes("M") ? "Meta+" : "") + s.l;
  const matches = (e, s) => !!s && idOf(e) === s.c && modsOf(e) === s.m;

  let cfg = Object.assign({ key: null, unlock: [], closeFile: true }, Store.get("panic", {}));
  if (!Array.isArray(cfg.unlock)) cfg.unlock = [];
  const ready = () => !!cfg.key && cfg.unlock.length > 0;
  const save = () => Store.set("panic", cfg);

  let on = false, buffer = [], capture = null, draft = [];
  let overlay, menu, keyBtn, recBtn, chips, noteEl;

  /* ---------- the white screen ---------- */
  function setFlag(v) { try { if (v) sessionStorage.setItem("repo-viewer:panic-on", "1"); else sessionStorage.removeItem("repo-viewer:panic-on"); } catch (_) {} }

  function activate(persist = true) {
    if (on) return;
    on = true; buffer = [];
    closeMenus();
    stopCapture();
    overlay.style.display = "block";
    document.documentElement.style.background = "#fff";
    ["topbar", "body"].forEach(id => { const el = $(id); if (el) el.setAttribute("inert", ""); });
    try { if (document.fullscreenElement) document.exitFullscreen(); } catch (_) {}
    try { document.querySelectorAll("video, audio").forEach(m => m.pause()); } catch (_) {}
    if (cfg.closeFile) closeFile();
    try { overlay.focus(); } catch (_) {}
    if (persist) setFlag(true);
  }

  function deactivate() {
    on = false; buffer = [];
    overlay.style.display = "none";
    document.documentElement.style.background = "";
    ["topbar", "body"].forEach(id => { const el = $(id); if (el) el.removeAttribute("inert"); });
    setFlag(false);
  }

  /* ---------- keyboard ---------- */
  const typing = e => {
    const t = e.target, tag = ((t && t.localName) || "").toLowerCase();
    const editable = tag === "input" || tag === "textarea" || tag === "select" || !!(t && t.isContentEditable);
    return editable && !e.ctrlKey && !e.altKey && !e.metaKey && String(e.key).length === 1;   // a letter going into a text box
  };
  const swallow = e => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };

  function onKey(e) {
    if (capture && menu && !menu.classList.contains("open")) stopCapture();   // menu was closed while recording
    if (capture) { swallow(e); record(e); return; }
    if (on) {                                     // white screen: swallow everything and watch for the unlock combination
      swallow(e);
      if (isMod(e) || e.repeat) return;
      buffer.push({ c: idOf(e), m: modsOf(e) });
      const n = cfg.unlock.length;
      if (buffer.length > n) buffer.splice(0, buffer.length - n);
      if (n && buffer.length === n && buffer.every((b, i) => b.c === cfg.unlock[i].c && b.m === cfg.unlock[i].m)) deactivate();
      return;
    }
    if (!ready() || e.repeat || isMod(e) || !matches(e, cfg.key) || typing(e)) return;
    swallow(e);
    activate();
  }

  /* ---------- settings menu ---------- */
  function stopCapture() {
    if (capture === "unlock" && draft.length) { cfg.unlock = draft.slice(); save(); }
    capture = null; draft = [];
    render();
  }
  function startCapture(kind) {
    if (capture === kind) { stopCapture(); return; }
    stopCapture();
    capture = kind; draft = [];
    render();
  }
  function record(e) {
    if (isMod(e) || e.repeat) return;
    const s = specOf(e);
    if (capture === "key") { cfg.key = s; save(); capture = null; }
    else if (draft.length < MAX_STEPS) draft.push(s);
    render();
  }

  function render() {
    if (!menu) return;
    keyBtn.textContent = capture === "key" ? "Press a key…" : cfg.key ? nice(cfg.key) : "Not set. Click, then press a key";
    keyBtn.classList.toggle("rec", capture === "key");
    recBtn.textContent = capture === "unlock" ? "Done" : cfg.unlock.length ? "Re-record" : "Record";
    recBtn.classList.toggle("rec", capture === "unlock");
    const steps = capture === "unlock" ? draft : cfg.unlock;
    chips.replaceChildren(...(steps.length
      ? steps.map(s => h("span", { class: "chip", text: nice(s) }))
      : [h("span", { class: "chip empty", text: capture === "unlock" ? "Press your keys in order…" : "No keys recorded" })]));
    noteEl.className = "cm-note";
    noteEl.textContent = ready()
      ? "Panic key is on. Press " + nice(cfg.key) + " to turn the screen white. Type " + cfg.unlock.map(nice).join("  ") + " to bring it back."
      : "Set a panic key and an unlock combination to turn it on.";
  }

  function mount(topbar) {
    overlay = h("div", { id: "panicOverlay", tabindex: "-1", "aria-hidden": "true" });
    $("app").appendChild(overlay);

    const tab = h("button", { class: "tab", id: "panicTab", "aria-haspopup": "true", "aria-expanded": "false", text: "Panic key" });
    keyBtn = h("button", { class: "cm-keybtn" });
    recBtn = h("button", { class: "tbtn" });
    const clearKey = h("button", { class: "tbtn", text: "Clear" });
    const clearSteps = h("button", { class: "tbtn", text: "Clear" });
    chips = h("div", { class: "pk-chips" });
    noteEl = h("div", { class: "cm-note" });
    const check = h("input", { type: "checkbox", id: "panicClose" });
    check.checked = !!cfg.closeFile;
    check.addEventListener("change", () => { cfg.closeFile = check.checked; save(); });

    keyBtn.onclick = () => startCapture("key");
    recBtn.onclick = () => startCapture("unlock");
    clearKey.onclick = () => { stopCapture(); cfg.key = null; save(); render(); };
    clearSteps.onclick = () => { capture = null; draft = []; cfg.unlock = []; save(); render(); };

    menu = h("div", { class: "cloak-menu", id: "panicMenu", role: "dialog", "aria-label": "Panic key" },
      h("div", { class: "cm-desc", text: "Panic key" }),
      h("div", { class: "cm-hint", text: "Press your panic key and the screen turns fully white. It stays white until you type your unlock combination." }),
      h("div", { class: "cm-label", text: "Panic key" }),
      h("div", { class: "pk-row" }, keyBtn, clearKey),
      h("div", { class: "cm-label", text: "Unlock combination (keys typed in order)" }),
      chips,
      h("div", { class: "pk-row" }, recBtn, clearSteps),
      h("label", { class: "cm-check", for: "panicClose" }, check,
        h("span", { text: "Close the open file when panic is pressed (stops its sound)" })),
      noteEl,
      h("div", { class: "cm-hint", text: "Plain letters typed into a text box won’t trigger the panic key." }));
    menu.addEventListener("click", e => e.stopPropagation());

    tab.onclick = e => {
      e.stopPropagation();
      const open = !menu.classList.contains("open");
      closeMenus(menu);
      menu.classList.toggle("open", open);
      tab.setAttribute("aria-expanded", open ? "true" : "false");
      if (!open) stopCapture();
    };
    document.addEventListener("click", () => { if (menu.classList.contains("open")) { menu.classList.remove("open"); tab.setAttribute("aria-expanded", "false"); stopCapture(); } });

    topbar.querySelector(".spacer").before(h("div", { class: "tabwrap" }, tab, menu));
    document.addEventListener("keydown", onKey, true);   // capture phase: runs before everything else
    render();

    let wasOn = false;
    try { wasOn = sessionStorage.getItem("repo-viewer:panic-on") === "1"; } catch (_) {}
    if (wasOn && ready()) activate(false);   // a reload doesn’t end the white screen
  }

  return { mount, attach: doc => { try { doc.addEventListener("keydown", onKey, true); } catch (_) {} } };
})();

/* ---------- Page chrome: rain canvas + top bar, wrapped around the existing layout ---------- */
function buildChrome() {
  const appEl = $("app"), sidebar = $("sidebar"), main = $("main");
  const canvas = h("canvas", { id: "rain", "aria-hidden": "true" });
  const topbar = h("div", { class: "topbar", id: "topbar" });
  const body = h("div", { class: "body", id: "body" });
  body.append(sidebar, main);
  appEl.replaceChildren(canvas, topbar, body);
  const rawLink = $("rawLink");
  if (rawLink) rawLink.before(h("a", { class: "tbtn", id: "liveLink", style: "display:none", target: "_blank", rel: "noopener", text: "Open page" }));
  Cloak.mount(topbar);
  Panic.mount(topbar);
  startRain(canvas);
}

/* ======================================================================
   Repo viewer
   ====================================================================== */
function detectRepo() {
  const q = new URLSearchParams(location.search);
  let user = q.get("user") || CONFIG.user;
  let name = q.get("repo") || CONFIG.repo;
  let ref  = q.get("ref")  || CONFIG.ref;
  if (!user || !name) {
    const host = location.hostname;
    const parts = location.pathname.split("/").filter(Boolean);
    if (host.endsWith("jsdelivr.net") && parts[0] === "gh") {
      user = parts[1];
      [name, ref] = (parts[2] || "").split("@");
    } else if (host.endsWith("githack.com") || host === "raw.githubusercontent.com") {
      [user, name, ref] = parts;
    } else if (host.endsWith(".github.io")) {
      user = host.split(".")[0];
      name = parts[0] || host;
    }
  }
  return { user, name, ref };
}

const encPath = p => p.split("/").map(encodeURIComponent).join("/");
const ext = p => (p.split(".").pop() || "").toLowerCase();
const jsdRoot  = () => `https://cdn.jsdelivr.net/gh/${repo.user}/${repo.name}@${repo.ref}/`;
const hackRoot = () => `https://raw.githack.com/${repo.user}/${repo.name}/${repo.ref}/`;   // right Content-Type, no 50 MB repo limit
/* repo.big = jsDelivr said the repo is over its 50 MB limit */
const fileUrl  = p => repo.big ? rawUrl(p) : jsdRoot() + encPath(p);
const liveRoot = () => repo.big ? hackRoot() : jsdRoot();   // base for pages that are rendered / opened
const rawUrl  = p => `https://raw.githubusercontent.com/${repo.user}/${repo.name}/${repo.ref}/${encPath(p)}`;

/* Try jsDelivr first, then fall back to raw.githubusercontent.com (handles stale CDN cache) */
async function fetchFile(p) {
  let last;
  for (const u of [...new Set([fileUrl(p), rawUrl(p)])]) {
    try {
      const r = await fetch(u);
      if (r.ok) return r;
      last = new Error("HTTP " + r.status);
    } catch (e) { last = e; }
  }
  throw last;
}

function media(tag, path) {
  const props = tag === "img" ? { src: fileUrl(path), alt: "" } : { src: fileUrl(path), controls: "controls" };
  const el = h(tag, props);
  let retried = false;
  el.onerror = () => {
    if (!retried) { retried = true; el.setAttribute("src", rawUrl(path)); }
    else el.replaceWith(msg("Couldn't load this file.", true));
  };
  return el;
}

/* ---------- File list ----------
   Order tried:  1) jsDelivr API   2) files.json in the repo   3) GitHub API   4) last saved list
   - jsDelivr’s API answers 403 for GitHub repos over 50 MB.
   - GitHub’s anonymous API answers 403 once ~60 requests/hour are used from one network.
   - files.json (a plain list of paths) has neither limit. */
const listCacheKey = () => "repo-viewer:list:" + repo.user + "/" + repo.name;
function cacheGet() {
  try { const o = JSON.parse(localStorage.getItem(listCacheKey()) || "null"); return o && Array.isArray(o.files) ? o : null; }
  catch (_) { return null; }
}
function cachePut(ref, list) {
  try { localStorage.setItem(listCacheKey(), JSON.stringify({ t: Date.now(), ref, files: list })); } catch (_) {}
}

async function apiFetch(url) {
  const res = await fetch(url);
  if (!res.ok) {
    let detail = "";
    try { const j = await res.clone().json(); detail = (j && (j.message || (j.error && j.error.message))) || ""; } catch (_) {}
    const e = new Error("HTTP " + res.status + (detail ? " – " + String(detail).slice(0, 140) : ""));
    e.status = res.status;
    throw e;
  }
  return res;
}

function parseManifest(data) {
  if (typeof data === "string") data = [data];
  const arr = Array.isArray(data) ? data : (data && Array.isArray(data.files) ? data.files : null);
  if (!arr) throw new Error("not a list of paths");
  return arr
    .map(x => typeof x === "string" ? { path: x, size: 0 } : { path: (x && (x.path || x.name)) || "", size: (x && x.size) || 0 })
    .map(f => ({ path: String(f.path).replace(/\\/g, "/").replace(/^\/+/, ""), size: f.size }))
    .filter(f => f.path && !f.path.endsWith("/"));
}

/* Accepts a JSON list OR plain text with one path per line, in UTF-8 or UTF-16
   (Windows PowerShell’s ">" saves UTF-16, so "git ls-files > files.json" works there too). */
async function readManifest(res) {
  const buf = new Uint8Array(await res.arrayBuffer());
  let enc = "utf-8";
  if (buf[0] === 0xFF && buf[1] === 0xFE) enc = "utf-16le";
  else if (buf[0] === 0xFE && buf[1] === 0xFF) enc = "utf-16be";
  const text = new TextDecoder(enc).decode(buf).replace(/^\uFEFF/, "");
  try { return parseManifest(JSON.parse(text)); }
  catch (e) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length && !/^[\[{"]/.test(lines[0])) return parseManifest(lines);
    const err = new Error("could not be read (" + e.message + ")");
    err.parse = true;
    throw err;
  }
}

async function fetchManifest(ref) {
  const urls = [
    `https://cdn.jsdelivr.net/gh/${repo.user}/${repo.name}@${ref}/files.json`,
    `https://raw.githubusercontent.com/${repo.user}/${repo.name}/${ref}/files.json`
  ];
  let last;
  for (const u of urls) {
    try {
      const res = await fetch(u);
      if (!res.ok) { last = new Error("HTTP " + res.status); continue; }
      return await readManifest(res);
    } catch (e) { last = e; }
  }
  throw last;
}

async function loadFileList() {
  const refs = [repo.ref, "main", "master"].filter((v, i, a) => v && a.indexOf(v) === i);
  const errors = [], hints = [];
  const done = (ref, list, via) => { repo.ref = ref; repo.via = via; if (via !== "saved") cachePut(ref, list); return list; };
  let sizeLimit = false, rateLimit = false;

  /* 1. jsDelivr API */
  for (const ref of refs) {
    try {
      status("Trying jsDelivr list @" + ref + "…");
      const res = await apiFetch(`https://data.jsdelivr.com/v1/package/gh/${repo.user}/${repo.name}@${ref}/flat`);
      const data = await res.json();
      if (!data || !Array.isArray(data.files)) throw new Error("unexpected response");
      return done(ref, data.files.map(f => ({ path: f.name.replace(/^\//, ""), size: f.size })), "jsDelivr");
    } catch (e) {
      errors.push("jsDelivr API @" + ref + ": " + e.message);
      if (e.status === 403) { sizeLimit = true; repo.big = true; break; }   // repo-wide limit, other branches won’t help
    }
  }

  /* 2. files.json in the repo */
  for (const ref of refs) {
    try {
      status("Looking for files.json @" + ref + "…");
      return done(ref, await fetchManifest(ref), "files.json");
    } catch (e) { if (e.parse) errors.push("files.json @" + ref + ": " + e.message); /* otherwise: not there, which is normal */ }
  }

  /* 3. GitHub API */
  for (const ref of refs) {
    try {
      status("Trying GitHub list @" + ref + "…");
      const res = await apiFetch(`https://api.github.com/repos/${repo.user}/${repo.name}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
      const data = await res.json();
      if (!data || !Array.isArray(data.tree)) throw new Error("unexpected response");
      return done(ref, data.tree.filter(t => t.type === "blob").map(t => ({ path: t.path, size: t.size })), "GitHub");
    } catch (e) {
      errors.push("GitHub API @" + ref + ": " + e.message);
      if (e.status === 403) { rateLimit = true; break; }
    }
  }

  /* 4. last list that worked on this device */
  const saved = cacheGet();
  if (saved) { repo.savedAt = saved.t; return done(saved.ref || refs[0], saved.files, "saved"); }

  if (sizeLimit) hints.push("jsDelivr refuses to list GitHub repos over 50 MB, which is what the jsDelivr 403 means. Files are read from raw.githubusercontent.com instead.");
  if (rateLimit) hints.push("GitHub’s anonymous API allows about 60 requests per hour per network, and that limit looks used up. Waiting about an hour also fixes it.");
  hints.push("Fix that works either way: add a files.json (a list of your file paths) to the repo root. Run this in the repo folder (works in PowerShell, cmd and bash), then commit the file:");
  hints.push("$ git -c core.quotepath=false ls-files > files.json");
  if (!sizeLimit && !rateLimit) hints.push("Also check that the repo is public and the branch name is right.");

  const err = new Error("no source worked");
  err.details = errors;
  err.hints = hints;
  throw err;
}

function icon(path) {
  const e = ext(path);
  if (IMG.includes(e)) return "🖼️";
  if (VIDEO.includes(e)) return "🎬";
  if (AUDIO.includes(e)) return "🎵";
  if (["html","htm"].includes(e)) return "🌐";
  if (["md","markdown"].includes(e)) return "📝";
  if (e === "pdf") return "📕";
  if (BINARY.includes(e)) return "📦";
  if (["js","ts","py","css","json","java","c","cpp","go","rs","sh","yml","yaml"].includes(e)) return "📜";
  return "📄";
}

function renderList(filter = "") {
  const list = $("fileList");
  const f = filter.trim().toLowerCase();
  const shown = files.filter(x => !f || x.path.toLowerCase().includes(f));
  if (!shown.length) { list.replaceChildren(msg(files.length ? "No files match your filter." : "No other files found in this repo.")); return; }

  const nodes = [];
  let lastDir = null;
  shown.forEach(file => {
    const i = file.path.lastIndexOf("/");
    const dir = i === -1 ? "" : file.path.slice(0, i);
    const base = i === -1 ? file.path : file.path.slice(i + 1);
    if (dir !== lastDir) {
      nodes.push(h("div", { class: "folder", text: dir ? "📁 " + dir : "📁 (root)" }));
      lastDir = dir;
    }
    nodes.push(h("button", {
      class: "file-btn" + (file.path === currentPath ? " active" : ""),
      "data-path": file.path,
      title: file.path + (file.size ? " · " + fmtSize(file.size) : ""),
      onclick: () => openFile(file.path)
    }, h("span", { text: icon(file.path) }), h("span", { class: "name", text: base })));
  });
  list.replaceChildren(...nodes);
}

/* Used by the panic key: closes the open file (this also stops any sound it was playing) */
function closeFile() {
  token++;                                   // cancel any file that is still loading
  currentPath = null;
  document.querySelectorAll(".file-btn.active").forEach(b => b.classList.remove("active"));
  $("title").textContent = "Select a file";
  ["rawLink", "liveLink", "toggleBtn"].forEach(id => { const el = $(id); if (el) el.style.display = "none"; });
  if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
  setContent(msg("Pick a file from the list to view it."));
  try { history.replaceState(null, "", location.pathname + location.search); } catch (_) {}
}

async function openFile(path) {
  const my = ++token;
  currentPath = path;
  showSource = false;
  try { history.replaceState(null, "", "#" + encodeURIComponent(path)); } catch (_) {}
  document.querySelectorAll(".file-btn").forEach(b =>
    b.classList.toggle("active", b.getAttribute("data-path") === path));

  const url = fileUrl(path), e = ext(path);
  const info = files.find(f => f.path === path);
  $("title").textContent = path;
  const raw = $("rawLink"); raw.setAttribute("href", url); raw.style.display = "";
  const live = $("liveLink");
  if (live) {
    const showLive = repo.big && ["html","htm"].includes(e);
    live.style.display = showLive ? "" : "none";
    if (showLive) live.setAttribute("href", liveRoot() + encPath(path));
  }
  $("toggleBtn").style.display = "none";
  setContent(msg("Loading…"));

  try {
    if (IMG.includes(e))   { setContent(media("img", path)); return; }
    if (VIDEO.includes(e)) { setContent(media("video", path)); return; }
    if (AUDIO.includes(e)) { setContent(media("audio", path)); return; }

    if (BINARY.includes(e)) {
      setContent(h("div", { class: "msg" },
        h("div", { text: "This file type can’t be previewed" + (info ? " (" + fmtSize(info.size) + ")" : "") + "." }),
        h("p", {}, h("a", { class: "tbtn", href: url, target: "_blank", rel: "noopener", text: "Open / download" }))));
      return;
    }

    const res = await fetchFile(path);
    const buf = await res.arrayBuffer();
    if (my !== token) return;   // a newer click took over

    if (e === "pdf") {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      blobUrl = URL.createObjectURL(new Blob([buf], { type: "application/pdf" }));
      setContent(h("iframe", { src: blobUrl, allow: "fullscreen" }));
      return;
    }

    const probe = new Uint8Array(buf, 0, Math.min(buf.byteLength, 8000));
    if (probe.includes(0)) {
      setContent(h("div", { class: "msg" },
        h("div", { text: "This looks like a binary file." }),
        h("p", {}, h("a", { class: "tbtn", href: url, target: "_blank", rel: "noopener", text: "Open / download" }))));
      return;
    }

    currentText = new TextDecoder("utf-8").decode(buf);
    let truncated = false;
    if (currentText.length > MAX_TEXT) { currentText = currentText.slice(0, MAX_TEXT); truncated = true; }
    if (truncated) currentText += "\n\n… (file truncated — use “Open raw” to see the rest)";

    const isHtml = ["html","htm"].includes(e), isMd = ["md","markdown"].includes(e);
    if (isHtml || isMd) {
      const t = $("toggleBtn");
      t.style.display = "";
      t.onclick = () => { showSource = !showSource; draw(e, url); };
    }
    draw(e, url);
  } catch (err) {
    if (my !== token) return;
    setContent(h("div", { class: "msg error" },
      h("div", { text: "Couldn’t load “" + path + "”: " + err.message }),
      h("p", {}, h("a", { class: "tbtn", href: url, target: "_blank", rel: "noopener", text: "Try opening raw" }))));
  }
}

/* Make links inside rendered HTML/Markdown open other repo files in the viewer */
function hookLinks(iframe, base) {
  iframe.addEventListener("load", () => {
    let doc;
    try { doc = iframe.contentDocument; } catch (_) { return; }
    if (!doc) return;
    Panic.attach(doc);   // panic key keeps working while a page you opened has focus
    const prefix = liveRoot();
    doc.addEventListener("click", ev => {
      const a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
      if (!a) return;
      const href = a.getAttribute("href") || "";
      if (href.startsWith("#")) {
        ev.preventDefault();
        const id = decodeURIComponent(href.slice(1));
        const t = doc.getElementById(id) || doc.getElementsByName(id)[0];
        if (t && t.scrollIntoView) t.scrollIntoView();
        return;
      }
      let u;
      try { u = new URL(href, base); } catch (_) { return; }
      if (u.href.startsWith(prefix)) {
        const p = u.href.slice(prefix.length).split(/[?#]/)[0].split("/").map(decodeURIComponent).join("/");
        if (files.some(f => f.path === p)) { ev.preventDefault(); openFile(p); return; }
      }
      if (/^https?:$/.test(u.protocol)) { a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener"); }
    });
  });
}

const MD_STYLE = `
  body{max-width:860px;margin:0 auto;padding:24px;line-height:1.6;font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#cdf5d3;background:#000}
  pre{background:#07130a;padding:12px;border-radius:6px;overflow:auto}
  code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:90%}
  img{max-width:100%} table{border-collapse:collapse}
  th,td{border:1px solid #123d1b;padding:6px 12px} a{color:#00ff41}
  blockquote{margin:0;padding-left:1em;border-left:4px solid #123d1b;color:#6ea77a}`;

function draw(e, url) {
  const isHtml = ["html","htm"].includes(e), isMd = ["md","markdown"].includes(e);
  $("toggleBtn").textContent = showSource ? "Show rendered" : "Show source";
  const dir = currentPath.includes("/") ? currentPath.slice(0, currentPath.lastIndexOf("/")) : "";
  const base = liveRoot() + (dir ? encPath(dir) + "/" : "");

  if (!showSource && isHtml) {
    const doc = /<head[^>]*>/i.test(currentText)
      ? currentText.replace(/<head[^>]*>/i, m => m + '<base href="' + base + '">')
      : '<base href="' + base + '">' + currentText;
    const f = h("iframe", {
      sandbox: "allow-scripts allow-same-origin allow-forms allow-popups allow-modals",
      allow: "fullscreen", allowfullscreen: "allowfullscreen", srcdoc: doc
    });
    hookLinks(f, base);
    setContent(f);
  } else if (!showSource && isMd && window.marked) {
    const doc = '<!DOCTYPE html><html><head><meta charset="utf-8"/><base href="' + base +
      '"/><style>' + MD_STYLE + '</style></head><body>' + window.marked.parse(currentText) + '</body></html>';
    const f = h("iframe", { sandbox: "allow-same-origin allow-popups", srcdoc: doc });
    hookLinks(f, base);
    setContent(f);
  } else {
    setContent(h("pre", { text: currentText }));
  }
}

/* ---------- Fullscreen ---------- */
const app = () => $("app");
function updateFsBtn() {
  const on = !!document.fullscreenElement || app().classList.contains("focus");
  $("fsBtn").textContent = on ? "✕ Exit fullscreen" : "⛶ Fullscreen";
}
async function toggleFs() {
  if (document.fullscreenElement) { await document.exitFullscreen(); return; }
  if (app().classList.contains("focus")) { app().classList.remove("focus"); updateFsBtn(); return; }
  const el = $("content");
  try {
    if (!el.requestFullscreen) throw new Error("unsupported");
    await el.requestFullscreen();
  } catch (_) {
    app().classList.add("focus");   // fallback: hide the sidebar and fill the window
  }
  updateFsBtn();
}

async function init() {
  loadDone = false;
  files = [];
  Loader.start();   // shows the minesweeper screen if the sidebar is still empty after a moment
  status("viewer.js running…");
  $("fileList").replaceChildren(msg("Loading files…"));
  repo = detectRepo();
  if (!repo.user || !repo.name) {
    $("repoName").textContent = "Repo not detected";
    const text = "Couldn’t work out the repo from this URL (" + location.hostname + location.pathname +
      "). Set CONFIG in viewer.js, or add ?user=NAME&repo=REPO to the URL.";
    $("fileList").replaceChildren(msg(text, true));
    Loader.fail([text]);
    return;
  }
  $("repoName").textContent = repo.user + "/" + repo.name;
  try {
    const all = await loadFileList();
    files = all.filter(f => !HIDDEN.includes(f.path)).sort((a, b) => {
      const da = a.path.includes("/") ? a.path.slice(0, a.path.lastIndexOf("/")) : "";
      const db = b.path.includes("/") ? b.path.slice(0, b.path.lastIndexOf("/")) : "";
      if (da !== db) return da === "" ? -1 : db === "" ? 1 : da.localeCompare(db);
      return a.path.localeCompare(b.path);
    });
    const via = repo.via === "files.json" ? " · files.json"
      : repo.via === "saved" ? " · saved list (" + Math.max(1, Math.round((Date.now() - (repo.savedAt || Date.now())) / 60000)) + " min old)" : "";
    status(files.length + " file" + (files.length === 1 ? "" : "s") + " · " + repo.ref + via + (repo.big ? " · large repo" : ""));
    renderList();
    loadDone = true;
    Loader.check();   // confirms the buttons are on the sidebar, then offers "Go to files list"
    const initial = decodeURIComponent(location.hash.slice(1));
    if (initial && files.some(f => f.path === initial)) openFile(initial);
  } catch (err) {
    status("failed");
    const lines = err.details || [err.message];
    const hints = err.hints || [];
    const row = t => h("div", { class: t.startsWith("$ ") ? "code" : "", text: t });
    $("fileList").replaceChildren(h("div", { class: "msg error" },
      h("div", { text: "Could not load the file list for " + repo.user + "/" + repo.name + ":" }),
      h("p", {}, ...lines.map(row)),
      h("p", {}, ...hints.map(row))));
    Loader.fail(["Could not load the file list for " + repo.user + "/" + repo.name + ".", ...lines, ...hints]);
  }
}

$("search").addEventListener("input", e => renderList(e.target.value));
$("fsBtn").addEventListener("click", toggleFs);
$("exitFs").addEventListener("click", toggleFs);
$("sideBtn").addEventListener("click", () => app().classList.toggle("collapsed"));
document.addEventListener("fullscreenchange", updateFsBtn);
document.addEventListener("keydown", e => {
  if (Loader.isOpen()) return;   // don't trigger viewer shortcuts while the game is up
  const tag = ((e.target && e.target.localName) || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "f" || e.key === "F") toggleFs();
  if (e.key === "Escape" && app().classList.contains("focus")) { app().classList.remove("focus"); updateFsBtn(); }
});
window.addEventListener("error", e => status("Script error: " + e.message));
window.addEventListener("unhandledrejection", e => status("Error: " + (e.reason && e.reason.message || e.reason)));
buildChrome();
init();
