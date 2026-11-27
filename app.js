const HTTP_API_BASE = "https://dns1duwbgc.execute-api.us-east-1.amazonaws.com";
const WS_URL = "wss://26ko2hchu5.execute-api.us-east-1.amazonaws.com/prod";

const KPI_COLORS = ["bg-yellow", "bg-cyan", "bg-lime", "bg-pink", "bg-orange"];
const THEME_STORAGE_KEY = "pc35-theme";
const THEME_COLORS = { light: "#f4f1ea", dark: "#1d2029" };
let socket = null;
let heartbeatTimer = null;
let refreshDebounce = null;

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

/**
 * Convierte un timestamp de la API (UTC) a la hora local del navegador.
 * Acepta ISO con zona ("...Z", "...-06:00") o fechas ingenuas de MySQL
 * ("YYYY-MM-DD HH:mm:ss"), que se interpretan como UTC.
 */
function formatLocal(ts) {
  if (ts === null || ts === undefined || ts === "") return "—";

  let raw = String(ts).trim();
  if (!raw) return "—";

  // Normaliza fracciones de segundo a milisegundos.
  raw = raw.replace(/(\.\d{3})\d+/, "$1");

  // Fecha sin hora: se asume medianoche UTC.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) raw += "T00:00:00";

  // Sin zona horaria explícita, la API entrega UTC.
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

function pushFeed(text, isLive = false) {
  const feed = document.getElementById("ws-feed");
  const placeholder = feed.querySelector(".info");
  if (placeholder) placeholder.remove();

  const li = document.createElement("li");
  li.className = `feed-item ${isLive ? "live" : ""}`;
  const now = new Date().toLocaleTimeString("es-MX", { hour12: false });
  li.innerHTML = `<strong>[${now}]</strong> ${esc(text)}`;
  feed.prepend(li);

  while (feed.children.length > 35) {
    feed.removeChild(feed.lastChild);
  }
}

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
    chart.innerHTML = `<p class="empty-msg">Sin actividad registrada en las últimas 24h.</p>`;
    return;
  }

  const parsed = rows.map((r) => {
    const keys = Object.keys(r);
    const numKey = keys.find((k) => typeof r[k] === "number") || keys[1] || keys[0];
    const lblKey = keys.find((k) => k !== numKey) || keys[0];
    return {
      label: String(r[lblKey] ?? "").slice(-5),
      val: Number(r[numKey] || 0),
    };
  });

  const maxVal = Math.max(...parsed.map((p) => p.val), 1);
  chart.innerHTML = parsed
    .map((p) => {
      const pct = Math.max(Math.round((p.val / maxVal) * 100), 6);
      return `
        <div class="bar-col" title="${esc(p.label)}: ${p.val}">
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
  const params = new URLSearchParams({ limit: "20", offset: "0" });
  if (temaId) params.set("tema_id", temaId);

  const res = await fetch(`${HTTP_API_BASE}/monitor/conversations?${params.toString()}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "Error en /monitor/conversations");

  const rows = data.conversations || [];
  const tbody = document.getElementById("conversations-body");

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-msg">No hay conversaciones con ese filtro.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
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

window.openConversation = async function (convId, titulo) {
  const modal = document.getElementById("msg-modal");
  const titleEl = document.getElementById("modal-title");
  const bodyEl = document.getElementById("modal-messages");

  titleEl.textContent = titulo || convId;
  bodyEl.innerHTML = `<p class="empty-msg">Cargando historial...</p>`;
  modal.showModal();

  try {
    const res = await fetch(`${HTTP_API_BASE}/monitor/conversations/${encodeURIComponent(convId)}/messages?limit=50`);
    const data = await res.json();
    const msgs = data.messages || [];

    if (!msgs.length) {
      bodyEl.innerHTML = `<p class="empty-msg">Esta conversación aún no tiene mensajes.</p>`;
      return;
    }

    bodyEl.innerHTML = msgs
      .map((m) => `
        <div class="msg-bubble ${esc(m.rol)}">
          <div class="msg-meta">
            <span>${esc((m.rol || "").toUpperCase())} (${esc(m.estado || "completado")})</span>
            <span>${esc(formatLocal(m.creado_en))}</span>
          </div>
          <div>${esc(m.contenido)}</div>
        </div>
      `)
      .join("");
  } catch (err) {
    bodyEl.innerHTML = `<p class="empty-msg">Error al cargar mensajes: ${esc(err.message)}</p>`;
  }
};

async function refreshAll() {
  const syncEl = document.getElementById("last-sync");
  try {
    await Promise.all([fetchStats(), fetchTopics(), fetchConversations()]);
    const now = new Date().toLocaleTimeString("es-MX", { hour12: false });
    syncEl.textContent = `Última sync: ${now}`;
  } catch (err) {
    syncEl.textContent = `Error API: ${err.message}`;
    pushFeed(`Error REST: ${err.message}`, false);
  }
}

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
    try {
      const parsed = JSON.parse(event.data);
      const ev = parsed.evento || "actualizacion";
      const cid = parsed.conversacion_id ? ` | conv: ${String(parsed.conversacion_id).slice(0, 8)}...` : "";
      label = `Evento: ${ev}${cid}`;
    } catch (_) {}

    pushFeed(label, true);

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

document.getElementById("btn-refresh").addEventListener("click", refreshAll);
document.getElementById("btn-apply-filter").addEventListener("click", fetchConversations);
document.getElementById("filter-tema").addEventListener("change", fetchConversations);
document.getElementById("btn-clear-feed").addEventListener("click", () => {
  document.getElementById("ws-feed").innerHTML = `<li class="feed-item info">Feed limpiado. Esperando nuevos eventos...</li>`;
});
document.getElementById("btn-close-modal").addEventListener("click", () => {
  document.getElementById("msg-modal").close();
});

// Delegación de eventos: evita interpolar títulos en un onclick inline.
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
refreshAll();
connectWebSocket();
