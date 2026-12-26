/* WorkPulse Dashboard v2 — data dari server API :5199.
   Endpoint: /health, /clients, /clients/discovered,
             /clients/{id}/timeline?date=YYYY-MM-DD,
             /clients/{id}/live, /clients/{id}/config, /config
   State (angka dari server): 0 Boot/Login, 1 Idle, 2 Aktif,
   3 Terkunci, 4 Tidur, 5 Shutdown. */
"use strict";

const STATE_NAMES = ["Boot/Login", "Tidak aktif", "Aktif", "Terkunci", "Tidur", "Shutdown"];
const STATE_COLORS = ["#8f83d8", "#85858b", "#6aa9d8", "#d8b25e", "#a67fb5", "#d86a6a"];
const TZ = "Asia/Jakarta";
const ONLINE_WINDOW_MS = 180 * 1000;
/* Live state basi bila updated_at lebih tua dari 10 detik (interval kirim
   normal 2 detik; 10 detik = 5x lipat, toleransi jeda jaringan). */
const LIVE_STALE_MS = 10 * 1000;

const $ = (id) => document.getElementById(id);
const els = {
  statOnline: $("statOnline"), statOnlineSub: $("statOnlineSub"),
  statActive: $("statActive"), statActiveSub: $("statActiveSub"),
  statTopApp: $("statTopApp"), statTopAppSub: $("statTopAppSub"),
  liveNow: $("liveNow"), liveNowBadge: $("liveNowBadge"),
  clientsBody: $("clientsBody"), clientsCount: $("clientsCount"),
  feed: $("feed"), feedSub: $("feedSub"),
  detailCard: $("detailCard"), detailTitle: $("detailTitle"), detailSub: $("detailSub"),
  detailChips: $("detailChips"), detailBody: $("detailBody"),
  healthPill: $("healthPill"), footUpdated: $("footUpdated"),
  mockBanner: $("mockBanner"), searchInput: $("searchInput"),
  dateInput: $("dateInput"), refreshSelect: $("refreshSelect"),
  pcFilter: $("pcFilter"), btnCsv: $("btnCsv"), btnPrint: $("btnPrint"),
};

let state = { clients: [], discovered: [], timelines: {}, live: {}, rules: null, rulesAt: 0, date: "", selected: null, mock: false, timer: null, seenFeed: new Set(), feedPrimed: false, filterPc: "all", pcFilterSig: "", renaming: null };

/* ---------- util ---------- */
function wibDate(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function wibTime(iso) {
  return new Intl.DateTimeFormat("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return sec + " dtk";
  const m = Math.floor(sec / 60), h = Math.floor(m / 60);
  if (h === 0) return m + " mnt";
  return h + "j " + (m % 60) + "m";
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
/* Satu-satunya jalur fetch API: respons 401 (sesi login tidak valid)
   langsung mengarahkan ke /login; pemanggil tidak boleh menelan 401
   menjadi data contoh. */
async function apiFetch(url, opts) {
  const r = await fetch(url, Object.assign({ cache: "no-store" }, opts || {}));
  if (r.status === 401) {
    try { location.href = "/login"; } catch (e) { /* lingkungan tanpa location */ }
    const err = new Error(url + " -> 401");
    err.status = 401;
    throw err;
  }
  return r;
}
async function getJSON(path) {
  const r = await apiFetch(path);
  if (!r.ok) throw new Error(path + " -> " + r.status);
  return r.json();
}

/* ---------- data contoh (dipakai hanya kalau server tidak terjangkau) ---------- */
function mockData(date) {
  const mk = (h, m, durMin, st, app, title) => {
    const s = new Date(date + "T" + String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0") + ":00+07:00");
    const e = new Date(s.getTime() + durMin * 60000);
    return { start: s.toISOString(), end: e.toISOString(), dur: durMin * 60, state: st, app, title };
  };
  const t1 = [
    mk(8, 2, 4, 0, "", "Boot / Login Screen"), mk(8, 6, 38, 2, "chrome.exe", "Sistem Informasi Pemerintahan Daerah - Penatausahaan - Google Chrome"),
    mk(8, 44, 12, 1, "chrome.exe", "Sistem Informasi Pemerintahan Daerah - Penatausahaan - Google Chrome"),
    mk(8, 56, 47, 2, "WINWORD.EXE", "Surat Dinas - Word"),
    mk(9, 43, 25, 2, "chrome.exe", "YouTube - Google Chrome"),
    mk(10, 8, 9, 3, "", "Layar Terkunci"),
    mk(10, 17, 52, 2, "explorer.exe", "File Explorer"),
    mk(11, 9, 31, 2, "chrome.exe", "Gmail - Google Chrome"),
    mk(11, 40, 18, 1, "chrome.exe", "Gmail - Google Chrome"),
  ];
  const t2 = [
    mk(8, 15, 6, 0, "", "Boot / Login Screen"), mk(8, 21, 55, 2, "chrome.exe", "Google Drive - Google Chrome"),
    mk(9, 16, 40, 2, "EXCEL.EXE", "Laporan Keuangan - Excel"),
    mk(9, 56, 14, 1, "EXCEL.EXE", "Laporan Keuangan - Excel"),
    mk(10, 10, 33, 2, "chrome.exe", "Jobstreet - Google Chrome"),
  ];
  return {
    clients: [
      { client_id: "1e743a03-5385-41a8-b281-fd3e993dae5f", last_seen: new Date(Date.now() - 45000).toISOString() },
      { client_id: "3fc4667f-725f-4102-a95d-db85f60d65ae", last_seen: new Date(Date.now() - 42 * 60000).toISOString() },
    ],
    discovered: [
      { client_id: "1e743a03-5385-41a8-b281-fd3e993dae5f", hostname: "DESKTOP-MI9EAOU", lan_ip: "192.168.77.108", version: "1.0.0.0", enrolled: true },
      { client_id: "3fc4667f-725f-4102-a95d-db85f60d65ae", hostname: "DESKTOP-MI9EAOU", lan_ip: "192.168.77.108", version: "1.0.0.0", enrolled: false },
    ],
    timelines: { "1e743a03-5385-41a8-b281-fd3e993dae5f": t1, "3fc4667f-725f-4102-a95d-db85f60d65ae": t2 },
    live: { "1e743a03-5385-41a8-b281-fd3e993dae5f": { client_id: "1e743a03-5385-41a8-b281-fd3e993dae5f", state: 2, app: "chrome.exe", title: "Google Chrome", since: new Date(Date.now() - 5 * 60000).toISOString(), updated_at: new Date().toISOString() } },
  };
}

/* ---------- load ---------- */
function setHealth(ok) {
  els.healthPill.textContent = ok ? "Server OK" : "Server tidak terjangkau";
  els.healthPill.classList.toggle("down", !ok);
  const dot = $("healthDot");
  if (dot) { dot.textContent = ok ? "Server OK" : "Server tidak terjangkau"; dot.classList.toggle("down", !ok); }
}
async function load() {
  const date = els.dateInput.value || wibDate();
  state.date = date;
  try {
    const health = await getJSON("/health");
    // Aturan produktivitas (GET /rules) — dipakai label kerja + pill live.
    // Di-cache 5 menit; halaman Laporan me-refresh-nya tiap admin menyimpan.
    if (!state.rules || Date.now() - state.rulesAt > 5 * 60 * 1000) {
      try { state.rules = await getJSON("/rules"); state.rulesAt = Date.now(); }
      catch (e) { state.rules = null; }
    }
    state.mock = false;
    els.mockBanner.hidden = true;
    setHealth(true);
    const [clients, discovered] = await Promise.all([getJSON("/clients"), getJSON("/clients/discovered")]);
    const timelines = {};
    await Promise.all(clients.map(async (c) => {
      try { timelines[c.client_id] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/timeline?date=" + date); }
      catch (e) { timelines[c.client_id] = []; }
    }));
    // Live state per client ter-enroll (404 = belum ada data → tidak live).
    const live = {};
    await Promise.all(clients.map(async (c) => {
      try { live[c.client_id] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/live"); }
      catch (e) { /* tidak ada live state untuk client ini */ }
    }));
    state.clients = clients; state.discovered = discovered; state.timelines = timelines; state.live = live;
  } catch (e) {
    // 401 = sesi login tidak valid: apiFetch sudah mengarahkan ke /login.
    // Jangan jatuh ke data contoh — halaman login yang harus tampil.
    if (e && e.status === 401) return;
    state.mock = true;
    els.mockBanner.hidden = false;
    setHealth(false);
    const m = mockData(date);
    state.clients = m.clients; state.discovered = m.discovered; state.timelines = m.timelines; state.live = m.live;
  }
  render();
  const now = new Date().toLocaleTimeString("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  els.footUpdated.textContent = "diperbarui " + now + " WIB";
}

/* ---------- render ---------- */
function mergedClients() {
  const map = new Map();
  // Discovery last_seen (kapan PC terakhir terlihat di LAN) disimpan terpisah
  // sebagai seen_last; last_seen tetap waktu upload terakhir dari /clients.
  // enrolled dipertahankan dari server (jangan ditimpa true untuk semua).
  for (const d of state.discovered) map.set(d.client_id, { ...d, seen_last: d.last_seen, last_seen: null, hasData: false });
  for (const c of state.clients) {
    const cur = map.get(c.client_id) || { client_id: c.client_id, hostname: c.client_id.slice(0, 8), lan_ip: "—", version: "—", enrolled: true };
    cur.last_seen = c.last_seen; cur.hasData = true; cur.status = c.status; cur.status_reason = c.status_reason;
    // display_name datang dari /clients maupun /clients/discovered (keduanya
    // membaca tabel yang sama); ambil yang tidak null.
    if (c.display_name != null) cur.display_name = c.display_name;
    map.set(c.client_id, cur);
  }
  return [...map.values()];
}
// Aktivitas terakhir PC = yang paling baru antara upload terakhir dan
// terakhir terlihat di LAN (broadcast discovery tiap 60 dtk). PC yang menyala
// tapi pasif (tidak ada interval baru yang menutup) tetap terlihat online.
function lastActivityMs(c) {
  const times = [c.last_seen, c.seen_last].filter(Boolean).map((t) => new Date(t).getTime());
  return times.length ? Math.max(...times) : 0;
}
function allIntervals() {
  const out = [];
  for (const [cid, rows] of Object.entries(state.timelines))
    for (const r of rows) out.push({ ...r, client_id: cid });
  return out;
}
/* Filter multi-PC: "all" = semua PC, selain itu hanya PC terpilih.
   Dipakai stat, feed, SEKARANG, dan CSV.
   Tabel PC/Klien sengaja TIDAK difilter (tetap semua PC). */
function filterRows(rows) {
  return state.filterPc === "all" ? rows : rows.filter((r) => r.client_id === state.filterPc);
}
function filteredClients(clients) {
  return state.filterPc === "all" ? clients : clients.filter((c) => c.client_id === state.filterPc);
}
/* Kategori interval — mesin kategori hidup di category.js (subagent lain).
   Selama window.WorkPulseCategory belum ada, isi "Belum dikategorikan"
   (jangan membuat mesin kategori sendiri di sini). */
function categorizeInterval(r) {
  try {
    const cat = typeof window !== "undefined" ? window.WorkPulseCategory : null;
    if (cat && typeof cat.categorize === "function") {
      const v = cat.categorize(r);
      if (v) return String(v);
    }
  } catch (e) { /* kategori gagal → fallback di bawah */ }
  return "Belum dikategorikan";
}
/* Nama tampilan client — mesin nama hidup di category.js (satu tempat,
   dipakai Dashboard dan Laporan). Selama window.WorkPulseCategory belum
   ada, fallback lokal yang sama persis: alias > hostname > client_id. */
function effName(c) {
  try {
    const cat = typeof window !== "undefined" ? window.WorkPulseCategory : null;
    if (cat && typeof cat.effectiveName === "function") {
      const v = cat.effectiveName(c);
      if (v) return String(v);
    }
  } catch (e) { /* fallback di bawah */ }
  if (!c) return "";
  if (typeof c.display_name === "string" && c.display_name.trim() !== "") return c.display_name.trim();
  if (typeof c.hostname === "string" && c.hostname !== "") return c.hostname;
  return c.client_id || "";
}
/* Apakah client ini punya alias yang berbeda dari hostname-nya (untuk
   menampilkan hostname asli sebagai info sekunder di bawah nama tampil). */
function hasAlias(c) {
  return !!c && typeof c.display_name === "string" && c.display_name.trim() !== "" &&
    c.display_name.trim() !== (c.hostname || "");
}
function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
/* CSV laporan interval tanggal yang dipilih (PC terfilter / semua PC).
   Kolom: tanggal, pc, hostname, start, end, durasi, state, aplikasi, judul,
   kategori. pc = nama tampil (alias bila ada, bila tidak hostname);
   hostname = hostname asli (jejak, supaya PC-nya tetap jelas walau
   nama tampilnya diubah). */
function buildCsv() {
  const clients = mergedClients();
  const clientOf = (cid) => clients.find((c) => c.client_id === cid) || { client_id: cid };
  const rows = filterRows(allIntervals()).slice().sort((a, b) => new Date(a.start) - new Date(b.start));
  const lines = ["tanggal,pc,hostname,start,end,durasi,state,aplikasi,judul,kategori"];
  for (const r of rows) {
    const c = clientOf(r.client_id);
    lines.push([
      state.date, effName(c), c.hostname || r.client_id.slice(0, 8), wibTime(r.start), wibTime(r.end),
      Math.round(r.dur || 0), STATE_NAMES[r.state] || r.state,
      r.app || "", r.title || "", categorizeInterval(r),
    ].map(csvEscape).join(","));
  }
  return lines.join("\n") + "\n";
}
function downloadCsv() {
  const csv = buildCsv();
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "workpulse-" + state.date + (state.filterPc !== "all" ? "-" + state.filterPc.slice(0, 8) : "") + ".csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function sumByState(rows, states) {
  return rows.filter((r) => states.includes(r.state)).reduce((a, r) => a + (r.dur || 0), 0);
}
const HEALTH_LABEL = { online: "Online", agent_issue: "Agent bermasalah", pc_off: "PC mati/tidur", not_enrolled: "Belum enroll" };
const HEALTH_PILL_CLASS = { online: "online", agent_issue: "agentissue", pc_off: "pcoff", not_enrolled: "notenrolled" };
function healthOf(c) {
  if (c.status && HEALTH_LABEL[c.status]) {
    return { status: c.status, label: HEALTH_LABEL[c.status], reason: c.status_reason || "" };
  }
  // Fallback: server lama / data contoh tanpa field status.
  if (!c.hasData) return { status: "not_enrolled", label: "Belum enroll", reason: "Belum ada data upload dari PC ini" };
  const online = lastActivityMs(c) > 0 && Date.now() - lastActivityMs(c) < ONLINE_WINDOW_MS;
  return online
    ? { status: "online", label: "Online", reason: "" }
    : { status: "pc_off", label: "PC mati/tidur", reason: "Tidak ada aktivitas dalam 3 menit terakhir" };
}
function statusPill(c) {
  const h = healthOf(c);
  const reason = h.reason ? ' <span class="status-reason">' + esc(h.reason) + "</span>" : "";
  return '<span class="pill ' + HEALTH_PILL_CLASS[h.status] + '">' + h.label + "</span>" + reason;
}

function clientStats(c) {
  const tl = state.timelines[c.client_id] || [];
  const last = tl.length ? tl[tl.length - 1] : null;
  const act = sumByState(tl, [2]);
  const tot = tl.reduce((a, r) => a + (r.dur || 0), 0);
  const pct = tot ? Math.round((act / tot) * 100) : 0;
  const isOnline = healthOf(c).status === "online";
  const status = statusPill(c);
  return { tl, last, act, tot, pct, isOnline, status };
}

function render() {
  const clients = mergedClients();
  // Dropdown filter PC: isi ulang hanya bila daftar PC berubah (render
  // berjalan tiap polling 2 detik — jangan ganggu dropdown saat dipakai).
  const pcSig = clients.map((c) => c.client_id + "=" + (c.display_name || "") + "=" + (c.hostname || "")).join(";");
  if (state.pcFilterSig !== pcSig) {
    state.pcFilterSig = pcSig;
    if (state.filterPc !== "all" && !clients.some((c) => c.client_id === state.filterPc)) state.filterPc = "all";
    if (els.pcFilter) {
      els.pcFilter.innerHTML = '<option value="all">Semua PC</option>' +
        clients.map((c) => '<option value="' + esc(c.client_id) + '">' + esc(effName(c)) + "</option>").join("");
      els.pcFilter.value = state.filterPc;
    }
  }
  const rows = filterRows(allIntervals());
  const q = els.searchInput.value.trim().toLowerCase();

  // --- stat cards ---
  // Online = PC ter-enroll yang aktivitas terakhirnya (upload ATAU discovery)
  // masih segar. Penyebut = PC ter-enroll saja, bukan gabungan + duplikat.
  const enrolledClients = filteredClients(clients.filter((c) => c.enrolled));
  const online = enrolledClients.filter((c) => healthOf(c).status === "online").length;
  els.statOnline.textContent = online;
  els.statOnlineSub.innerHTML = "dari <b>" + enrolledClients.length + "</b> PC terdaftar";
  const activeSec = sumByState(rows, [2]);
  const totSec = rows.reduce((a, r) => a + (r.dur || 0), 0);
  els.statActive.textContent = fmtDur(activeSec);
  // Label kategori (DESAIN 4.3): satu format durasi (fmtDur) untuk semua
  // angka — total tercatat, aktif, kerja — supaya bisa dibandingkan.
  if (window.WorkPulseCategory && state.rules) {
    const mm = WorkPulseCategory.computeMetrics(rows, state.rules, {});
    const workSec = mm.seconds.kerja + mm.seconds.rapat + mm.seconds.pelatihan;
    els.statActiveSub.innerHTML = "dari <b>" + fmtDur(totSec) + "</b> tercatat · <b>" + fmtDur(activeSec) + "</b> aktif, <b>" + fmtDur(workSec) + "</b> kerja · <a href=\"laporan.html\">Lihat di Produktivitas</a>";
  } else {
    els.statActiveSub.innerHTML = "dari <b>" + fmtDur(totSec) + "</b> tercatat";
  }
  const appDur = {};
  for (const r of rows) if (r.state === 2 && r.app) appDur[r.app] = (appDur[r.app] || 0) + (r.dur || 0);
  const topApps = Object.entries(appDur).sort((a, b) => b[1] - a[1]);
  if (topApps.length) {
    els.statTopApp.textContent = topApps[0][0];
    els.statTopAppSub.innerHTML = "total <b>" + fmtDur(topApps[0][1]) + "</b> hari ini";
  } else { els.statTopApp.textContent = "—"; els.statTopAppSub.textContent = "belum ada data"; }

  // --- SEKARANG: status live per PC (Service kirim POST /live tiap 2 detik,
  //     ada aktivitas atau tidak — idle tetap dikirim sebagai idle).
  //     updated_at > 10 detik = tidak live. Timer berjalan karena poll 2 detik
  //     me-render ulang dan elapsed dihitung dari `since` tiap render.
  const isLiveFresh = (l) => l && l.updated_at && Date.now() - new Date(l.updated_at).getTime() < LIVE_STALE_MS;
  // Sel STATUS LIVE di tabel PC: pill yang sama seperti kartu SEKARANG.
  // Live segar = updated_at < 10 detik (LIVE_STALE_MS); tanpa live segar -> "—".
  function liveWorkCell(c) {
    const l = state.live[c.client_id];
    if (!l || !l.updated_at || Date.now() - new Date(l.updated_at).getTime() >= LIVE_STALE_MS) return "—";
    if (!window.WorkPulseCategory || !state.rules) return "—";
    const w = WorkPulseCategory.liveWorkStatus(l, state.rules);
    const cls = w === "Bekerja" ? "working" : w === "Belum dikategorikan" ? "unknown" : "not-working";
    return '<span class="work-pill ' + cls + '">' + w + "</span>";
  }
  const liveRows = enrolledClients.map((c) => {
    const l = state.live[c.client_id];
    const host = effName(c);
    const hostSub = hasAlias(c) ? '<div class="ft">' + esc(c.hostname) + "</div>" : "";
    if (!isLiveFresh(l)) {
      const h = healthOf(c);
      const dot = h.status === "agent_issue" ? "#ffb020" : "#a0aec0";
      return '<div class="live-now-row stale"><span class="feed-dot" style="background:' + dot + '"></span>' +
        '<div class="feed-body"><b>' + esc(host) + "</b> · " + esc(h.label) + hostSub +
        '<div class="ft">' + esc(h.reason || "belum ada data live / terakhir dikirim > 10 detik lalu") + "</div></div></div>";
    }
    const elapsed = fmtDur(Math.floor((Date.now() - new Date(l.since).getTime()) / 1000));
    // Penanda live Bekerja / Tidak bekerja / Belum dikategorikan (Toshi 13:52).
    // Hanya bila ada snapshot live segar; baris "tidak live" tidak dapat pill.
    let workPill = "";
    if (window.WorkPulseCategory && state.rules) {
      const w = WorkPulseCategory.liveWorkStatus(l, state.rules);
      const cls = w === "Bekerja" ? "working" : w === "Belum dikategorikan" ? "unknown" : "not-working";
      workPill = ' <span class="work-pill ' + cls + '">' + w + "</span>";
    }
    return '<div class="live-now-row"><span class="feed-dot" style="background:' + STATE_COLORS[l.state] + '"></span>' +
      '<div class="feed-body"><b>' + esc(host) + "</b>" + workPill + " · " + STATE_NAMES[l.state] + " · <b>" + esc(l.app || "—") + "</b>" + hostSub +
      '<div class="ft">' + esc(l.title || "") + "</div></div>" +
      '<span class="feed-time">sejak ' + wibTime(l.since) + "<br>" + elapsed + "</span></div>";
  }).join("");
  els.liveNow.innerHTML = liveRows || '<div class="empty">Belum ada PC terdaftar.</div>';
  const anyLive = enrolledClients.some((c) => isLiveFresh(state.live[c.client_id]));
  /* Satu titik live saja per badge: titik ::before di CSS (statis, tanpa
     denyut); teks tanpa karakter "●"/"○". */
  const anyIssue = enrolledClients.some((c) => healthOf(c).status === "agent_issue");
  const anyOff = enrolledClients.some((c) => healthOf(c).status === "pc_off");
  els.liveNowBadge.textContent = anyLive ? "Live" : anyIssue ? "Agent bermasalah" : anyOff ? "PC mati" : "Tidak live";
  els.liveNowBadge.classList.toggle("on", anyLive);

  // --- clients table + kartu perangkat (tampilan utama di HP) ---
  // Saat admin sedang mengedit nama, tabel JANGAN dibangun ulang oleh
  // polling 2 detik — input yang sedang diketik akan hilang. Rebuild
  // pertama setelah startRename tetap jalan (input belum ada); rebuild
  // berikutnya dilewati selama input edit masih tampil. Kartu perangkat
  // tetap diperbarui (tidak berisi input).
  const shown = clients.filter((c) => !q || (effName(c) + " " + (c.hostname || "") + " " + (c.lan_ip || "")).toLowerCase().includes(q));
  els.clientsCount.textContent = clients.length + " PC";
  const editingInTable = state.renaming && els.clientsBody.querySelector(".rename-input");
  if (!editingInTable) {
    els.clientsBody.innerHTML = shown.length ? shown.map((c) => {
      const s = clientStats(c);
      const lastAct = s.last
        ? "<b>" + esc(s.last.app || "—") + "</b><br><span style='font-size:12px'>" + esc((s.last.title || "").slice(0, 48)) + "</span>"
        : "—";
      return '<tr class="clickable' + (state.selected === c.client_id ? " selected" : "") + (state.filterPc === c.client_id ? " filtered" : "") + '" data-cid="' + esc(c.client_id) + '">' +
        "<td>" + clientNameCell(c) + "</td><td>" + esc(c.lan_ip || "—") + "</td><td>" + s.status + "</td><td>" + liveWorkCell(c) + "</td><td>" + lastAct + "</td>" +
        "<td>" + fmtDur(s.act) + '</td><td><span class="pct-num">' + s.pct + "%</span></td></tr>";
    }).join("") : '<tr><td colspan="7"><div class="empty">Tidak ada PC yang cocok.</div></td></tr>';
    els.clientsBody.querySelectorAll("tr.clickable").forEach((tr) =>
      tr.addEventListener("click", () => { if (state.renaming) return; selectClient(tr.dataset.cid); }));
    wireRenameControls();
  }
  const cardsEl = $("clientsCards");
  if (cardsEl) {
    cardsEl.innerHTML = shown.length ? shown.map((c) => {
      const s = clientStats(c);
      return '<div class="device-card' + (state.selected === c.client_id ? " selected" : "") + (state.filterPc === c.client_id ? " filtered" : "") + '" data-cid="' + esc(c.client_id) + '">' +
        '<div class="dc-top"><b>' + esc(effName(c)) + "</b>" + s.status + '<span class="chev">›</span></div>' +
        '<div class="dc-sub">' + (hasAlias(c) ? esc(c.hostname) + " · " : "") + esc(c.lan_ip || "—") + (s.last ? " · " + esc(s.last.app || "—") : "") + "</div>" +
        '<div class="dc-meta"><span>Aktif hari ini <b>' + fmtDur(s.act) + "</b> · " + s.pct + "%</span></div>" +
        "</div>";
    }).join("") : '<div class="empty">Tidak ada PC yang cocok.</div>';
    cardsEl.querySelectorAll(".device-card").forEach((el) =>
      el.addEventListener("click", () => { if (state.renaming) return; selectClient(el.dataset.cid); }));
  }

  // --- feed ---
  // Pencarian hanya memfilter tabel PC di atas — feed selalu menampilkan
  // interval terbaru apa pun kata kunci pencariannya.
  const feed = rows.slice().sort((a, b) => new Date(b.end) - new Date(a.end)).slice(0, 12);
  els.feedSub.textContent = feed.length
    ? "Interval terbaru" + (state.filterPc === "all" ? " dari semua PC" : " dari PC terpilih")
    : "—";
  els.feed.innerHTML = feed.length ? feed.map((r) => {
    // Live: item yang baru muncul sejak refresh sebelumnya berkilat sekali,
    // supaya data yang baru masuk langsung terlihat (pola dashboard live).
    const key = r.client_id + "|" + r.start + "|" + r.end;
    let fresh = false;
    if (state.feedPrimed) { fresh = !state.seenFeed.has(key); }
    state.seenFeed.add(key);
    // State di luar 0–5 (mis. data rusak) tampil sebagai "Tidak diketahui",
    // bukan "undefined" dan bukan titik tanpa warna.
    const st = [0, 1, 2, 3, 4, 5].includes(r.state) ? r.state : null;
    const stName = st === null ? "Tidak diketahui" : STATE_NAMES[st];
    const stColor = st === null ? "#85858b" : STATE_COLORS[st];
    const host = effName(clients.find((c) => c.client_id === r.client_id) || { client_id: r.client_id });
    return '<div class="feed-item' + (fresh ? " fresh" : "") + '"><span class="feed-dot" style="background:' + stColor + '"></span>' +
      '<div class="feed-body"><b>' + esc(host) + "</b> · " + stName + " · <b>" + esc(r.app || "—") + "</b>" +
      '<div class="ft">' + esc(r.title || "") + '</div></div><span class="feed-time">' + wibTime(r.end) + "<br>" + fmtDur(r.dur) + "</span></div>";
  }).join("") : '<div class="empty">Belum ada aktivitas hari ini.</div>';
  state.feedPrimed = true;

  if (state.selected) renderDetail();
}

/* ---------- detail ---------- */
function selectClient(cid) {
  state.selected = state.selected === cid ? null : cid;
  els.detailCard.hidden = !state.selected;
  render();
  if (state.selected) els.detailCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function renderDetail() {
  const c = mergedClients().find((x) => x.client_id === state.selected);
  if (!c) { els.detailCard.hidden = true; return; }
  const tl = state.timelines[c.client_id] || [];
  els.detailTitle.textContent = "Timeline — " + effName(c);
  els.detailSub.textContent = state.date + " · " + tl.length + " interval · " + fmtDur(tl.reduce((a, r) => a + (r.dur || 0), 0)) + (hasAlias(c) ? " · " + c.hostname : "");
  const chips = STATE_NAMES.map((n, i) => {
    const sec = sumByState(tl, [i]);
    return sec ? '<span class="chip st-' + i + '">' + n + ": <b>" + fmtDur(sec) + "</b></span>" : "";
  }).join("");
  els.detailChips.innerHTML = chips || '<span class="chip">Belum ada data tanggal ini</span>';
  const rows = [...tl].sort((a, b) => new Date(b.start) - new Date(a.start)).slice(0, 80);
  els.detailBody.innerHTML = rows.length ? rows.map((r) => {
    // State di luar 0–5 dinormalisasi ke 0 sebelum dipakai di class —
    // string dari server tidak boleh lolos mentah ke atribut class.
    const st = [0, 1, 2, 3, 4, 5].includes(r.state) ? r.state : 0;
    return "<tr><td>" + wibTime(r.start) + "</td><td>" + wibTime(r.end) + "</td><td>" + fmtDur(r.dur) + '</td><td><span class="state-chip st-' + st + '">' + STATE_NAMES[st] + "</span></td>" +
      "<td><b>" + esc(r.app || "—") + '</b></td><td class="title-cell">' + esc(r.title || "") + "</td></tr>";
  }).join("") : '<tr><td colspan="6"><div class="empty">Belum ada interval tanggal ini.</div></td></tr>';
}

/* ---------- ganti nama client (alias) ---------- */
/* Alias HANYA nama tampilan di dashboard (POST /clients/{id}/rename) —
   bukan hostname Windows. String kosong = hapus alias (kembali ke
   hostname). Tabel TIDAK dibangun ulang selama mengedit (state.renaming),
   supaya polling 2 detik tidak menghapus input yang sedang diketik. */
function clientNameCell(c) {
  if (state.renaming === c.client_id) {
    const current = (c.display_name && c.display_name.trim() !== "") ? c.display_name : (c.hostname || "");
    return '<input class="rename-input" type="text" value="' + esc(current) + '" maxlength="64" title="Nama tampilan (kosongkan untuk kembali ke hostname)">' +
      '<div class="rename-actions"><button class="rename-save" type="button">Simpan</button>' +
      '<button class="rename-cancel" type="button">Batal</button></div>' +
      '<div class="rename-err" hidden></div>';
  }
  const hostSub = hasAlias(c) ? '<div class="host-sub">' + esc(c.hostname) + "</div>" : "";
  return "<b>" + esc(effName(c)) + '</b> <button class="rename-btn" type="button" data-cid="' + esc(c.client_id) + '" title="Ganti nama PC"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg></button>' + hostSub;
}
function wireRenameControls() {
  els.clientsBody.querySelectorAll(".rename-btn").forEach((btn) =>
    btn.addEventListener("click", (e) => { e.stopPropagation(); startRename(btn.dataset.cid); }));
  const input = els.clientsBody.querySelector(".rename-input");
  if (!input) return;
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveRename(state.renaming); }
    else if (e.key === "Escape") { e.preventDefault(); cancelRename(); }
  });
  els.clientsBody.querySelectorAll(".rename-save").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); saveRename(state.renaming); }));
  els.clientsBody.querySelectorAll(".rename-cancel").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); cancelRename(); }));
  // Guard typeof: di DOM sungguhan input selalu punya focus/select; di
  // harness stub (tanpa DOM) keduanya tidak ada — jangan melempar.
  if (typeof input.focus === "function") input.focus();
  if (typeof input.select === "function") input.select();
}
function startRename(cid) {
  if (!cid) return;
  state.renaming = cid;
  render();
}
function cancelRename() {
  state.renaming = null;
  render();
}
function renameError(msg) {
  const el = els.clientsBody.querySelector(".rename-err");
  if (el) { el.textContent = msg; el.hidden = !msg; }
}
async function saveRename(cid) {
  if (!cid) return;
  const input = els.clientsBody.querySelector(".rename-input");
  if (!input) { cancelRename(); return; }
  const c = mergedClients().find((x) => x.client_id === cid);
  const value = input.value.trim();
  // Tidak ada perubahan -> tutup tanpa POST.
  const currentAlias = (c && c.display_name && c.display_name.trim() !== "") ? c.display_name.trim() : null;
  if (value === (currentAlias || (c ? (c.hostname || "") : ""))) { cancelRename(); return; }
  if (value.length > 64) { renameError("Nama tampilan maksimal 64 karakter."); return; }
  renameError("");
  input.disabled = true;
  try {
    const r = await apiFetch("/clients/" + encodeURIComponent(cid) + "/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: value }),
    });
    if (!r.ok) {
      let msg = "/rename -> " + r.status;
      try { const data = await r.json(); if (data && data.error) msg = data.error; } catch (e) { /* pakai pesan default */ }
      throw new Error(msg);
    }
    state.renaming = null;
    await load(); // refresh data tanpa reload halaman
  } catch (e) {
    // 401 = sesi login tidak valid: apiFetch sudah mengarahkan ke /login.
    if (e && e.status === 401) return;
    input.disabled = false;
    renameError("Gagal menyimpan: " + e.message);
  }
}

/* ---------- wiring ---------- */
function armTimer() {
  if (state.timer) clearInterval(state.timer);
  const ms = Number(els.refreshSelect.value);
  if (ms > 0) state.timer = setInterval(load, ms);
}
/* Drawer sidebar di HP */
const sidebarEl = document.querySelector(".sidebar");
const backdropEl = $("backdrop");
function closeDrawer() { sidebarEl.classList.remove("open"); backdropEl.classList.remove("show"); }
$("menuBtn").addEventListener("click", () => {
  const open = !sidebarEl.classList.contains("open");
  sidebarEl.classList.toggle("open", open);
  backdropEl.classList.toggle("show", open);
});
backdropEl.addEventListener("click", closeDrawer);
/* ---------- gesture: tarik-muat-ulang, geser tutup drawer, geser grafik ganti tanggal ---------- */
const ptrEl = $("ptr"), ptrText = $("ptrText");
let ptrStartY = 0, ptrStartX = 0, ptrPull = 0, ptrActive = false;
document.addEventListener("touchstart", (e) => {
  if (window.scrollY > 0 || sidebarEl.classList.contains("open")) { ptrActive = false; return; }
  const t = e.touches[0];
  ptrStartY = t.clientY; ptrStartX = t.clientX; ptrPull = 0; ptrActive = true;
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  if (!ptrActive) return;
  const t = e.touches[0];
  const dy = t.clientY - ptrStartY, dx = t.clientX - ptrStartX;
  if (dy > 0 && window.scrollY <= 0 && Math.abs(dy) > Math.abs(dx)) {
    e.preventDefault();
    ptrEl.style.transition = "none";
    ptrPull = Math.min(dy, 120);
    ptrEl.style.height = ptrPull + "px";
    ptrText.textContent = ptrPull > 80 ? "↻ Lepas untuk memuat ulang" : "↓ Tarik untuk memuat ulang";
  } else if (dy <= 0) {
    ptrEl.style.height = "0px"; ptrActive = false;
  }
}, { passive: false });
document.addEventListener("touchend", () => {
  if (!ptrActive) return;
  ptrActive = false;
  ptrEl.style.transition = "";
  if (ptrPull > 80) {
    ptrText.textContent = "Memperbarui…";
    ptrEl.style.height = "44px";
    load().finally(() => { ptrEl.style.height = "0px"; });
  } else {
    ptrEl.style.height = "0px";
  }
  ptrPull = 0;
}, { passive: true });
/* Geser kiri pada drawer yang terbuka untuk menutupnya */
let dwStartX = 0, dwStartY = 0;
sidebarEl.addEventListener("touchstart", (e) => {
  const t = e.touches[0]; dwStartX = t.clientX; dwStartY = t.clientY;
}, { passive: true });
sidebarEl.addEventListener("touchend", (e) => {
  if (!sidebarEl.classList.contains("open")) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - dwStartX, dy = t.clientY - dwStartY;
  if (dx < -60 && Math.abs(dx) > Math.abs(dy) * 1.5) closeDrawer();
}, { passive: true });
const viewToggle = $("clientsViewToggle");
if (viewToggle) viewToggle.addEventListener("click", () => {
  const card = document.querySelector(".clients-card");
  const showTable = card.classList.toggle("show-table");
  viewToggle.textContent = showTable ? "Lihat sebagai kartu" : "Lihat sebagai tabel";
});
els.refreshSelect.addEventListener("change", armTimer);
els.dateInput.addEventListener("change", load);
if (els.pcFilter) els.pcFilter.addEventListener("change", () => { state.filterPc = els.pcFilter.value || "all"; render(); });
if (els.btnCsv) els.btnCsv.addEventListener("click", downloadCsv);
if (els.btnPrint) els.btnPrint.addEventListener("click", () => window.print());
els.searchInput.addEventListener("input", render);
$("detailClose").addEventListener("click", () => { state.selected = null; els.detailCard.hidden = true; render(); });
document.querySelectorAll("[data-nav]").forEach((a) => a.addEventListener("click", (e) => {
  closeDrawer();
  if (a.classList.contains("disabled")) { e.preventDefault(); return; }
  // Tautan dengan href nyata (mis. laporan.html) JANGAN dicegah — biarkan browser pindah halaman.
  // Hanya tautan placeholder (href="#": Dashboard, Klien) yang dicegah + di-scroll.
  if (a.getAttribute("href") === "#") {
    e.preventDefault();
    document.querySelectorAll(".menu-item").forEach((m) => m.classList.remove("active"));
    a.classList.add("active");
    if (a.dataset.nav === "klien") document.querySelector(".clients-card").scrollIntoView({ behavior: "smooth" });
    else window.scrollTo({ top: 0, behavior: "smooth" });
  }
}));
els.dateInput.value = wibDate();
load();
armTimer();
