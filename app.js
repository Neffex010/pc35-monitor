const HTTP_API_BASE = "https://dns1duwbgc.execute-api.us-east-1.amazonaws.com";
const WS_URL = "wss://26ko2hchu5.execute-api.us-east-1.amazonaws.com/prod";

const KPI_COLORS = ["bg-yellow", "bg-cyan", "bg-lime", "bg-pink", "bg-orange"];
const THEME_STORAGE_KEY = "pc35-theme";
const THEME_COLORS = { light: "#f4f1ea", dark: "#1d2029" };

let socket = null;
let heartbeatTimer = null;
let refreshDebounce = null;
let allConversations = [];
function esc(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
let currentModalConvId = "";
const SOUND_STORAGE_KEY = "pc35-monitor-sound";
const BASE_DOCUMENT_TITLE = document.title || "PC 3.5 // Monitor";
let audioCtx = null;
let unreadEventsCount = 0;

function isSoundEnabled() {
  try { return localStorage.getItem(SOUND_STORAGE_KEY) !== "off"; } catch (_) { return true; }
}

function setSoundEnabled(enabled) {
  try { localStorage.setItem(SOUND_STORAGE_KEY, enabled ? "on" : "off"); } catch (_) {}
}

function unlockAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}

function playToneSequence(notes) {
  const ctx = unlockAudioContext();
  if (!ctx || ctx.state !== "running") return;
  const now = ctx.currentTime;
  notes.forEach(({ freq, offset, duration, type = "sine", gain = 0.08 }) => {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now + offset);
    amp.gain.setValueAtTime(0.0001, now + offset);
    amp.gain.exponentialRampToValueAtTime(gain, now + offset + 0.015);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + offset + duration);
    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(now + offset);
    osc.stop(now + offset + duration + 0.02);
  });
}

function playEventSound(evName) {
  if (!isSoundEnabled()) return;
  const ev = String(evName || "").toLowerCase();
  if (ev === "conversacion_creada") {
    playToneSequence([
      { freq: 523.25, offset: 0, duration: 0.11, type: "triangle", gain: 0.09 },
      { freq: 659.25, offset: 0.1, duration: 0.16, type: "triangle", gain: 0.09 }
    ]);
  } else if (ev === "conversacion_eliminada") {
    playToneSequence([
      { freq: 440.0, offset: 0, duration: 0.11, type: "sawtooth", gain: 0.06 },
      { freq: 311.13, offset: 0.1, duration: 0.18, type: "sawtooth", gain: 0.06 }
    ]);
  } else {
    playToneSequence([{ freq: 783.99, offset: 0, duration: 0.13, type: "sine", gain: 0.08 }]);
  }
}

function showLiveToast(evName, rawCid, isDeletedEvent) {
  let box = document.getElementById("ws-toast-container");
  if (!box) {
    box = document.createElement("div");
    box.id = "ws-toast-container";
    box.className = "ws-toast-container";
    document.body.appendChild(box);
  }
  const ev = String(evName || "").toLowerCase();
  const map = {
    conversacion_creada: ["toast-created", "NUEVO HILO CREADO"],
    conversacion_eliminada: ["toast-deleted", "HILO ELIMINADO"],
    mensaje_usuario: ["toast-prompt", "NUEVO PROMPT"],
    respuesta_generada: ["toast-reply", "RESPUESTA IA"]
  };
  const [variant, title] = map[ev] || ["toast-default", evName.toUpperCase()];
  const now = new Date().toLocaleTimeString("es-MX", { hour12: false });
  const shortId = rawCid ? `ID: ${rawCid.slice(0, 8)}...` : "Evento en tiempo real";
  const clickable = Boolean(rawCid && !isDeletedEvent);

  const toast = document.createElement("div");
  toast.className = `ws-toast ${variant} ${clickable ? "clickable" : ""}`.trim();
  toast.innerHTML = `<div class="ws-toast-head"><span>${esc(title)}</span><span>${esc(now)} <button type="button" class="ws-toast-close">×</button></span></div><div class="ws-toast-body">${esc(shortId)}${clickable ? " · Ver ↗" : ""}</div>`;

  const close = () => { toast.classList.add("is-leaving"); setTimeout(() => toast.remove(), 180); };
  toast.querySelector(".ws-toast-close").addEventListener("click", (e) => { e.stopPropagation(); close(); });
  if (clickable) {
    toast.addEventListener("click", () => {
      // 2. Protección contra ReferenceError si las variables no están en el ámbito global
      if (typeof allConversations !== "undefined" && typeof openConversation === "function") {
        const found = allConversations.find((c) => (c.id || c.conversacion_id) === rawCid);
        openConversation(rawCid, found ? found.titulo : `Hilo ${rawCid.slice(0, 8)}...`);
      }
      close();
    });
  }
  box.prepend(toast);
  while (box.children.length > 4) box.removeChild(box.lastChild);
  setTimeout(close, 4500);
}

function notifyLiveEvent(evName, rawCid, isDeletedEvent) {
  playEventSound(evName);
  showLiveToast(evName, rawCid, isDeletedEvent);
  const badge = document.getElementById("ws-badge");
  if (badge) {
    badge.classList.remove("ws-badge-flash");
    void badge.offsetWidth;
    badge.classList.add("ws-badge-flash");
  }
  if (document.hidden) {
    unreadEventsCount += 1;
    document.title = `(${unreadEventsCount}) ${BASE_DOCUMENT_TITLE}`;
  }
}

function initSoundControls() {
  const btn = document.getElementById("btn-refresh");
  if (btn && btn.parentElement && !document.getElementById("btn-sound")) {
    const sBtn = document.createElement("button");
    sBtn.id = "btn-sound";
    sBtn.type = "button";
    sBtn.className = btn.className || "btn-brutal";
    const sync = () => { sBtn.textContent = isSoundEnabled() ? "🔊 Sonido: ON" : "🔇 Sonido: OFF"; };
    sBtn.addEventListener("click", () => {
      const next = !isSoundEnabled();
      setSoundEnabled(next);
      sync();
      if (next) { unlockAudioContext(); playEventSound("conversacion_creada"); }
    });
    sync();
    btn.parentElement.insertBefore(sBtn, btn);
  }
  const unlock = () => {
    if (isSoundEnabled()) unlockAudioContext();
    document.removeEventListener("pointerdown", unlock);
    document.removeEventListener("keydown", unlock);
  };
  document.addEventListener("pointerdown", unlock, { passive: true });
  document.addEventListener("keydown", unlock, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && unreadEventsCount > 0) {
      unreadEventsCount = 0;
      document.title = BASE_DOCUMENT_TITLE;
    }
  });
};

/* ==========================================================================
TEMA CLARO / OSCURO / AUTOMÁTICO
========================================================================== */
const systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const themeBtn = document.getElementById("btn-theme");
const metaThemeColor = document.getElementById("meta-theme-color");

function getStoredTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "auto";
  } catch (_) {
    return "auto";
  }
}

function effectiveTheme(mode) {
  if (mode === "light" || mode === "dark") return mode;
  return systemDarkQuery.matches ? "dark" : "light";
}

function updateThemeButton(mode) {
  if (!themeBtn) return;
  if (mode === "light") {
    themeBtn.textContent = "CLARO";
    themeBtn.title = "Tema: Claro fijo (clic para cambiar)";
    themeBtn.setAttribute("aria-label", "Tema: Claro fijo");
  } else if (mode === "dark") {
    themeBtn.textContent = "OSCURO";
    themeBtn.title = "Tema: Oscuro fijo (clic para volver a Auto)";
    themeBtn.setAttribute("aria-label", "Tema: Oscuro fijo");
  } else {
    const sysLabel = systemDarkQuery.matches ? "Oscuro" : "Claro";
    themeBtn.textContent = "AUTO";
    themeBtn.title = `Tema: Automático (${sysLabel} según sistema)`;
    themeBtn.setAttribute("aria-label", `Tema: Automático (${sysLabel})`);
  }
}

function applyTheme(mode) {
  if (mode === "light" || mode === "dark") {
    document.documentElement.dataset.theme = mode;
    try { localStorage.setItem(THEME_STORAGE_KEY, mode); } catch (_) {}
  } else {
    delete document.documentElement.dataset.theme;
    try { localStorage.removeItem(THEME_STORAGE_KEY); } catch (_) {}
    mode = "auto";
  }
  if (metaThemeColor) {
    metaThemeColor.setAttribute("content", THEME_COLORS[effectiveTheme(mode)]);
  }
  updateThemeButton(mode);
}

function cycleTheme() {
  const current = getStoredTheme();
  const sysIsDark = systemDarkQuery.matches;
  let next;

  if (current === "auto") {
    next = sysIsDark ? "light" : "dark";
  } else if (current === (sysIsDark ? "light" : "dark")) {
    next = sysIsDark ? "dark" : "light";
  } else {
    next = "auto";
  }

  applyTheme(next);
}

/* ==========================================================================
UTILIDADES DE FORMATO Y SANITIZACIÓN
========================================================================== */
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatLabel(key) {
  return key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatLocal(ts) {
  if (ts === null || ts === undefined || ts === "") return "—";

  let raw = String(ts).trim();
  if (!raw) return "—";

  raw = raw.replace(/(\.\d{3})\d+/, "$1");
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) raw += "T00:00:00";

  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    raw = raw.replace(" ", "T") + "Z";
  }

  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";

  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function formatRichText(raw) {
  const escaped = esc(String(raw ?? ""));
  return escaped
    .split("```")
    .map((segment, index) => {
      if (index % 2 === 1) return renderCodeBlock(segment);
      return formatInlineMarkup(segment);
    })
    .join("");
}

function formatInlineMarkup(segment) {
  return segment
    .split(/`([^`\n]+)`/)
    .map((part, index) => {
      if (index % 2 === 1) return `<code class="msg-inline-code">${part}</code>`;
      return part.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    })
    .join("");
}

function renderCodeBlock(segment) {
  const clean = segment.replace(/^\n+/, "").replace(/\n+$/, "");
  const firstBreak = clean.indexOf("\n");
  let lang = "code";
  let code = clean;
  if (firstBreak !== -1) {
    const candidate = clean.slice(0, firstBreak).trim();
    if (/^[a-z0-9+#._-]{1,20}$/i.test(candidate)) {
      lang = candidate;
      code = clean.slice(firstBreak + 1);
    }
  } else if (/^[a-z0-9+#._-]{1,20}$/i.test(clean.trim())) {
    lang = clean.trim();
    code = "";
  }
  return `<pre class="msg-code"><span class="msg-code-lang">${lang}</span><code>${code}</code></pre>`;
}

/* ==========================================================================
FEED WEBSOCKET EN VIVO (CLICABLE)
========================================================================== */
function pushFeed(text, isLive = false, convId = "") {
  const feed = document.getElementById("ws-feed");
  const placeholder = feed.querySelector(".info");
  if (placeholder) placeholder.remove();

  const li = document.createElement("li");
  li.className = `feed-item ${isLive ? "live" : ""} ${convId ? "clickable" : ""}`.trim();
  const now = new Date().toLocaleTimeString("es-MX", { hour12: false });
  const suffix = convId ? " ↗" : "";
  li.innerHTML = `<strong>[${now}]</strong> ${esc(text)}${suffix}`;

  if (convId) {
    li.title = `Clic para inspeccionar hilo (${convId})`;
    li.addEventListener("click", () => {
      const found = allConversations.find((c) => (c.id || c.conversacion_id) === convId);
      const title = found ? found.titulo : `Hilo ${convId.slice(0, 8)}...`;
      openConversation(convId, title);
    });
  }

  feed.prepend(li);
  while (feed.children.length > 35) {
    feed.removeChild(feed.lastChild);
  }
}

/* ==========================================================================
MÉTRICAS, GRÁFICAS Y TABLA DE CONVERSACIONES
========================================================================== */
async function fetchStats() {
  const res = await fetch(`${HTTP_API_BASE}/monitor/stats`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "Error en /monitor/stats");

  const stats = data.stats || {};
  const kpiGrid = document.getElementById("kpi-grid");
  const entries = Object.entries(stats);

  if (!entries.length) {
    kpiGrid.innerHTML = `<div class="kpi-box bg-yellow"><span class="kpi-label">Sin métricas</span><strong class="kpi-val">0</strong></div>`;
  } else {
    kpiGrid.innerHTML = entries
      .map(([k, v], i) => `
        <div class="kpi-box ${KPI_COLORS[i % KPI_COLORS.length]}">
          <span class="kpi-label">${esc(formatLabel(k))}</span>
          <strong class="kpi-val">${esc(v ?? 0)}</strong>
        </div>
      `)
      .join("");
  }

  renderActivity(data.actividad_24h || []);
}

function renderActivity(rows) {
  const chart = document.getElementById("activity-chart");
  if (!rows.length) {
    chart.innerHTML = `<p class="empty-msg">Sin actividad registrada recientemente.</p>`;
    return;
  }

  const parsed = rows.map((r) => {
    const keys = Object.keys(r);
    const numKey = keys.find((k) => typeof r[k] === "number") || keys[1] || keys[0];
    const lblKey = keys.find((k) => k !== numKey) || keys[0];
    const rawLbl = String(r[lblKey] ?? "");
    const shortLbl = /^\d{4}-\d{2}-\d{2}$/.test(rawLbl) ? rawLbl.slice(5) : rawLbl.slice(-5);
    return {
      fullLabel: rawLbl,
      label: shortLbl,
      val: Number(r[numKey] || 0),
    };
  });

  const maxVal = Math.max(...parsed.map((p) => p.val), 1);
  chart.innerHTML = parsed
    .map((p) => {
      const pct = Math.max(Math.round((p.val / maxVal) * 100), 6);
      return `
        <div class="bar-col" title="${esc(p.fullLabel)} (UTC): ${p.val} mensajes">
          <span class="bar-num">${p.val}</span>
          <div class="bar-fill" style="height:${pct}%"></div>
          <span class="bar-lbl">${esc(p.label)}</span>
        </div>
      `;
    })
    .join("");
}

async function fetchTopics() {
  const res = await fetch(`${HTTP_API_BASE}/monitor/topics`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "Error en /monitor/topics");

  const topics = data.topics || [];
  const container = document.getElementById("topics-list");
  const select = document.getElementById("filter-tema");
  const currentFilter = select.value;

  select.innerHTML = `<option value="">Todos los temas</option>` +
    topics.map((t) => `<option value="${esc(t.id)}">${esc(t.nombre || t.clave)}</option>`).join("");
  select.value = currentFilter;

  if (!topics.length) {
    container.innerHTML = `<p class="empty-msg">No hay temas registrados.</p>`;
    return;
  }

  const totals = topics.map((t) => Number(t.total_mensajes ?? t.total_conversaciones ?? t.total ?? 0));
  const maxTotal = Math.max(...totals, 1);

  container.innerHTML = topics
    .map((t, idx) => {
      const count = totals[idx];
      const pct = Math.round((count / maxTotal) * 100);
      return `
        <div class="topic-row">
          <div class="topic-top">
            <span>${esc(t.nombre || t.clave)}</span>
            <span>${count}</span>
          </div>
          <div class="topic-bar-bg">
            <div class="topic-bar-fg" style="width:${pct}%"></div>
          </div>
        </div>
      `;
    })
    .join("");
}

async function fetchConversations() {
  const temaId = document.getElementById("filter-tema").value;
  const params = new URLSearchParams({ limit: "50", offset: "0" });
  if (temaId) params.set("tema_id", temaId);

  const res = await fetch(`${HTTP_API_BASE}/monitor/conversations?${params.toString()}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "Error en /monitor/conversations");

  allConversations = data.conversations || [];
  renderConversations();
}

function renderConversations() {
  const tbody = document.getElementById("conversations-body");
  const estadoFilter = document.getElementById("filter-estado").value.toLowerCase();
  const query = document.getElementById("search-conv").value.trim().toLowerCase();

  const filtered = allConversations.filter((c) => {
    const estado = String(c.estado || "activa").toLowerCase();
    if (estadoFilter && estado !== estadoFilter) return false;
    if (query) {
      const id = String(c.id || c.conversacion_id || "").toLowerCase();
      const titulo = String(c.titulo || "").toLowerCase();
      if (!id.includes(query) && !titulo.includes(query)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-msg">No hay conversaciones que coincidan con el filtro.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((c) => {
      const id = c.id || c.conversacion_id || "";
      const titulo = c.titulo || id.slice(0, 8);
      const tema = c.tema_nombre || c.tema || c.tema_clave || "-";
      const estado = c.estado || "activa";
      const msgs = c.total_mensajes ?? c.mensajes ?? "-";
      const fecha = formatLocal(c.actualizada_en || c.creada_en);

      return `
        <tr>
          <td><strong>${esc(titulo)}</strong><br><small class="mono-meta">${esc(id.slice(0, 8))}...</small></td>
          <td>${esc(tema)}</td>
          <td><span class="status-chip ${esc(estado)}">${esc(estado)}</span></td>
          <td><strong>${esc(msgs)}</strong></td>
          <td><code>${esc(fecha)}</code></td>
          <td><button class="btn-mini" type="button" data-conv-id="${esc(id)}" data-conv-title="${esc(titulo)}">Ver</button></td>
        </tr>
      `;
    })
    .join("");
}

/* ==========================================================================
MODAL INSPECTOR DE HILO
========================================================================== */
window.openConversation = async function (convId, titulo) {
  const modal = document.getElementById("msg-modal");
  const titleEl = document.getElementById("modal-title");
  const uuidEl = document.getElementById("modal-conv-id");
  const bodyEl = document.getElementById("modal-messages");

  currentModalConvId = convId;
  titleEl.textContent = titulo || convId;
  uuidEl.textContent = convId;
  bodyEl.innerHTML = `<p class="empty-msg">Cargando historial...</p>`;
  if (!modal.open) modal.showModal();

  try {
    const res = await fetch(`${HTTP_API_BASE}/monitor/conversations/${encodeURIComponent(convId)}/messages?limit=50`);
    const data = await res.json();

    if (res.status === 404 || data.ok === false) {
      bodyEl.innerHTML = `<p class="empty-msg">Esta conversación fue eliminada permanentemente de la base de datos.</p>`;
      return;
    }

    const msgs = data.messages || [];

    if (!msgs.length) {
      bodyEl.innerHTML = `<p class="empty-msg">Esta conversación aún no tiene mensajes.</p>`;
      return;
    }

    bodyEl.innerHTML = msgs
      .map((m) => {
        const isUser = String(m.rol || "").toLowerCase() === "user";
        const bodyHtml = isUser ? esc(m.contenido) : formatRichText(m.contenido);
        return `
          <div class="msg-bubble ${esc(m.rol)}">
            <div class="msg-meta">
              <span>${esc((m.rol || "").toUpperCase())} (${esc(m.estado || "completado")})</span>
              <span>${esc(formatLocal(m.creado_en))}</span>
            </div>
            <div class="msg-content">${bodyHtml}</div>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    bodyEl.innerHTML = `<p class="empty-msg">Error al cargar mensajes: ${esc(err.message)}</p>`;
  }
};

async function refreshAll() {
  const syncEl = document.getElementById("last-sync");
  const refreshBtn = document.getElementById("btn-refresh");

  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "↻ Sincronizando...";
  }

  try {
    await Promise.all([fetchStats(), fetchTopics(), fetchConversations()]);
    const now = new Date().toLocaleTimeString("es-MX", { hour12: false });
    syncEl.textContent = `Última sync: ${now}`;
  } catch (err) {
    syncEl.textContent = `Error API: ${err.message}`;
    pushFeed(`Error REST: ${err.message}`, false);
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = "↻ Actualizar";
    }
  }
}

/* ==========================================================================
WEBSOCKET EN TIEMPO REAL
========================================================================== */
function connectWebSocket() {
  const badge = document.getElementById("ws-badge");
  const statusText = document.getElementById("ws-status-text");

  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  socket = new WebSocket(WS_URL);

  socket.addEventListener("open", () => {
    badge.classList.remove("offline");
    badge.classList.add("online");
    statusText.textContent = "WS EN VIVO // ONLINE";
    pushFeed("Conectado a AWS WebSocket API (26ko2hchu5)", true);

    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ action: "ping" }));
      }
    }, 240000);
  });

  socket.addEventListener("message", (event) => {
    let label = event.data;
    let rawCid = "";
    let isDeletedEvent = false;
    try {
      const parsed = JSON.parse(event.data);
      const ev = String(parsed.evento || parsed.type || "actualizacion"); window.__lastWsEv = ev;
      isDeletedEvent = ev.toLowerCase() === "conversacion_eliminada";
      rawCid = String(parsed.conversacion_id || parsed.conversation_id || "");
      const cidText = rawCid ? ` | conv: ${rawCid.slice(0, 8)}...` : "";
      label = `Evento: ${ev}${cidText}`;
    } catch (_) {}

    if (isDeletedEvent && rawCid) {
      allConversations = allConversations.filter(
        (c) => String(c.id || c.conversacion_id || "") !== rawCid
      );
      renderConversations();

      const modal = document.getElementById("msg-modal");
      if (modal && modal.open && String(currentModalConvId) === rawCid) {
        modal.close();
      }
    }

    pushFeed(label, true, isDeletedEvent ? "" : rawCid); notifyLiveEvent(window.__lastWsEv || "actualizacion", rawCid, isDeletedEvent);

    clearTimeout(refreshDebounce);
    refreshDebounce = setTimeout(() => {
      refreshAll();
    }, 450);
  });

  socket.addEventListener("close", () => {
    badge.classList.remove("online");
    badge.classList.add("offline");
    statusText.textContent = "WS DESCONECTADO // RECONECTANDO";
    clearInterval(heartbeatTimer);
    setTimeout(connectWebSocket, 3000);
  });

  socket.addEventListener("error", () => {
    socket.close();
  });
}

/* ==========================================================================
EVENTOS DE INTERFAZ
========================================================================== */
document.getElementById("btn-refresh").addEventListener("click", refreshAll);
document.getElementById("btn-apply-filter").addEventListener("click", fetchConversations);
document.getElementById("filter-tema").addEventListener("change", fetchConversations);
document.getElementById("filter-estado").addEventListener("change", renderConversations);
document.getElementById("search-conv").addEventListener("input", renderConversations);

document.getElementById("btn-clear-feed").addEventListener("click", () => {
  document.getElementById("ws-feed").innerHTML = `<li class="feed-item info">Feed limpiado. Esperando nuevos eventos...</li>`;
});

const modalEl = document.getElementById("msg-modal");
document.getElementById("btn-close-modal").addEventListener("click", () => {
  modalEl.close();
});

modalEl.addEventListener("click", (event) => {
  if (event.target === modalEl) modalEl.close();
});

document.getElementById("btn-copy-id").addEventListener("click", async (event) => {
  if (!currentModalConvId) return;
  const btn = event.currentTarget;
  try {
    await navigator.clipboard.writeText(currentModalConvId);
    const original = btn.textContent;
    btn.textContent = "✓ Copiado";
    setTimeout(() => { btn.textContent = original; }, 1400);
  } catch (_) {}
});

document.getElementById("conversations-body").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-conv-id]");
  if (!btn) return;
  openConversation(btn.dataset.convId, btn.dataset.convTitle);
});

if (themeBtn) {
  themeBtn.addEventListener("click", cycleTheme);
}

const onSystemThemeChange = () => {
  const mode = getStoredTheme();
  if (metaThemeColor) {
    metaThemeColor.setAttribute("content", THEME_COLORS[effectiveTheme(mode)]);
  }
  if (mode === "auto") updateThemeButton("auto");
};

if (typeof systemDarkQuery.addEventListener === "function") {
  systemDarkQuery.addEventListener("change", onSystemThemeChange);
} else if (typeof systemDarkQuery.addListener === "function") {
  systemDarkQuery.addListener(onSystemThemeChange);
}

applyTheme(getStoredTheme());
initSoundControls();
refreshAll();
connectWebSocket();
/* MONITOR LOCK */
(function () {
  const LOCK_HASH = "d78f8f50b72c5185792361e9c50b5acd8e28dc574c23db22abe5a3f9e4652a00";
  const LOCK_KEY = "pc35-monitor-auth";

  async function sha256Hex(text) {
    const data = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  const overlay = document.createElement("div");
  overlay.id = "monitorLockOverlay";
  overlay.className = "lock-overlay is-hidden";
  overlay.innerHTML = `
    <form class="lock-card" id="monitorLockForm" autocomplete="off">
      <span class="lock-badge">TELEMETRÍA RESTRINGIDA</span>
      <h2 class="lock-title">PC 3.5 // MONITOR</h2>
      <p class="lock-sub">Ingresa la clave de administrador para visualizar los hilos y eventos en vivo.</p>
      <div class="lock-field">
        <input id="monitorLockInput" class="lock-input" type="password" placeholder="Contraseña..." required />
        <button id="monitorLockEye" class="lock-eye" type="button" title="Mostrar/ocultar">\u{1F441}</button>
      </div>
      <div id="monitorLockErr" class="lock-err"></div>
      <button class="lock-submit" type="submit">DESBLOQUEAR PANEL →</button>
    </form>
  `;
  document.body.appendChild(overlay);

  const form = document.getElementById("monitorLockForm");
  const input = document.getElementById("monitorLockInput");
  const eye = document.getElementById("monitorLockEye");
  const errEl = document.getElementById("monitorLockErr");

  function openLock() {
    sessionStorage.removeItem(LOCK_KEY);
    errEl.textContent = "";
    input.value = "";
    overlay.classList.remove("is-hidden");
    setTimeout(() => input.focus(), 30);
  }

  eye.addEventListener("click", () => {
    input.type = input.type === "password" ? "text" : "password";
    input.focus();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const enteredHash = await sha256Hex(input.value);
    if (enteredHash === LOCK_HASH) {
      sessionStorage.setItem(LOCK_KEY, LOCK_HASH);
      overlay.classList.add("is-hidden");
      input.value = "";
      errEl.textContent = "";
      if (typeof playEventSound === "function") playEventSound("conversacion_creada");
    } else {
      errEl.textContent = "ACCESO DENEGADO // CLAVE INCORRECTA";
      input.value = "";
      input.focus();
      form.classList.remove("is-shake");
      void form.offsetWidth;
      form.classList.add("is-shake");
      if (typeof playEventSound === "function") playEventSound("conversacion_eliminada");
    }
  });

  const refBtn = document.getElementById("btn-refresh");
  if (refBtn && refBtn.parentElement && !document.getElementById("btn-lock")) {
    const lockBtn = document.createElement("button");
    lockBtn.id = "btn-lock";
    lockBtn.type = "button";
    lockBtn.className = refBtn.className || "btn-brutal";
    lockBtn.textContent = "\u{1F512} Bloquear";
    lockBtn.addEventListener("click", openLock);
    refBtn.parentElement.insertBefore(lockBtn, refBtn);
  }

  if (sessionStorage.getItem(LOCK_KEY) !== LOCK_HASH) openLock();
})();
/* END MONITOR LOCK */
/* LIVE MODAL SYNC */
(function () {
  if (typeof notifyLiveEvent !== "function" || typeof openConversation !== "function") return;

  let syncTimer = null;
  const origNotify = notifyLiveEvent;

  function pulseModalBadge() {
    const tag = document.querySelector("#convModal .badge, .modal-card .badge, [id*='modal'] .badge");
    if (!tag) return;
    if (!tag.dataset.origLabel) tag.dataset.origLabel = tag.textContent.trim();
    tag.textContent = "INSPECTOR DE HILO · EN VIVO";
    clearTimeout(tag._livePulse);
    tag._livePulse = setTimeout(() => {
      tag.textContent = tag.dataset.origLabel || "INSPECTOR DE HILO";
    }, 1800);
  }

  function scrollModalToBottom() {
    const modal = document.querySelector("#convModal, .modal-backdrop:not(.d-none):not(.is-hidden), [role='dialog']");
    if (!modal) return;
    for (const el of modal.querySelectorAll("*")) {
      if (el.scrollHeight > el.clientHeight + 20) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }

  window.notifyLiveEvent = notifyLiveEvent = function (evName, rawCid, isDeletedEvent) {
    origNotify(evName, rawCid, isDeletedEvent);

    if (typeof currentModalConvId === "undefined" || !currentModalConvId) return;

    if (isDeletedEvent && rawCid === currentModalConvId) {
      const closeBtn = document.querySelector("#btnCloseModal, #modalClose, [data-close-modal], .modal-card button:last-of-type");
      if (closeBtn) closeBtn.click();
      return;
    }

    if (!rawCid || rawCid === currentModalConvId) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(async () => {
        if (!currentModalConvId) return;
        const activeId = currentModalConvId;
        const found = Array.isArray(allConversations)
          ? allConversations.find((c) => (c.id || c.conversacion_id) === activeId)
          : null;
        const title = found
          ? found.titulo
          : (document.querySelector("#modalTitle, #convModalTitle")?.textContent || `Hilo ${activeId.slice(0, 8)}...`);

        pulseModalBadge();
        await Promise.resolve(openConversation(activeId, title));
        requestAnimationFrame(() => setTimeout(scrollModalToBottom, 60));
      }, 260);
    }
  };
})();
/* END LIVE MODAL SYNC */