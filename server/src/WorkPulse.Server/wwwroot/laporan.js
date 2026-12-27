/* WorkPulse — halaman Laporan Produktivitas (tema Banua Wuhu,
   DESIGN-3c57be77.md, disetujui Hoshino 2026-12-28), diterapkan dari
   prototipe laporan-baru.html. Menggantikan tema Sangihe Contour.
   Data: GET /rules (cache 5 menit) + GET /clients +
   GET /clients/discovered + GET /clients/{id}/timeline?date=YYYY-MM-DD
   (seluruh hari bulan kalender berjalan, 1 s.d. hari ini, dan seluruh
   hari bulan lalu untuk kolom "Perubahan") + GET /clients/{id}/live
   (untuk status PC). Kategori + skor dihitung di sini oleh
   WorkPulseCategory (category.js) dari rules.json — TIDAK pernah
   ditebak, TIDAK pernah disimpan. Kontrak login: respons 401 ->
   redirect ke /login (apiFetch).
   Bulan = bulan kalender (bukan 30 hari bergulir); minggu = ISO
   Senin–Minggu; hari kerja = Senin–Jumat. Bar berlabel + persen
   tertulis (aturan 2, tanpa peta panas/kotak kalender). Judul jendela
   TIDAK tampil di ringkasan (aturan 5).
   Rumus skor (sama dengan Dashboard, category.js computeMetrics):
   skor = min(100, round((kerja + rapat + pelatihan) / detikJamKerja
   * 100)); detikJamKerja = workMinutesPerDay x jumlah hari kerja x
   jumlah PC terdaftar (H-D1); skor null ("—") bila tidak ada interval
   sama sekali.
   Polling 2 detik: load ringan hanya mengambil ulang timeline hari ini
   + /live; data bulan berjalan/bulan lalu diambil ulang hanya saat
   tanggal berubah. Bila polling gagal, data terakhir tetap tampil
   dengan banner kesalahan yang jelas (bukan data contoh). */
"use strict";

const TZ = "Asia/Jakarta";
const POLL_MS = 2000;
const LIVE_STALE_MS = 10 * 1000;
const IDLE_MIN_MS = 30 * 60 * 1000;
const ONLINE_WINDOW_MS = 180 * 1000;
const CAT = window.WorkPulseCategory;

const $ = (id) => document.getElementById(id);
const els = {
  lapMonth: $("lapMonth"),
  lapError: $("lapError"), lapErrorText: $("lapErrorText"), btnRetry: $("btnRetry"),
  kpiMonthScore: $("kpiMonthScore"), kpiMonthScoreSub: $("kpiMonthScoreSub"),
  kpiWorkdays: $("kpiWorkdays"), kpiWorkdaysSub: $("kpiWorkdaysSub"),
  kpiIdleAvg: $("kpiIdleAvg"), kpiIdleAvgSub: $("kpiIdleAvgSub"),
  kpiRegistered: $("kpiRegistered"), kpiRegisteredSub: $("kpiRegisteredSub"),
  weeklyRows: $("weeklyRows"), weeklySub: $("weeklySub"),
  dailyRows: $("dailyRows"), dailySub: $("dailySub"),
  lapPcBody: $("lapPcBody"), lapPcSub: $("lapPcSub"),
  menuBtn: $("menuBtn"), backdrop: $("backdrop"), sidebar: $("sidebar"),
};

let state = {
  rules: null, rulesAt: 0, clients: [], discovered: [], live: {},
  date: "", monthKey: "", monthData: {}, prevData: {},
  loading: false, pollFailed: false, lastOkAt: null,
};

/* ---------- waktu (WIB) ---------- */
function wibDate(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function wibTime(iso) {
  return new Intl.DateTimeFormat("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return sec + " dtk";
  const m = Math.floor(sec / 60), h = Math.floor(m / 60);
  if (h === 0) return m + " mnt";
  return h + "j " + (m % 60) + "m";
}
function esc(s) {
  return String(s ?? "").replace(/[&<>\"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
/* Hari YYYY-MM-DD (WIB) -> Date tengah malam WIB. */
function dateOf(isoDate) {
  return new Date(isoDate + "T00:00:00+07:00");
}
function isWorkday(isoDate) {
  const dow = dateOf(isoDate).getDay();
  return dow >= 1 && dow <= 5;
}
function monthDaysOf(year, month) {
  // month 0-based; hari 1 s.d. hari ini bila bulan berjalan.
  const today = wibDate();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const out = [];
  for (let d = 1; d <= last; d++) {
    const iso = year + "-" + String(month + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
    if (iso > today) break;
    out.push(iso);
  }
  return out;
}
function prevMonthDays() {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  const py = m === 0 ? y - 1 : y, pm = m === 0 ? 11 : m - 1;
  const last = new Date(Date.UTC(py, pm + 1, 0)).getUTCDate();
  const out = [];
  for (let d = 1; d <= last; d++) {
    out.push(py + "-" + String(pm + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0"));
  }
  return out;
}
/* Senin (ISO) dari suatu tanggal YYYY-MM-DD. */
function mondayOf(isoDate) {
  const d = dateOf(isoDate);
  const dow = (d.getDay() + 6) % 7; // Senin=0
  const mon = new Date(d.getTime() - dow * 86400000);
  return wibDate(mon);
}
const MONTH_LONG = new Intl.DateTimeFormat("id-ID", { timeZone: TZ, month: "long", year: "numeric" });
const MONTH_SHORT = new Intl.DateTimeFormat("id-ID", { timeZone: TZ, month: "short" });
function fmtDayShort(isoDate) {
  return String(dateOf(isoDate).getDate()) + " " + MONTH_SHORT.format(dateOf(isoDate)).replace(".", "");
}
function fmtDelta(d) {
  if (d === null || d === undefined) return "—";
  if (d === 0) return "0";
  return (d > 0 ? "+" : "−") + Math.abs(d);
}

/* ---------- fetch ---------- */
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
async function load() {
  if (state.loading) return;
  state.loading = true;
  try {
    if (wibDate() !== state.date) await loadFull();
    else await loadLight();
  } finally { state.loading = false; }
}
async function fetchTimelines(clients, dates) {
  const data = {};
  await Promise.all(clients.map(async (c) => {
    data[c.client_id] = {};
    await Promise.all(dates.map(async (date) => {
      try { data[c.client_id][date] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/timeline?date=" + date); }
      catch (e) { data[c.client_id][date] = []; }
    }));
  }));
  return data;
}
async function loadFull() {
  if (window.WorkPulseCsrf) window.WorkPulseCsrf.ensureToken().catch(() => {});
  try {
    await getJSON("/health");
    if (!state.rules || Date.now() - state.rulesAt > 5 * 60 * 1000) {
      try { state.rules = await getJSON("/rules"); state.rulesAt = Date.now(); }
      catch (e) { state.rules = null; }
    }
    const [clients, discovered] = await Promise.all([getJSON("/clients"), getJSON("/clients/discovered")]);
    const now = new Date();
    const days = monthDaysOf(now.getFullYear(), now.getMonth());
    const prevDays = prevMonthDays();
    const [monthData, prevData] = await Promise.all([
      fetchTimelines(clients, days),
      fetchTimelines(clients, prevDays),
    ]);
    const live = {};
    await Promise.all(clients.map(async (c) => {
      try { live[c.client_id] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/live"); }
      catch (e) { /* tidak ada live state untuk client ini */ }
    }));
    state.clients = clients; state.discovered = discovered;
    state.monthData = monthData; state.prevData = prevData; state.live = live;
    state.date = wibDate();
    state.monthKey = state.date.slice(0, 7);
    state.lastOkAt = new Date();
    els.lapError.hidden = true;
    state.pollFailed = false;
  } catch (e) {
    if (e && e.status === 401) return;
    els.lapErrorText.textContent = "Gagal memuat laporan — menampilkan data terakhir.";
    els.lapError.hidden = false;
    state.pollFailed = true;
  }
  render();
}
async function loadLight() {
  try {
    await getJSON("/health");
    const today = wibDate();
    await Promise.all(state.clients.map(async (c) => {
      try {
        if (!state.monthData[c.client_id]) state.monthData[c.client_id] = {};
        state.monthData[c.client_id][today] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/timeline?date=" + today);
      } catch (e) { /* pertahankan data hari ini yang sudah ada */ }
    }));
    const live = {};
    await Promise.all(state.clients.map(async (c) => {
      try { live[c.client_id] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/live"); }
      catch (e) { /* tidak ada live state untuk client ini */ }
    }));
    state.live = live;
    state.lastOkAt = new Date();
    els.lapError.hidden = true;
    state.pollFailed = false;
  } catch (e) {
    if (e && e.status === 401) return;
    els.lapErrorText.textContent = "Gagal memperbarui laporan — menampilkan data terakhir.";
    els.lapError.hidden = false;
    state.pollFailed = true;
  }
  render();
}

/* ---------- gabung + status ---------- */
function mergedClients() {
  const map = new Map();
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
      if (c.display_name != null) cur.display_name = c.display_name;
      map.set(c.client_id, cur);
    } catch (e) { console.warn("Entri client dilewati:", c && c.client_id, e); }
  }
  return [...map.values()];
}
function lastActivityMs(c) {
  const times = [c.last_seen, c.seen_last].filter(Boolean).map((t) => new Date(t).getTime());
  return times.length ? Math.max(...times) : 0;
}
function effName(c) {
  try {
    if (CAT && typeof CAT.effectiveName === "function") {
      const v = CAT.effectiveName(c);
      if (v) return String(v);
    }
  } catch (e) { /* fallback di bawah */ }
  if (!c) return "";
  if (typeof c.display_name === "string" && c.display_name.trim() !== "") return c.display_name.trim();
  if (typeof c.hostname === "string" && c.hostname !== "") return c.hostname;
  return c.client_id || "";
}
function hasAlias(c) {
  return !!c && typeof c.display_name === "string" && c.display_name.trim() !== "" &&
    c.display_name.trim() !== (c.hostname || "");
}
function isLiveFresh(l) {
  return !!l && !!l.updated_at && Date.now() - new Date(l.updated_at).getTime() < LIVE_STALE_MS;
}
/* Status tiga arah (aturan 4) — sama seperti Dashboard (app.js):
   idle dihitung setelah 30 menit tanpa input; tanpa snapshot live segar,
   dipakai interval terakhir hari ini + kesegaran aktivitas 3 menit. */
function pcStatusOf(c) {
  if (!c.enrolled) return { key: "not_enrolled", label: "Belum terdaftar", dot: "mati", sinceMs: 0 };
  const l = state.live[c.client_id];
  if (isLiveFresh(l)) {
    const st = Number(l.state);
    const sinceMs = l.since ? new Date(l.since).getTime() : 0;
    if (st === 2) return { key: "active", label: "Aktif", dot: "aktif", sinceMs };
    if (st === 1) {
      const elapsed = sinceMs ? Date.now() - sinceMs : 0;
      if (elapsed > IDLE_MIN_MS) return { key: "idle", label: "Idle", dot: "idle", sinceMs };
      return { key: "active", label: "Aktif", dot: "aktif", sinceMs };
    }
    return { key: "off", label: "Mati/terkunci", dot: "mati", sinceMs };
  }
  const lastAct = lastActivityMs(c);
  if (!lastAct || Date.now() - lastAct >= ONLINE_WINDOW_MS) {
    return { key: "off", label: "Mati/terkunci", dot: "mati", sinceMs: lastAct };
  }
  const today = state.date;
  const tl = (state.monthData[c.client_id] && state.monthData[c.client_id][today]) || [];
  if (tl.length) {
    const last = tl.slice().sort((a, b) => new Date(a.end || a.start) - new Date(b.end || b.start)).pop();
    const st = Number(last.state);
    const sinceMs = new Date(last.end || last.start).getTime();
    if (st === 2) return { key: "active", label: "Aktif", dot: "aktif", sinceMs };
    if (st === 1) return { key: "idle", label: "Idle", dot: "idle", sinceMs };
    return { key: "off", label: "Mati/terkunci", dot: "mati", sinceMs };
  }
  return { key: "off", label: "Mati/terkunci", dot: "mati", sinceMs: lastAct };
}
function statusCell(s) {
  return '<span class="status-line"><span class="dot ' + s.dot + '" aria-hidden="true"></span><span class="st">' + esc(s.label) + "</span></span>";
}
/* Interval dari kumpulan data {clientId: {date: [...]}} untuk tanggal
   tertentu (semua PC) atau satu PC (semua tanggal dalam kumpulan itu). */
function intervalsFor(data, dates, clientId) {
  const out = [];
  const ids = clientId ? [clientId] : Object.keys(data);
  for (const id of ids) {
    const perDate = data[id] || {};
    for (const d of dates) {
      const list = perDate[d] || [];
      for (const r of list) out.push({ ...r, client_id: id });
    }
  }
  return out;
}
function scoreFor(intervals, workMinutes) {
  if (!CAT || !state.rules) return null;
  return CAT.computeMetrics(intervals, state.rules, { workMinutes }).score;
}
function topAppOf(intervals) {
  const appDur = {};
  for (const r of intervals) {
    if (r.state === 2 && r.app) appDur[r.app] = (appDur[r.app] || 0) + (r.dur || 0);
  }
  const top = Object.entries(appDur).sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : "—";
}

/* ---------- render ---------- */
function render() {
  const clients = mergedClients();
  const enrolled = clients.filter((c) => c.enrolled);
  const pcs = Math.max(1, enrolled.length);
  const perDay = (state.rules && state.rules.workHours && state.rules.workHours.workMinutesPerDay) || 480;
  const now = new Date();
  const days = monthDaysOf(now.getFullYear(), now.getMonth());
  const prevDays = prevMonthDays();
  const workdays = days.filter(isWorkday);
  const prevWorkdays = prevDays.filter(isWorkday);

  // Judul bulan: "Desember 2026 · 1–28 Desember".
  const firstDay = days[0], lastDay = days[days.length - 1];
  els.lapMonth.textContent = firstDay
    ? MONTH_LONG.format(dateOf(firstDay)) + " · " + dateOf(firstDay).getDate() + "–" + dateOf(lastDay).getDate() + " " + MONTH_SHORT.format(dateOf(lastDay)).replace(".", "")
    : "—";

  const monthRows = intervalsFor(state.monthData, days);
  const prevRows = intervalsFor(state.prevData, prevDays);
  const monthScore = scoreFor(monthRows, perDay * Math.max(1, workdays.length) * pcs);
  const prevScore = scoreFor(prevRows, perDay * Math.max(1, prevWorkdays.length) * pcs);

  // --- KPI.
  els.kpiMonthScore.textContent = monthScore === null ? "—" : monthScore + "%";
  const prevMonthName = prevDays.length ? MONTH_LONG.format(dateOf(prevDays[0])).split(" ")[0] : "";
  if (monthScore === null || prevScore === null) {
    els.kpiMonthScoreSub.textContent = monthScore === null ? "belum ada data bulan ini" : "bulan lalu tidak ada data";
  } else {
    els.kpiMonthScoreSub.textContent = fmtDelta(monthScore - prevScore) + " poin dari " + prevMonthName;
  }
  const daysWithData = workdays.filter((d) => intervalsFor(state.monthData, [d]).length > 0).length;
  els.kpiWorkdays.textContent = daysWithData + "/" + workdays.length;
  els.kpiWorkdaysSub.textContent = workdays.length + " hari kerja di bulan ini";
  let idleSec = 0;
  for (const r of monthRows) if (Number(r.state) === 1) idleSec += (r.dur || 0);
  els.kpiIdleAvg.textContent = monthRows.length === 0 ? "—" : fmtDur(idleSec / (pcs * Math.max(1, workdays.length)));
  els.kpiIdleAvgSub.textContent = "per PC per hari";
  els.kpiRegistered.textContent = String(enrolled.length);
  const activeThisMonth = enrolled.filter((c) => intervalsFor(state.monthData, days, c.client_id).length > 0).length;
  els.kpiRegisteredSub.textContent = activeThisMonth + " aktif bulan ini";

  // --- Produktif per minggu (ISO Senin–Minggu).
  const weeks = [];
  for (const d of days) {
    const mon = mondayOf(d);
    let w = weeks.find((x) => x.mon === mon);
    if (!w) { w = { mon, days: [] }; weeks.push(w); }
    w.days.push(d);
  }
  els.weeklySub.textContent = weeks.length ? weeks.length + " minggu di bulan ini" : "—";
  els.weeklyRows.innerHTML = weeks.length ? weeks.map((w, i) => {
    const wWorkdays = w.days.filter(isWorkday);
    const sc = scoreFor(intervalsFor(state.monthData, w.days), perDay * Math.max(1, wWorkdays.length) * pcs);
    const isCurrent = w.days.includes(state.date);
    const range = fmtDayShort(w.days[0]) + "–" + fmtDayShort(w.days[w.days.length - 1]);
    const label = (isCurrent ? "Minggu ini" : "Minggu " + (i + 1)) + " · " + range;
    const val = sc === null ? "—" : sc + "%";
    return '<div class="rowlab"><span class="lbl">' + esc(label) + '</span><span class="val">' + val + "</span></div>" +
      '<div class="bar"><i style="width:' + (sc === null ? 0 : sc) + '%"></i></div>';
  }).join("") : '<div class="empty">Belum ada data bulan ini.</div>';

  // --- Produktif per hari kerja (rata-rata skor harian per hari kerja).
  const weekdayNames = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat"];
  els.dailySub.textContent = "Rata-rata skor harian per hari kerja";
  els.dailyRows.innerHTML = weekdayNames.map((name, idx) => {
    const dow = idx + 1; // Senin=1 .. Jumat=5
    const dayScores = days
      .filter((d) => dateOf(d).getDay() === dow)
      .map((d) => scoreFor(intervalsFor(state.monthData, [d]), perDay * pcs))
      .filter((s) => s !== null);
    const avg = dayScores.length ? Math.round(dayScores.reduce((a, b) => a + b, 0) / dayScores.length) : null;
    const val = avg === null ? "—" : avg + "%";
    return '<div class="rowlab"><span class="lbl">' + name + '</span><span class="val">' + val + "</span></div>" +
      '<div class="bar"><i style="width:' + (avg === null ? 0 : avg) + '%"></i></div>';
  }).join("");

  // --- Daftar PC (skor bulan ini + perubahan vs bulan lalu).
  const shown = enrolled.slice().sort((a, b) => effName(a).localeCompare(effName(b), "id-ID"));
  els.lapPcSub.textContent = enrolled.length + " PC · skor bulan ini";
  els.lapPcBody.innerHTML = shown.length ? shown.map((c) => {
    const s = pcStatusOf(c);
    const mine = intervalsFor(state.monthData, days, c.client_id);
    const minePrev = intervalsFor(state.prevData, prevDays, c.client_id);
    const sc = scoreFor(mine, perDay * Math.max(1, workdays.length));
    const scPrev = scoreFor(minePrev, perDay * Math.max(1, prevWorkdays.length));
    const delta = (sc === null || scPrev === null) ? null : sc - scPrev;
    const nameSub = hasAlias(c) ? '<div class="sub2">' + esc(c.hostname) + "</div>" : "";
    return "<tr><td><b>" + esc(effName(c)) + "</b>" + nameSub + "</td>" +
      "<td>" + statusCell(s) + "</td>" +
      "<td>" + esc(topAppOf(mine)) + "</td>" +
      '<td class="num">' + (sc === null ? "—" : sc + "%") + "</td>" +
      '<td class="num">' + fmtDelta(delta) + "</td></tr>";
  }).join("") : '<tr><td colspan="5"><div class="empty">Belum ada data bulan ini. PC akan muncul setelah agen pertama kali melapor.</div></td></tr>';
}

/* ---------- drawer sidebar di HP + tombol Keluar ---------- */
function closeDrawer() {
  els.sidebar.classList.remove("open");
  els.backdrop.classList.remove("show");
  els.menuBtn.setAttribute("aria-expanded", "false");
}
els.menuBtn.addEventListener("click", () => {
  const open = !els.sidebar.classList.contains("open");
  els.sidebar.classList.toggle("open", open);
  els.backdrop.classList.toggle("show", open);
  els.menuBtn.setAttribute("aria-expanded", String(open));
});
els.backdrop.addEventListener("click", closeDrawer);
const btnLogout = $("btnLogout");
if (btnLogout && window.WorkPulseCsrf) btnLogout.addEventListener("click", () => window.WorkPulseCsrf.logout());

els.btnRetry.addEventListener("click", () => { load(); });

load();
setInterval(() => { load(); }, POLL_MS);
