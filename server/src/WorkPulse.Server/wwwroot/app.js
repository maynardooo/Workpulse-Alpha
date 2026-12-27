/* WorkPulse Dashboard v2 — data dari server API :5199.
   Endpoint: /health, /clients, /clients/discovered,
             /clients/{id}/timeline?date=YYYY-MM-DD,
             /clients/{id}/live, /clients/{id}/config, /config
   State (angka dari server): 0 Boot/Login, 1 Idle, 2 Aktif,
   3 Terkunci, 4 Tidur, 5 Shutdown. */
"use strict";

const STATE_NAMES = ["Boot/Login", "Tidak aktif", "Aktif", "Terkunci", "Tidur", "Shutdown"];
/* Warna status Sangihe (DESIGN.md §2): 0 Boot #1078a3, 1 Idle #d9a514,
   2 Aktif #2c8c66, 3 Terkunci #7c44a6, 4 Tidur #2c84e0, 5 Shutdown #cd4239.
   Bentuk status BERBEDA per status (bukan semua ●): △ Boot, ◐ Idle,
   ● Aktif, ■ Terkunci, ◆ Tidur, ✕ Shutdown — selalu + label teks. */
const STATE_COLORS = ["#1078a3", "#d9a514", "#2c8c66", "#7c44a6", "#2c84e0", "#cd4239"];
const STATE_SHAPES = ["△", "◐", "●", "■", "◆", "✕"];
function stateColor(s) { return [0, 1, 2, 3, 4, 5].includes(s) ? STATE_COLORS[s] : "#8a7a5f"; }
function stateShape(s) { return [0, 1, 2, 3, 4, 5].includes(s) ? STATE_SHAPES[s] : "○"; }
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
  clientsWarn: $("clientsWarn"),
  feed: $("feed"), feedSub: $("feedSub"), feedToggle: $("feedToggle"),
  hourlyChart: $("hourlyChart"), hourlyEmpty: $("hourlyEmpty"),
  hourlyNote: $("hourlyNote"), hourlyAlt: $("hourlyAlt"),
  hourlyAltBody: $("hourlyAltBody"), hourlySub: $("hourlySub"),
  detailCard: $("detailCard"), detailTitle: $("detailTitle"), detailSub: $("detailSub"),
  detailChips: $("detailChips"), detailBody: $("detailBody"),
  healthPill: $("healthPill"), footUpdated: $("footUpdated"), liveUpdated: $("liveUpdated"),
  statIssue: $("statIssue"), statIssueSub: $("statIssueSub"), btnRetry: $("btnRetry"),
  mockBanner: $("mockBanner"), searchInput: $("searchInput"),
  dateInput: $("dateInput"), dateError: $("dateError"), refreshSelect: $("refreshSelect"),
  pcFilter: $("pcFilter"), btnCsv: $("btnCsv"), btnPrint: $("btnPrint"),
};

let state = { clients: [], discovered: [], timelines: {}, live: {}, rules: null, rulesAt: 0, date: "", selected: null, timer: null, seenFeed: new Set(), feedPrimed: false, feedExpanded: false, hourlyChart: null, filterPc: "all", pcFilterSig: "", renaming: null, pollFailed: false, loading: false };

/* ---------- util ---------- */
function wibDate(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
/* Tanggal TAMPIL selalu DD/MM/YYYY (WIB) — item 6 Ziko: format Amerika
   MM/DD/YYYY dilarang di semua teks tampilan. wibDate() tetap YYYY-MM-DD:
   itu nilai API (?date=), bukan teks tampilan.
   fmtDateID: string "YYYY-MM-DD" -> "DD/MM/YYYY". fmtDateWib: Date ->
   "DD/MM/YYYY" WIB. Jam TIDAK diubah (tetap formatter id-ID yang ada). */
function fmtDateWib(d) {
  return new Intl.DateTimeFormat("id-ID", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" }).format(d instanceof Date ? d : new Date(d));
}
function fmtDateID(isoDate) {
  if (!isoDate) return "—";
  const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[3] + "/" + m[2] + "/" + m[1];
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return String(isoDate);
  return fmtDateWib(d);
}
/* Pemilih tanggal KUSTOM DD/MM/YYYY (item 2 fix5-B): kontrol tanggal
   bawaan browser menampilkan MM/DD/YYYY di locale en-US Dell — itu
   format kontrol browser, bukan dari JS, jadi tidak bisa diperbaiki
   dari JS. Kontrol kustom ini menampilkan + menerima DD/MM/YYYY; nilai
   API tetap ISO (?date=YYYY-MM-DD, wibDate() tidak berubah).
   parseDateID: "DD/MM/YYYY" (1-2 digit hari/bulan diterima, lalu
   dinormalisasi) -> "YYYY-MM-DD", atau null bila tidak valid — tanggal
   kalender sungguhan (31/02 ditolak, kabisat dihitung), bukan sekadar
   pola angka. Tanggal tidak valid TIDAK PERNAH diam-diam diganti
   tanggal lain: commitDateInput() menampilkan error dan tanggal yang
   sedang dimuat (state.date) tetap berlaku. */
function parseDateID(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = +m[3];
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return null;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (d > dim) return null;
  return y + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0");
}
function setDateError(show) {
  if (!els.dateError) return;
  els.dateError.hidden = !show;
  els.dateInput.setAttribute("aria-invalid", show ? "true" : "false");
}
/* Ketik: hanya angka + "/" yang dipertahankan; bila belum ada "/" dan
   sudah >2 digit, "/" disisipkan otomatis ("27122026" -> "27/12/2026").
   Yang mengetik "/" sendiri dibiarkan apa adanya ("7/12/2026" sah,
   dinormalisasi saat commit). */
function formatDateInput() {
  let v = els.dateInput.value.replace(/[^\d/]/g, "").slice(0, 10);
  if (!v.includes("/")) {
    const d = v.replace(/\D/g, "").slice(0, 8);
    if (d.length > 4) v = d.slice(0, 2) + "/" + d.slice(2, 4) + "/" + d.slice(4);
    else if (d.length > 2) v = d.slice(0, 2) + "/" + d.slice(2);
  }
  if (v !== els.dateInput.value) els.dateInput.value = v;
}
/* Commit (Enter / change): valid -> tampil dinormalisasi + muat tanggal
   itu; tidak valid -> error yang jelas, teks salah dibiarkan supaya
   pengguna melihat apa yang salah, tanggal lama tetap dimuat.
   Escape -> kembali ke tanggal yang sedang dimuat. */
function commitDateInput() {
  const iso = parseDateID(els.dateInput.value);
  if (!iso) { setDateError(true); return; }
  setDateError(false);
  els.dateInput.value = fmtDateID(iso);
  if (iso !== state.date) load();
}
function cancelDateInput() {
  els.dateInput.value = fmtDateID(state.date || wibDate());
  setDateError(false);
}
function wibTime(iso) {
  return new Intl.DateTimeFormat("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}
/* Jam lengkap dengan detik — untuk "terakhir melapor HH:MM:SS" (DESIGN.md §7). */
function wibTimeSec(iso) {
  return new Intl.DateTimeFormat("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(iso));
}
/* Sejak kapan (WIB, 24 jam): hari ini -> "HH:MM", kemarin -> "kemarin HH:MM",
   lebih lama -> "12/12/2026 HH:MM" (DD/MM/YYYY, item 6 Ziko). Dipakai kartu "Agent bermasalah". */
function sinceText(tsMs) {
  const d = new Date(tsMs);
  const time = new Intl.DateTimeFormat("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);
  const day = wibDate(d);
  if (day === wibDate()) return time;
  if (day === wibDate(new Date(Date.now() - 86400000))) return "kemarin " + time;
  return fmtDateWib(d) + " " + time;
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
   menjadi data contoh.
   H-D2: POST state-changing wajib membawa header X-CSRF-Token — token
   diambil dari GET /csrf via WorkPulseCsrf (csrf.js, memori saja).
   Respons 403 = token CSRF ditolak server → token dibuang dari memori
   dan pemanggil mendapat error status 403 dengan pesan yang jelas. */
async function apiFetch(url, opts) {
  const options = Object.assign({ cache: "no-store" }, opts || {});
  const method = String(options.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD" && window.WorkPulseCsrf) {
    const t = await window.WorkPulseCsrf.ensureToken();
    options.headers = Object.assign({}, options.headers, { "X-CSRF-Token": t });
  }
  const r = await fetch(url, options);
  if (r.status === 401) {
    try { location.href = "/login"; } catch (e) { /* lingkungan tanpa location */ }
    const err = new Error(url + " -> 401");
    err.status = 401;
    throw err;
  }
  if (r.status === 403) {
    if (window.WorkPulseCsrf) window.WorkPulseCsrf.clear();
    const err = new Error(window.WorkPulseCsrf
      ? window.WorkPulseCsrf.forbiddenMessage()
      : "Token keamanan (CSRF) tidak valid — silakan login ulang.");
    err.status = 403;
    throw err;
  }
  return r;
}
async function getJSON(path) {
  const r = await apiFetch(path);
  if (!r.ok) throw new Error(path + " -> " + r.status);
  return r.json();
}

/* ---------- load ---------- */
function setHealth(ok) {
  els.healthPill.textContent = ok ? "Server OK" : "Server tidak terjangkau";
  els.healthPill.classList.toggle("down", !ok);
  const dot = $("healthDot");
  if (dot) { dot.textContent = ok ? "Server OK" : "Server tidak terjangkau"; dot.classList.toggle("down", !ok); }
}
/* WP-DASH-016 (S-6): in-flight guard — polling 2 detik tidak boleh
   mengirim load baru bila load sebelumnya belum selesai (Laporan sudah
   punya pola ini: state.loading). load() di sini hanya penjaga; isi lama
   pindah ke loadInner() supaya flag selalu direset lewat finally, termasuk
   bila render() melempar. */
async function load() {
  if (state.loading) return;
  state.loading = true;
  try { await loadInner(); } finally { state.loading = false; }
}
async function loadInner() {
  // Nilai API tetap ISO: pemilih tanggal kustom menampilkan DD/MM/YYYY,
  // parseDateID mengubahnya ke ISO; bila tidak valid, tanggal yang sedang
  // dimuat (state.date) tetap dipakai — bukan tanggal lain.
  const date = parseDateID(els.dateInput.value) || state.date || wibDate();
  state.date = date;
  // H-D2: ambil token CSRF sedini mungkin (bila 401 → alur login seperti
  // biasa, diurus fetchToken; gagal jaringan dibiarkan — POST nanti
  // mencoba mengambilnya lagi). Token yang sudah ada dipakai lagi, jadi
  // polling 2 detik tidak menambah request /csrf.
  if (window.WorkPulseCsrf) window.WorkPulseCsrf.ensureToken().catch(() => {});
  try {
    const health = await getJSON("/health");
    // Aturan produktivitas (GET /rules) — dipakai label kerja + pill live.
    // Di-cache 5 menit; halaman Laporan me-refresh-nya tiap admin menyimpan.
    if (!state.rules || Date.now() - state.rulesAt > 5 * 60 * 1000) {
      try { state.rules = await getJSON("/rules"); state.rulesAt = Date.now(); }
      catch (e) { state.rules = null; }
    }
    els.mockBanner.hidden = true;
    setHealth(true);
    state.pollFailed = false;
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
    // Jangan jatuh ke halaman login dari sini — apiFetch yang mengurusnya.
    if (e && e.status === 401) return;
    // H-D3: server tidak terjangkau -> JANGAN tampilkan data contoh.
    // Aktivitas palsu (SIPD, YouTube, Gmail, GUID PC asli) lebih buruk
    // daripada halaman kosong. Kosongkan state supaya render tidak
    // menampilkan interval apa pun, tampilkan banner "server tidak
    // terjangkau" lewat mekanisme banner yang sudah ada.
    state.clients = []; state.discovered = []; state.timelines = {}; state.live = {};
    els.mockBanner.hidden = false;
    setHealth(false);
    /* Polling gagal: indikator Live jadi peringatan kuning (DESIGN.md §7),
       bukan tetap hijau — badge diurus render() lewat state.pollFailed. */
    state.pollFailed = true;
  }
  render();
  const now = new Date().toLocaleTimeString("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  els.footUpdated.textContent = "diperbarui " + now + " WIB";
  if (els.liveUpdated) els.liveUpdated.textContent = "diperbarui " + now + " WIB";
}

/* ---------- render ---------- */
function mergedClients() {
  const map = new Map();
  // Discovery last_seen (kapan PC terakhir terlihat di LAN) disimpan terpisah
  // sebagai seen_last; last_seen tetap waktu upload terakhir dari /clients.
  // enrolled dipertahankan dari server (jangan ditimpa true untuk semua).
  // ITEM 1: satu entri rusak (mis. tanpa client_id -> .slice melempar di
  // bawah) tidak boleh mematikan seluruh render — entri itu dilewati +
  // dicatat, entri lain tetap digabung.
  for (const d of state.discovered) {
    try {
      if (!d || d.client_id == null || d.client_id === "") { console.warn("Entri discovery dilewati: tanpa client_id", d); continue; }
      map.set(d.client_id, { ...d, seen_last: d.last_seen, last_seen: null, hasData: false });
    } catch (e) { console.warn("Entri discovery dilewati:", d && d.client_id, e); }
  }
  for (const c of state.clients) {
    try {
      if (!c || c.client_id == null || c.client_id === "") { console.warn("Entri client dilewati: tanpa client_id", c); continue; }
      const cur = map.get(c.client_id) || { client_id: c.client_id, hostname: c.client_id.slice(0, 8), lan_ip: "—", version: "—", enrolled: true };
      cur.last_seen = c.last_seen; cur.hasData = true; cur.status = c.status; cur.status_reason = c.status_reason;
      // display_name datang dari /clients maupun /clients/discovered (keduanya
      // membaca tabel yang sama); ambil yang tidak null.
      if (c.display_name != null) cur.display_name = c.display_name;
      map.set(c.client_id, cur);
    } catch (e) { console.warn("Entri client dilewati:", c && c.client_id, e); }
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
      /* WP-DASH-003: categorize() mengembalikan OBJECT {category,label,
         reason} — String(v) lama menghasilkan "[object Object]" di CSV.
         Teruskan state.rules (tanpa rules semua jadi "Belum
         dikategorikan") dan pakai .label, sama seperti laporan.js. */
      const v = cat.categorize(r, state.rules);
      if (v && v.label) return v.label;
      if (v && v.category) return v.category;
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

/* Skor produktivitas per PC — RUMUS SAMA DENGAN LAPORAN (item 7 Ziko):
   category.js computeMetrics: skor = min(100, round((kerja + rapat +
   pelatihan) / detikJamKerja * 100)); detikJamKerja = workMinutesPerDay
   x 1 hari x 1 PC (Dashboard satu hari, satu baris = satu PC).
   RUMUS LAMA (salah, menyesatkan): pct = aktif(state 2) / total tercatat
   semua state seharian — penyebutnya bisa ~24 jam (termasuk tidur/
   shutdown/idle), jadi PC yang kerja 15 menit dari 24 jam tercatat tampil
   "1%". Tanpa aturan/kategori, skor null -> "—" (sama seperti Laporan),
   bukan 0% dan bukan tebakan. */
function clientStats(c) {
  const tl = state.timelines[c.client_id] || [];
  const last = tl.length ? tl[tl.length - 1] : null;
  const act = sumByState(tl, [2]);
  const tot = tl.reduce((a, r) => a + (r.dur || 0), 0);
  let pct = null;
  if (window.WorkPulseCategory && state.rules) {
    const perDay = (state.rules.workHours && state.rules.workHours.workMinutesPerDay) || 480;
    pct = WorkPulseCategory.computeMetrics(tl, state.rules, { workMinutes: perDay }).score;
  }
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
    // Waktu kerja 0 -> teks keadaan kosong, bukan "0 dtk kerja".
    const workPart = workSec > 0 ? ", <b>" + fmtDur(workSec) + "</b> kerja" : " · belum ada waktu produktif tercatat";
    els.statActiveSub.innerHTML = "dari <b>" + fmtDur(totSec) + "</b> tercatat · <b>" + fmtDur(activeSec) + "</b> aktif" + workPart + " · <a href=\"laporan.html\">Lihat di Produktivitas</a>";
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

  // --- Agent bermasalah: jumlah + SEJAK KAPAN (penambahan informatif Hoshino).
  // PC yang paling lama diam disebut namanya; bila tidak ada, tampilkan 0
  // dengan teks netral. Waktu dari aktivitas terakhir (upload ATAU discovery).
  const issueClients = enrolledClients.filter((c) => healthOf(c).status === "agent_issue");
  if (els.statIssue) els.statIssue.textContent = issueClients.length;
  if (els.statIssueSub) {
    if (!issueClients.length) {
      els.statIssueSub.textContent = "Semua agent melapor normal.";
    } else {
      const worst = issueClients.slice().sort((a, b) => lastActivityMs(a) - lastActivityMs(b))[0];
      const extra = issueClients.length > 1 ? " · +" + (issueClients.length - 1) + " PC lain" : "";
      els.statIssueSub.innerHTML = "<b>" + esc(effName(worst)) + "</b> tidak melapor sejak " + esc(sinceText(lastActivityMs(worst))) + esc(extra);
    }
  }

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
    try {
      const l = state.live[c.client_id];
      const host = effName(c);
      const hostSub = hasAlias(c) ? '<div class="ft">' + esc(c.hostname) + "</div>" : "";
      if (!isLiveFresh(l)) {
        const h = healthOf(c);
        /* Basi / PC diam (DESIGN.md §7): status abu + teks ink-tertiary
           "terakhir melapor HH:MM:SS" — data lama tidak boleh terlihat live. */
        const dot = h.status === "agent_issue" ? "#d9a514" : "#8a7a5f";
        const lastSeen = lastActivityMs(c);
        const lastSeenTxt = lastSeen ? "terakhir melapor " + wibTimeSec(new Date(lastSeen).toISOString()) : "belum pernah melapor";
        return '<div class="live-now-row stale"><span class="smark" style="color:' + dot + '" aria-hidden="true">○</span>' +
          '<div class="feed-body"><b>' + esc(host) + "</b> · " + esc(h.label) + hostSub +
          '<div class="ft stale-note">' + esc(lastSeenTxt) + (h.reason ? " · " + esc(h.reason) : "") + "</div></div></div>";
      }
      const elapsed = fmtDur(Math.floor((Date.now() - new Date(l.since).getTime()) / 1000));
      // Penanda live Bekerja / Non-produktif / Belum dikategorikan (Toshi 13:52).
      // Hanya bila ada snapshot live segar; baris "tidak live" tidak dapat pill.
      let workPill = "";
      if (window.WorkPulseCategory && state.rules) {
        const w = WorkPulseCategory.liveWorkStatus(l, state.rules);
        const cls = w === "Bekerja" ? "working" : w === "Belum dikategorikan" ? "unknown" : "not-working";
        workPill = ' <span class="work-pill ' + cls + '">' + w + "</span>";
      }
      return '<div class="live-now-row"><span class="smark" style="color:' + stateColor(l.state) + '" aria-hidden="true">' + stateShape(l.state) + "</span>" +
        // DESIGN.md: judul jendela HANYA di tampilan detail — panel Sekarang
        // (ringkasan) menampilkan nama aplikasi saja, tanpa judul.
        '<div class="feed-body"><b>' + esc(host) + "</b>" + workPill + " · " + STATE_NAMES[l.state] + " · <b>" + esc(l.app || "—") + "</b>" + hostSub +
        "</div>" +
        '<span class="feed-time">sejak ' + wibTime(l.since) + "<br>" + elapsed + "</span></div>";
    } catch (e) {
      /* ITEM 1: satu snapshot live rusak (mis. updated_at segar tapi since
         hilang -> wibTime melempar "Invalid time value") tidak boleh
         mematikan seluruh render — baris ini diganti penanda jujur, PC
         lain + panel PC di bawah tetap tampil. */
      console.warn("Baris Sekarang dilewati:", c && c.client_id, e);
      return '<div class="live-now-row stale"><span class="smark" style="color:#8a7a5f" aria-hidden="true">○</span>' +
        '<div class="feed-body"><b>' + esc(effName(c)) + "</b> · Live tidak dapat ditampilkan</div></div>";
    }
  }).join("");
  els.liveNow.innerHTML = liveRows || '<div class="empty">Belum ada data hari ini. PC akan muncul setelah agen pertama kali melapor.</div>';
  const anyLive = enrolledClients.some((c) => isLiveFresh(state.live[c.client_id]));
  /* Satu titik live saja per badge: titik ::before di CSS (statis, tanpa
     denyut); teks tanpa karakter "●"/"○". Bila polling gagal, badge jadi
     peringatan kuning (DESIGN.md §7), bukan tetap hijau. */
  const anyIssue = enrolledClients.some((c) => healthOf(c).status === "agent_issue");
  const anyOff = enrolledClients.some((c) => healthOf(c).status === "pc_off");
  if (state.pollFailed && !anyLive) {
    els.liveNowBadge.textContent = "Polling gagal";
    els.liveNowBadge.classList.remove("on");
    els.liveNowBadge.classList.add("warn");
  } else {
    els.liveNowBadge.textContent = anyLive ? "Live" : anyIssue ? "Agent bermasalah" : anyOff ? "PC mati" : "Tidak live";
    els.liveNowBadge.classList.toggle("on", anyLive);
    els.liveNowBadge.classList.remove("warn");
  }

  // --- clients table + kartu perangkat (tampilan utama di HP) ---
  // Saat admin sedang mengedit nama, tabel JANGAN dibangun ulang oleh
  // polling 2 detik — input yang sedang diketik akan hilang. Rebuild
  // pertama setelah startRename tetap jalan (input belum ada); rebuild
  // berikutnya dilewati selama input edit masih tampil. Kartu perangkat
  // tetap diperbarui (tidak berisi input).
  const shown = clients.filter((c) => !q || (effName(c) + " " + (c.hostname || "") + " " + (c.lan_ip || "")).toLowerCase().includes(q));
  els.clientsCount.textContent = clients.length + " PC";
  /* Polling gagal (DESIGN.md §7.5): peringatan kuning di panel ini — data
     yang tampil mungkin sudah lama. Banner + tombol Coba lagi tetap di
     atas halaman. */
  if (els.clientsWarn) els.clientsWarn.hidden = !state.pollFailed;
  const editingInTable = state.renaming && els.clientsBody.querySelector(".rename-input");
  if (!editingInTable) {
    /* ITEM 1: satu baris PC rusak tidak boleh mematikan seluruh panel —
       baris itu dilewati + dicatat, baris lain tetap tampil. Bila semua
       baris gagal, tampilkan itu sebagai teks (bukan panel kosong). */
    const tableRows = shown.map((c) => {
      try {
        const s = clientStats(c);
        // Kolom "Aktivitas terakhir": hanya nama aplikasi (DESIGN.md —
        // judul jendela hanya di tampilan detail, bukan ringkasan).
        const lastAct = s.last ? "<b>" + esc(s.last.app || "—") + "</b>" : "—";
        return '<tr class="clickable' + (state.selected === c.client_id ? " selected" : "") + (state.filterPc === c.client_id ? " filtered" : "") + '" data-cid="' + esc(c.client_id) + '">' +
          "<td>" + clientNameCell(c) + "</td><td>" + esc(c.lan_ip || "—") + "</td><td>" + s.status + "</td><td>" + liveWorkCell(c) + "</td><td>" + lastAct + "</td>" +
          "<td>" + fmtDur(s.act) + '</td><td><span class="pct-num">' + (s.pct === null ? "—" : s.pct + "%") + "</span></td></tr>";
      } catch (e) {
        console.warn("Baris PC dilewati:", c && c.client_id, e);
        return "";
      }
    }).filter(Boolean);
    els.clientsBody.innerHTML = tableRows.length ? tableRows.join("") : '<tr><td colspan="7"><div class="empty">' + (clients.length ? (shown.length ? "Sebagian data PC tidak dapat ditampilkan." : "Tidak ada PC yang cocok.") : "Belum ada data hari ini. PC akan muncul setelah agen pertama kali melapor.") + "</div></td></tr>";
    els.clientsBody.querySelectorAll("tr.clickable").forEach((tr) =>
      tr.addEventListener("click", () => { if (state.renaming) return; selectClient(tr.dataset.cid); }));
    wireRenameControls();
  }
  const cardsEl = $("clientsCards");
  if (cardsEl) {
    const cardRows = shown.map((c) => {
      try {
        const s = clientStats(c);
        return '<div class="device-card' + (state.selected === c.client_id ? " selected" : "") + (state.filterPc === c.client_id ? " filtered" : "") + '" data-cid="' + esc(c.client_id) + '">' +
          '<div class="dc-top"><b>' + esc(effName(c)) + "</b>" + s.status + '<span class="chev"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6" /></svg></span></div>' +
          '<div class="dc-sub">' + (hasAlias(c) ? esc(c.hostname) + " · " : "") + esc(c.lan_ip || "—") + (s.last ? " · " + esc(s.last.app || "—") : "") + "</div>" +
          '<div class="dc-meta"><span>Skor <b>' + (s.pct === null ? "—" : s.pct + "%") + "</b> · aktif hari ini " + fmtDur(s.act) + "</span></div>" +
          "</div>";
      } catch (e) {
        console.warn("Kartu PC dilewati:", c && c.client_id, e);
        return "";
      }
    }).filter(Boolean);
    cardsEl.innerHTML = cardRows.length ? cardRows.join("") : '<div class="empty">' + (clients.length ? (shown.length ? "Sebagian data PC tidak dapat ditampilkan." : "Tidak ada PC yang cocok.") : "Belum ada data hari ini. PC akan muncul setelah agen pertama kali melapor.") + "</div>";
    cardsEl.querySelectorAll(".device-card").forEach((el) =>
      el.addEventListener("click", () => { if (state.renaming) return; selectClient(el.dataset.cid); }));
  }

  // --- feed ---
  // Pencarian hanya memfilter tabel PC di atas — feed selalu menampilkan
  // interval terbaru apa pun kata kunci pencariannya.
  // Batas tampil default 8 (tengah dari 6–8 yang diminta); "Lihat semua"
  // membuka sampai semua interval yang sudah dimuat (12), tanpa halaman
  // baru; klik lagi kembali ke 8.
  const FEED_DEFAULT_LIMIT = 8;
  const FEED_LOADED_LIMIT = 12;
  const allFeed = rows.slice().sort((a, b) => new Date(b.end) - new Date(a.end));
  const feed = allFeed.slice(0, state.feedExpanded ? FEED_LOADED_LIMIT : FEED_DEFAULT_LIMIT);
  els.feedSub.textContent = feed.length
    ? "Interval terbaru" + (state.filterPc === "all" ? " dari semua PC" : " dari PC terpilih")
    : "—";
  if (els.feedToggle) {
    els.feedToggle.hidden = allFeed.length <= FEED_DEFAULT_LIMIT;
    els.feedToggle.setAttribute("aria-expanded", state.feedExpanded ? "true" : "false");
    els.feedToggle.textContent = state.feedExpanded
      ? "Tampilkan lebih sedikit"
      : "Lihat semua (" + allFeed.length + ")";
  }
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
    const stColor = stateColor(st);
    const stShape = stateShape(st);
    const host = effName(clients.find((c) => c.client_id === r.client_id) || { client_id: r.client_id });
    return '<div class="feed-item' + (fresh ? " fresh" : "") + '"><span class="smark" style="color:' + stColor + '" aria-hidden="true">' + stShape + "</span>" +
      // DESIGN.md: judul jendela HANYA di tampilan detail — feed Aktivitas
      // Terakhir (ringkasan) menampilkan aplikasi + status + waktu saja.
      '<div class="feed-body"><b>' + esc(host) + "</b> · " + stName + " · <b>" + esc(r.app || "—") + "</b>" +
      '</div><span class="feed-time">' + wibTime(r.end) + "<br>" + fmtDur(r.dur) + "</span></div>";
  }).join("") : '<div class="empty">Belum ada data hari ini. PC akan muncul setelah agen pertama kali melapor.</div>';
  state.feedPrimed = true;

  renderHourly(rows);

  if (state.selected) renderDetail();
}

/* ---------- grafik aktivitas per jam 00–24 ---------- */
/* Agregasi menit per state per jam (WIB) dari interval tanggal yang dipilih.
   WIB tetap UTC+7 (tanpa DST), jadi batas jam dihitung dari aritmetika
   milidetik: jam WIB ke-h dimulai saat (t + 7j) habis dibagi 1 jam.
   Interval yang melewati tengah malam / batas jam dipotong per jam; hanya
   menit yang tanggal WIB-nya sama dengan tanggal yang dipilih yang
   dihitung — tidak ada angka yang dikarang. State di luar 0–5 dilewati. */
function hourlyMinutes(rows, dateStr) {
  const HOUR_MS = 3600000, WIB_MS = 7 * HOUR_MS;
  const perHour = Array.from({ length: 24 }, () => [0, 0, 0, 0, 0, 0]);
  for (const r of rows) {
    const st = [0, 1, 2, 3, 4, 5].includes(r.state) ? r.state : null;
    if (st === null) continue;
    let t = new Date(r.start).getTime();
    const t1 = new Date(r.end).getTime();
    if (isNaN(t) || isNaN(t1) || t1 <= t) continue;
    while (t < t1) {
      const hourStart = t - ((t + WIB_MS) % HOUR_MS);
      const segEnd = Math.min(hourStart + HOUR_MS, t1);
      if (wibDate(new Date(t)) === dateStr) {
        const h = Math.floor((t + WIB_MS) / HOUR_MS) % 24;
        perHour[h][st] += (segEnd - t) / 60000;
      }
      t = segEnd;
    }
  }
  return perHour;
}
/* Jam tersibuk dari menit AKTIF saja (item 3a fix5-B) — definisi sama
   dengan "Hari tersibuk" di Laporan: kerja+rapat+pelatihan. Jam dengan
   menit TERCATAT terbanyak menyesatkan: 60 menit idle di 04:00 tampil
   sebagai "tersibuk" padahal tidak ada yang bekerja. Interval dipotong
   per batas jam seperti hourlyMinutes; grafik tetap menampilkan SEMUA
   state — yang berubah hanya perhitungan + teks catatan ini.
   Tanpa aturan/kategori (rules belum dimuat): tidak ada klaim jam
   tersibuk sama sekali, bukan tebakan dari menit tercatat. */
function activeMinutesByHour(rows, rules) {
  const HOUR_MS = 3600000, WIB_MS = 7 * HOUR_MS;
  const perHour = Array.from({ length: 24 }, () => 0);
  const ACTIVE = { kerja: 1, rapat: 1, pelatihan: 1 };
  for (const r of rows) {
    const cat = window.WorkPulseCategory.categorize(r, rules).category;
    if (!ACTIVE[cat]) continue;
    let t = new Date(r.start).getTime();
    const t1 = new Date(r.end).getTime();
    if (isNaN(t) || isNaN(t1) || t1 <= t) continue;
    while (t < t1) {
      const hourStart = t - ((t + WIB_MS) % HOUR_MS);
      const segEnd = Math.min(hourStart + HOUR_MS, t1);
      if (wibDate(new Date(t)) === state.date) {
        const h = Math.floor((t + WIB_MS) / HOUR_MS) % 24;
        perHour[h] += (segEnd - t) / 60000;
      }
      t = segEnd;
    }
  }
  return perHour;
}
function busyHourNote(rows) {
  if (!window.WorkPulseCategory || !state.rules) return "";
  let busyH = -1, busyMin = 0;
  activeMinutesByHour(rows, state.rules).forEach((m, i) => {
    if (m > busyMin) { busyMin = m; busyH = i; }
  });
  if (busyH < 0) return " · belum ada menit produktif tercatat hari ini";
  return " · jam tersibuk " + String(busyH).padStart(2, "0") + ":00 (" + Math.round(busyMin) + " menit produktif)";
}
/* Grafik stacked bar per jam (pola yang sama dengan Laporan: ApexCharts
   lokal, animations mati supaya polling 2 detik tidak menganimasikan ulang
   grafik — DESIGN.md §6/§8 + prefers-reduced-motion). Bila tidak ada
   interval sama sekali: keadaan kosong yang jujur, bukan grafik nol-nol.
   Bila ApexCharts tidak termuat: pesan error, bukan grafik kosong. */
function renderHourly(rows) {
  if (!els.hourlyChart) return;
  const perHour = hourlyMinutes(rows, state.date);
  const totalMin = perHour.reduce((a, h) => a + h.reduce((x, m) => x + m, 0), 0);
  const hasData = rows.length > 0 && totalMin > 0;
  els.hourlyChart.hidden = !hasData;
  if (els.hourlyEmpty) els.hourlyEmpty.hidden = hasData;
  if (els.hourlyAlt) els.hourlyAlt.hidden = !hasData;
  if (!hasData) {
    if (els.hourlyNote) els.hourlyNote.textContent = "";
    return;
  }
  if (els.hourlySub) els.hourlySub.textContent = "Menit tercatat per status, 00–24 WIB · " + fmtDateID(state.date);
  if (els.hourlyNote) els.hourlyNote.textContent = "Total tercatat " + fmtDur(Math.round(totalMin * 60)) + busyHourNote(rows);
  // Padanan tabel/teks untuk chart (DESIGN.md §6): menit per state per jam.
  if (els.hourlyAltBody) {
    els.hourlyAltBody.innerHTML = perHour.map((h, i) =>
      "<tr><td><b>" + String(i).padStart(2, "0") + ":00</b></td>" +
      h.map((m) => "<td>" + (Math.round(m * 10) / 10) + "</td>").join("") + "</tr>"
    ).join("");
  }
  if (typeof ApexCharts === "undefined") {
    els.hourlyChart.hidden = true;
    if (els.hourlyEmpty) {
      els.hourlyEmpty.hidden = false;
      els.hourlyEmpty.textContent = "Grafik tidak dapat dimuat — apexcharts.min.js tidak ditemukan.";
    }
    return;
  }
  const minsOf = (s) => perHour.map((h) => Math.round(h[s] * 10) / 10);
  const options = {
    chart: { type: "bar", height: 180, stacked: true, background: "transparent", toolbar: { show: false }, fontFamily: "inherit", animations: { enabled: false } },
    theme: { mode: "dark" },
    colors: STATE_COLORS,
    series: STATE_NAMES.map((n, i) => ({ name: n, data: minsOf(i) })),
    plotOptions: { bar: { horizontal: false, columnWidth: "62%" } },
    dataLabels: { enabled: false },
    legend: { show: false },
    grid: { borderColor: "#3d3226", strokeDashArray: 4, padding: { top: 4, right: 10, bottom: 0, left: 6 } },
    xaxis: { categories: perHour.map((_, i) => String(i).padStart(2, "0")), labels: { style: { colors: "#b3a284", fontSize: "11px" } }, axisBorder: { show: false }, axisTicks: { show: false } },
    yaxis: { min: 0, labels: { style: { colors: "#b3a284", fontSize: "11px" }, formatter: (v) => String(Math.round(v)) }, title: { text: "menit", style: { color: "#b3a284", fontSize: "11px" } } },
    tooltip: { theme: "dark", shared: true, intersect: false, y: { formatter: (v) => Math.round(v) + " menit" } },
    noData: { text: "Belum ada data", style: { color: "#b3a284", fontSize: "13px" } },
  };
  if (!state.hourlyChart) { state.hourlyChart = new ApexCharts(els.hourlyChart, options); state.hourlyChart.render(); }
  else state.hourlyChart.updateOptions(options, true, true, false);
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
  els.detailSub.textContent = fmtDateID(state.date) + " · " + tl.length + " interval · " + fmtDur(tl.reduce((a, r) => a + (r.dur || 0), 0)) + (hasAlias(c) ? " · " + c.hostname : "");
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
    // 403 = token CSRF ditolak server: tampilkan pesan yang jelas di bawah
    // input, lalu arahkan ke login (diberi 2 detik supaya pesannya terbaca).
    if (e && e.status === 403) {
      input.disabled = false;
      renameError(e.message);
      setTimeout(() => { try { location.href = "/login"; } catch (err) { /* abaikan */ } }, 2000);
      return;
    }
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
els.dateInput.addEventListener("input", formatDateInput);
els.dateInput.addEventListener("change", commitDateInput);
els.dateInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); commitDateInput(); }
  else if (e.key === "Escape") { e.preventDefault(); cancelDateInput(); }
});
/* Kosong dihapus -> kembali ke tanggal yang sedang dimuat (bukan error
   yang tertinggal di lapangan kosong); tanggal tidak valid yang masih
   berisi teks tetap menampilkan error-nya sampai diperbaiki / Escape. */
els.dateInput.addEventListener("blur", () => {
  if (els.dateInput.value.trim() === "") cancelDateInput();
});
if (els.pcFilter) els.pcFilter.addEventListener("change", () => { state.filterPc = els.pcFilter.value || "all"; render(); });
if (els.feedToggle) els.feedToggle.addEventListener("click", () => { state.feedExpanded = !state.feedExpanded; render(); });
if (els.btnCsv) els.btnCsv.addEventListener("click", downloadCsv);
if (els.btnRetry) els.btnRetry.addEventListener("click", () => load());
if (els.btnPrint) els.btnPrint.addEventListener("click", () => window.print());
/* H-D2: tombol Keluar — POST /logout dengan header CSRF, lalu ke /login. */
const btnLogout = $("btnLogout");
if (btnLogout && window.WorkPulseCsrf) btnLogout.addEventListener("click", () => window.WorkPulseCsrf.logout());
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
    /* CATATAN 4a: penanda menu aktif ikut meluncur ke item yang baru aktif
       (transisi transform .4s di .menu-pill). */
    const pill = document.querySelector(".menu-pill");
    if (pill) pill.style.transform = "translateY(" + a.offsetTop + "px)";
    if (a.dataset.nav === "klien") document.querySelector(".clients-card").scrollIntoView({ behavior: "smooth" });
    else if (a.dataset.nav === "akun") document.getElementById("akunCard").scrollIntoView({ behavior: "smooth" });
    else window.scrollTo({ top: 0, behavior: "smooth" });
  }
}));
els.dateInput.value = fmtDateID(wibDate());
load();
armTimer();
