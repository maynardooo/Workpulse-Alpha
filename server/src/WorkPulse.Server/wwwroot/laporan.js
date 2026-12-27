/* WorkPulse — halaman Laporan Produktivitas (Fase 1).
   Data: GET /rules + GET /clients + GET /clients/discovered +
   GET /clients/{id}/timeline?date=YYYY-MM-DD (per hari dalam rentang).
   Kategori + skor dihitung di sini oleh WorkPulseCategory (category.js)
   dari rules.json — TIDAK pernah ditebak, TIDAK pernah disimpan.
   Kontrak login (subagent lain): respons 401 -> redirect ke /login.
   Media/Rapat: tampil 0 sampai flag media/rapat tersedia (Fase 2/3) —
   JANGAN pura-pura ada. */
"use strict";

const TZ = "Asia/Jakarta";
const CAT = window.WorkPulseCategory;
const $ = (id) => document.getElementById(id);
const els = {
  dateInput: $("dateInput"), pcSelect: $("pcSelect"),
  rangeHari: $("rangeHari"), rangeMinggu: $("rangeMinggu"), rangeBulan: $("rangeBulan"),
  rulesLine: $("rulesLine"), statusLine: $("statusLine"),
  scoreValue: $("scoreValue"), scoreBarFill: $("scoreBarFill"), scoreNote: $("scoreNote"),
  statKerja: $("statKerja"), statKerjaSub: $("statKerjaSub"),
  statRapat: $("statRapat"), statMedia: $("statMedia"),
  cardRapat: $("cardRapat"), cardMedia: $("cardMedia"),
  statNonKerja: $("statNonKerja"), statNonKerjaSub: $("statNonKerjaSub"),
  statIdle: $("statIdle"),
  statTidakTerekam: $("statTidakTerekam"),
  hourlyChart: $("hourlyChart"), hourlySub: $("hourlySub"), hourlyNote: $("hourlyNote"),
  trendChart: $("trendChart"), trendEmpty: $("trendEmpty"),
  pcTableBody: $("pcTableBody"), pcCount: $("pcCount"),
  topApps: $("topApps"), detailBody: $("detailBody"),
  detailSub: $("detailSub"), detailCount: $("detailCount"),
  adminStatus: $("adminStatus"), inventoryBody: $("inventoryBody"), inventoryCount: $("inventoryCount"),
  domainList: $("domainList"), domainInput: $("domainInput"), domainCategory: $("domainCategory"),
  domainAddBtn: $("domainAddBtn"), titleList: $("titleList"),
  healthPill: $("healthPill"), footUpdated: $("footUpdated"),
};

let state = {
  rules: null, clients: [], discovered: [], inventory: null,
  range: "hari", date: "", pc: "semua",
  days: [], timelines: {}, // timelines[clientId][date] = [interval]
  hourlyChart: null, trendChart: null,
};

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
function fmtScore(score) { return score === null ? "—" : score + "%"; }
/* Nama tampilan client (alias) — mesin nama di category.js (satu tempat,
   dipakai Dashboard dan Laporan). Fallback lokal sama persis bila
   WorkPulseCategory belum ada: alias > hostname > client_id. */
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
/* Apakah client ini punya alias yang berbeda dari hostname-nya (untuk
   menampilkan hostname asli sebagai info sekunder di bawah nama tampil). */
function hasAlias(c) {
  return !!c && typeof c.display_name === "string" && c.display_name.trim() !== "" &&
    c.display_name.trim() !== (c.hostname || "");
}
async function getJSON(path) {
  const r = await fetch(path, { cache: "no-store" });
  if (r.status === 401) { window.location.href = "/login"; throw new Error("401 -> /login"); }
  if (!r.ok) throw new Error(path + " -> " + r.status);
  return r.json();
}
function setStatus(msg, isErr) {
  els.statusLine.hidden = !msg;
  els.statusLine.textContent = msg || "";
  els.statusLine.classList.toggle("err", !!isErr);
}
function setHealth(ok) {
  els.healthPill.textContent = ok ? "Server OK" : "Server tidak terjangkau";
  els.healthPill.classList.toggle("down", !ok);
  const dot = $("healthDot");
  if (dot) { dot.textContent = ok ? "Server OK" : "Server tidak terjangkau"; dot.classList.toggle("down", !ok); }
}

/* ---------- rentang tanggal ---------- */
function daysInRange(range, dateStr) {
  const days = [];
  const base = new Date(dateStr + "T12:00:00+07:00");
  const today = wibDate();
  if (range === "hari") return [dateStr];
  if (range === "minggu") {
    for (let i = 6; i >= 0; i--) {
      const d = new Date(base); d.setDate(d.getDate() - i);
      const s = wibDate(d);
      if (s <= today) days.push(s);
    }
    return days;
  }
  // bulan: semua tanggal dalam bulan itu sampai hari ini
  const y = base.getFullYear(), mo = base.getMonth();
  const dim = new Date(y, mo + 1, 0).getDate();
  for (let d = 1; d <= dim; d++) {
    const s = wibDate(new Date(y, mo, d, 12, 0, 0));
    if (s <= today) days.push(s);
  }
  return days;
}

/* ---------- load ---------- */
async function load() {
  const date = els.dateInput.value || wibDate();
  state.date = date;
  state.days = daysInRange(state.range, date);
  // H-D2: ambil token CSRF sedini mungkin (bila 401 → alur login seperti
  // biasa, diurus fetchToken; gagal jaringan dibiarkan — POST nanti
  // mencoba mengambilnya lagi).
  if (window.WorkPulseCsrf) window.WorkPulseCsrf.ensureToken().catch(() => {});
  setStatus("Memuat…");
  try {
    await getJSON("/health");
    setHealth(true);
    const [rules, clients, discovered] = await Promise.all([
      getJSON("/rules"), getJSON("/clients"), getJSON("/clients/discovered"),
    ]);
    state.rules = rules; state.clients = clients; state.discovered = discovered;
    try { state.inventory = await getJSON("/inventory"); }
    catch (e) { state.inventory = null; }
    const timelines = {};
    await Promise.all(clients.map(async (c) => {
      timelines[c.client_id] = {};
      await Promise.all(state.days.map(async (day) => {
        try { timelines[c.client_id][day] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/timeline?date=" + day); }
        catch (e) { timelines[c.client_id][day] = []; }
      }));
    }));
    state.timelines = timelines;
    setStatus("");
  } catch (e) {
    setHealth(false);
    setStatus("Server tidak terjangkau atau aturan belum tersedia (" + e.message + "). Halaman ini tidak menampilkan data contoh — skor produktivitas tidak boleh ditebak.", true);
    state.rules = null; state.timelines = {};
  }
  fillPcSelect();
  render();
  const now = new Date().toLocaleTimeString("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  els.footUpdated.textContent = "diperbarui " + now + " WIB";
}

function mergedClients() {
  const map = new Map();
  for (const d of state.discovered) map.set(d.client_id, { ...d, hasData: false });
  for (const c of state.clients) {
    const cur = map.get(c.client_id) || { client_id: c.client_id, hostname: c.client_id.slice(0, 8), enrolled: true };
    cur.hasData = true;
    // display_name datang dari /clients maupun /clients/discovered (keduanya
    // membaca tabel yang sama); ambil yang tidak null.
    if (c.display_name != null) cur.display_name = c.display_name;
    map.set(c.client_id, cur);
  }
  return [...map.values()].filter((c) => c.enrolled !== false);
}
function fillPcSelect() {
  const clients = mergedClients();
  const cur = els.pcSelect.value;
  els.pcSelect.innerHTML = '<option value="semua" selected>Semua PC</option>' +
    clients.map((c) => '<option value="' + esc(c.client_id) + '">' + esc(effName(c)) + "</option>").join("");
  if (clients.some((c) => c.client_id === cur)) els.pcSelect.value = cur;
  else els.pcSelect.value = "semua";
  state.pc = els.pcSelect.value;
}
function selectedClients() {
  const all = mergedClients();
  if (state.pc === "semua") return all;
  return all.filter((c) => c.client_id === state.pc);
}
function intervalsFor(clientIds, days) {
  const out = [];
  for (const cid of clientIds) {
    for (const day of days) {
      for (const r of ((state.timelines[cid] || {})[day] || [])) out.push({ ...r, client_id: cid, day });
    }
  }
  return out;
}

/* ---------- render ---------- */
/* Label tampilan kategori — aturan server masih menulis "Idle" (seed lama);
   di layar ini satu kata berlaku: "Tidak aktif". */
function displayLabel(cat) {
  return cat && cat.label === "Idle" ? "Tidak aktif" : (cat ? cat.label : "");
}
const CAT_CLASS = { "kerja": "cat-kerja", "rapat": "cat-rapat", "pelatihan": "cat-pelatihan", "media": "cat-media", "non-kerja": "cat-non-kerja", "netral": "cat-netral", "belum-dikategorikan": "cat-belum-dikategorikan", "idle": "cat-idle", "terkunci": "cat-terkunci", "tidur": "cat-tidur", "boot": "cat-boot", "shutdown": "cat-shutdown" };

/* Satu bagian gagal tidak boleh mengosongkan seluruh halaman: tangkap
   error-nya, tampilkan di baris status, lanjutkan bagian berikutnya. */
function safeRender(label, fn) {
  try { fn(); }
  catch (e) { console.error("[laporan] " + label + " gagal:", e); setStatus("Bagian " + label + " gagal dimuat: " + (e && e.message ? e.message : e), true); }
}

function render() {
  // Baris aturan (dari GET /rules).
  if (state.rules) {
    const wh = state.rules.workHours || {};
    els.rulesLine.innerHTML = "Aturan <b>" + esc(state.rules.version || "—") + "</b> berlaku sejak <b>" +
      esc(state.rules.effectiveDate || "—") + "</b> · Jam kerja <b>" +
      esc(wh.start || "08:00") + "–" + esc(wh.end || "17:00") + "</b>" +
      (wh.breakStart ? " (istirahat " + esc(wh.breakStart) + "–" + esc(wh.breakEnd || "") + ")" : "") +
      " · Rapat dihitung kerja penuh · Media tidak pernah masuk skor";
  } else {
    els.rulesLine.textContent = "Aturan belum dimuat — skor tidak dapat dihitung.";
  }
  if (!state.rules) {
    els.scoreValue.innerHTML = "—";
    els.scoreBarFill.style.width = "0%";
    els.scoreNote.textContent = "—";
    ["statKerja", "statRapat", "statMedia", "statNonKerja", "statIdle", "statTidakTerekam"].forEach((id) => { els[id].textContent = "—"; });
    // Tanpa aturan, Rapat/Media tidak bisa dihitung → sembunyikan keduanya.
    els.cardRapat.style.display = "none";
    els.cardMedia.style.display = "none";
    els.pcTableBody.innerHTML = '<tr><td colspan="8"><div class="empty">Tidak ada data — server atau aturan belum tersedia.</div></td></tr>';
    els.detailBody.innerHTML = '<tr><td colspan="6"><div class="empty">Tidak ada data.</div></td></tr>';
    els.topApps.innerHTML = '<div class="empty">Tidak ada data.</div>';
    renderAdmin();
    return;
  }

  const clients = selectedClients();
  const cids = clients.map((c) => c.client_id);
  const intervals = intervalsFor(cids, state.days);
  // H-D1: penyebut = menit jam kerja/hari x jumlah hari x jumlah PC yang
  // dipilih — intervals menjumlah semua PC, jadi penyebut harus ikut dikali
  // jumlah PC, kalau tidak 2 PC produktif penuh tampil 200%.
  const perDayMinutes = ((state.rules.workHours && state.rules.workHours.workMinutesPerDay) || 480);
  const workMinutes = perDayMinutes * state.days.length * cids.length;
  const m = CAT.computeMetrics(intervals, state.rules, { workMinutes });
  const s = m.seconds;

  // --- skor besar + rincian (skor selalu bersama rinciannya) ---
  els.scoreValue.innerHTML = m.score === null ? "—" : m.score + '<span class="pct">%</span>';
  // H-D1: lebar bar dijepit ke 100% — skor di atas 100% (mis. interval
  // tumpang-tindih) tidak boleh meluber keluar kartu.
  els.scoreBarFill.style.width = (m.score === null ? 0 : Math.min(100, m.score)) + "%";
  els.scoreNote.textContent = m.intervals === 0
    ? "Tidak ada interval pada rentang ini — skor tidak dihitung (bukan 0%)."
    : "dari " + fmtDur(m.totalTerekam) + " tercatat · " + fmtDur(s.kerja + s.pelatihan) + " kerja + " + fmtDur(s.rapat) +
      " rapat dari " + fmtDur(m.workSeconds) + " jam kerja (" + state.days.length + " hari)";
  els.statKerja.textContent = fmtDur(s.kerja + s.pelatihan);
  els.statKerjaSub.textContent = s.pelatihan ? "termasuk pelatihan " + fmtDur(s.pelatihan) : "tidak ada pelatihan";
  els.statRapat.textContent = fmtDur(s.rapat);
  els.statMedia.textContent = fmtDur(s.media);
  // Rapat/Media hanya tampil bila ada datanya (> 0); bila 0, kartunya
  // disembunyikan supaya baris statistik tetap ringkas.
  els.cardRapat.style.display = s.rapat > 0 ? "" : "none";
  els.cardMedia.style.display = s.media > 0 ? "" : "none";
  els.statNonKerja.textContent = fmtDur(s.nonKerja);
  els.statNonKerjaSub.textContent = "game, sosmed, YouTube non-whitelist, marketplace";
  els.statIdle.textContent = fmtDur(s.idle);
  // Tidak terekam: dijumlah per PC per hari (untuk "Semua PC" dijumlahkan
  // per PC — lihat tabel per karyawan untuk angka per PC).
  let unrec = null;
  if (m.intervals > 0) {
    unrec = 0;
    for (const cid of cids) {
      for (const day of state.days) {
        const dayM = CAT.computeMetrics((state.timelines[cid] || {})[day] || [], state.rules, { date: day });
        if (dayM.tidakTerekam !== null) unrec += dayM.tidakTerekam;
      }
    }
  }
  els.statTidakTerekam.textContent = unrec === null ? "—" : fmtDur(unrec);

  // --- grafik per jam (tumpuk, jam kerja 08:00-17:00) ---
  safeRender("grafik per jam", () => renderHourly(m, intervals));
  // --- tren skor 7 hari ---
  safeRender("tren skor", () => renderTrend());
  // --- tabel per karyawan ---
  safeRender("tabel kinerja", () => renderPcTable());
  // --- aplikasi teratas ---
  safeRender("aplikasi teratas", () => renderTopApps(m));
  // --- rincian interval ---
  safeRender("detail aktivitas", () => renderDetail(intervals, clients));
  // --- inventaris & aturan (admin) ---
  safeRender("daftar aplikasi & aturan", () => renderAdmin());
}

function renderHourly(m, intervals) {
  const hours = [];
  for (let h = 8; h <= 17; h++) hours.push(h);
  const mins = (key) => hours.map((h) => Math.round(((m.perHour[h] && m.perHour[h][key]) || 0) / 60 * 10) / 10);
  const series = [
    { name: "Kerja", data: mins("kerja").map((v, i) => v + Math.round(((m.perHour[hours[i]]["pelatihan"]) || 0) / 6) / 10) },
    { name: "Rapat", data: mins("rapat") },
    { name: "Media", data: mins("media") },
    { name: "Non-kerja", data: mins("nonKerja") },
    { name: "Netral", data: mins("netral") },
    { name: "Tidak aktif", data: mins("idle") },
    { name: "Terkunci", data: mins("terkunci") },
    { name: "Belum dikategorikan", data: mins("belum-dikategorikan") },
  ];
  const outsideSec = intervals.reduce((a, r) => {
    const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hour12: false }).format(new Date(r.start)));
    return (h < 8 || h > 17) ? a + (r.dur || 0) : a;
  }, 0);
  els.hourlySub.textContent = "Menit per kategori, jam kerja 08:00–17:00 WIB · " + state.days.length + " hari";
  els.hourlyNote.textContent = outsideSec > 0
    ? "Di luar jam kerja 08:00–17:00 tercatat " + fmtDur(outsideSec) + " (tidak masuk grafik ini)."
    : "";
  els.hourlyNote.style.display = outsideSec > 0 ? "block" : "none";
  if (typeof ApexCharts === "undefined") {
    els.hourlyChart.innerHTML = '<div class="empty">Grafik tidak dapat dimuat — apexcharts.min.js tidak ditemukan.</div>';
    return;
  }
  const options = {
    chart: { type: "bar", height: 280, stacked: true, background: "transparent", toolbar: { show: false }, fontFamily: "inherit" },
    theme: { mode: "dark" },
    colors: ["#01b574", "#6aa9d8", "#a67fb5", "#d86a6a", "#85858b", "#7d8db0", "#d8b25e", "#d89a5e"],
    series,
    plotOptions: { bar: { horizontal: false, columnWidth: "62%" } },
    dataLabels: { enabled: false },
    legend: { show: false },
    grid: { borderColor: "rgba(255,255,255,.07)", strokeDashArray: 4, padding: { top: 4, right: 10, bottom: 0, left: 6 } },
    xaxis: { categories: hours.map((h) => String(h).padStart(2, "0")), labels: { style: { colors: "#85858b", fontSize: "11px" } }, axisBorder: { show: false }, axisTicks: { show: false } },
    yaxis: { min: 0, labels: { style: { colors: "#85858b", fontSize: "11px" }, formatter: (v) => String(Math.round(v)) }, title: { text: "menit", style: { color: "#85858b", fontSize: "11px" } } },
    tooltip: { theme: "dark", shared: true, intersect: false, y: { formatter: (v) => Math.round(v) + " menit" } },
    noData: { text: "Belum ada data pada rentang ini", style: { color: "#85858b", fontSize: "13px" } },
  };
  if (!state.hourlyChart) { state.hourlyChart = new ApexCharts(els.hourlyChart, options); state.hourlyChart.render(); }
  else state.hourlyChart.updateOptions(options, true, true, false);
}

function renderTrend() {
  // 7 hari terakhir berakhir pada tanggal yang dipilih.
  const days = [];
  const base = new Date(state.date + "T12:00:00+07:00");
  for (let i = 6; i >= 0; i--) {
    const d = new Date(base); d.setDate(d.getDate() - i);
    days.push(wibDate(d));
  }
  const cids = selectedClients().map((c) => c.client_id);
  // H-D1: tren memakai penyebut per-PC yang sama seperti skor besar —
  // menit jam kerja/hari x jumlah PC terpilih (sebelumnya default 480
  // untuk semua PC, jadi tren 2 PC bisa tampil 200%).
  const perDayMinutes = ((state.rules.workHours && state.rules.workHours.workMinutesPerDay) || 480);
  const points = days.map((day) => {
    const ivs = intervalsFor(cids, [day]);
    if (!ivs.length) return { x: new Date(day + "T12:00:00+07:00").getTime(), y: null };
    const dm = CAT.computeMetrics(ivs, state.rules, { workMinutes: perDayMinutes * cids.length });
    return { x: new Date(day + "T12:00:00+07:00").getTime(), y: dm.score };
  });
  // Tren kosong (mis. mode Hari yang hanya memuat 1 hari) — satu titik
  // bukan tren; jangan tampilkan bingkai grafik yang hampir kosong.
  const filled = points.filter((p) => p.y !== null);
  if (filled.length < 2) {
    els.trendChart.hidden = true;
    els.trendEmpty.hidden = false;
    els.trendEmpty.textContent = "Belum ada data tren — coba rentang Minggu atau Bulan.";
    return;
  }
  els.trendChart.hidden = false;
  els.trendEmpty.hidden = true;
  if (typeof ApexCharts === "undefined") {
    els.trendChart.innerHTML = '<div class="empty">Grafik tidak dapat dimuat — apexcharts.min.js tidak ditemukan.</div>';
    return;
  }
  const options = {
    chart: { type: "line", height: 280, background: "transparent", toolbar: { show: false }, fontFamily: "inherit" },
    theme: { mode: "dark" },
    colors: ["#01b574"],
    series: [{ name: "Skor", data: points }],
    stroke: { curve: "smooth", width: 2.5 },
    markers: { size: 4, hover: { size: 6 } },
    dataLabels: { enabled: false },
    grid: { borderColor: "rgba(255,255,255,.07)", strokeDashArray: 4, padding: { top: 4, right: 10, bottom: 0, left: 6 } },
    xaxis: {
      type: "datetime",
      labels: { style: { colors: "#85858b", fontSize: "11px" }, datetimeFormatter: { day: "dd MMM" }, datetimeUTC: false },
      axisBorder: { show: false }, axisTicks: { show: false },
    },
    yaxis: { min: 0, max: 100, tickAmount: 4, labels: { style: { colors: "#85858b", fontSize: "11px" }, formatter: (v) => v + "%" } },
    tooltip: { theme: "dark", intersect: false, x: { format: "dd MMM yyyy" }, y: { formatter: (v) => (v === null || v === undefined ? "tidak ada data" : v + "%") } },
    noData: { text: "Belum ada data", style: { color: "#85858b", fontSize: "13px" } },
  };
  if (!state.trendChart) { state.trendChart = new ApexCharts(els.trendChart, options); state.trendChart.render(); }
  else state.trendChart.updateOptions(options, true, true, false);
}

function renderPcTable() {
  const all = mergedClients();
  els.pcCount.textContent = all.length + " PC";
  if (!all.length) {
    els.pcTableBody.innerHTML = '<tr><td colspan="8"><div class="empty">Belum ada PC terdaftar.</div></td></tr>';
    return;
  }
  els.pcTableBody.innerHTML = all.map((c) => {
    const ivs = intervalsFor([c.client_id], state.days);
    const dm = CAT.computeMetrics(ivs, state.rules, { workMinutes: ((state.rules.workHours && state.rules.workHours.workMinutesPerDay) || 480) * state.days.length });
    let unrec = null;
    if (ivs.length > 0) {
      unrec = 0;
      for (const day of state.days) {
        const dayM = CAT.computeMetrics((state.timelines[c.client_id] || {})[day] || [], state.rules, { date: day });
        if (dayM.tidakTerekam !== null) unrec += dayM.tidakTerekam;
      }
    }
    const s = dm.seconds;
    return '<tr class="clickable' + (state.pc === c.client_id ? " selected" : "") + '" data-cid="' + esc(c.client_id) + '">' +
      "<td><b>" + esc(effName(c)) + "</b>" + (hasAlias(c) ? '<div class="host-sub">' + esc(c.hostname) + "</div>" : "") + "</td>" +
      "<td><b>" + fmtScore(dm.score) + "</b></td>" +
      "<td>" + fmtDur(s.kerja + s.pelatihan) + "</td>" +
      "<td>" + fmtDur(s.rapat) + "</td>" +
      "<td>" + fmtDur(s.media) + "</td>" +
      "<td>" + fmtDur(s.nonKerja) + "</td>" +
      "<td>" + fmtDur(s.idle) + "</td>" +
      "<td>" + (unrec === null ? "—" : fmtDur(unrec)) + "</td></tr>";
  }).join("");
  els.pcTableBody.querySelectorAll("tr.clickable").forEach((tr) =>
    tr.addEventListener("click", () => {
      state.pc = state.pc === tr.dataset.cid ? "semua" : tr.dataset.cid;
      els.pcSelect.value = state.pc;
      render();
    }));
}

function renderTopApps(m) {
  const entries = Object.entries(m.perApp || {})
    .map(([app, v]) => {
      let topCat = null, topSec = 0;
      for (const [k, sec] of Object.entries(v)) {
        if (k === "total") continue;
        if (sec > topSec) { topSec = sec; topCat = k; }
      }
      // Kategori dominan (durasi terbanyak) — satu aplikasi bisa punya dua
      // kategori (mis. chrome.exe: Kerja di SIPD, Non-kerja di YouTube).
      const activeSec = (v.kerja || 0) + (v.pelatihan || 0) + (v.rapat || 0) + (v.media || 0) + (v.nonKerja || 0) + (v.netral || 0) + (v["belum-dikategorikan"] || 0);
      return { app, total: v.total, activeSec, topCat, topSec };
    })
    .filter((e) => e.activeSec > 0)
    .sort((a, b) => b.activeSec - a.activeSec)
    .slice(0, 5);
  if (!entries.length) {
    els.topApps.innerHTML = '<div class="empty">Belum ada aplikasi aktif pada rentang ini.</div>';
    return;
  }
  const max = entries[0].activeSec;
  const labelOf = (key) => {
    const map = { "kerja": "Kerja", "pelatihan": "Pelatihan", "rapat": "Rapat", "media": "Media", "nonKerja": "Non-kerja", "netral": "Netral", "idle": "Tidak aktif", "belum-dikategorikan": "Belum dikategorikan" };
    return map[key] || key;
  };
  const classOf = (key) => {
    const map = { "kerja": "cat-kerja", "pelatihan": "cat-pelatihan", "rapat": "cat-rapat", "media": "cat-media", "nonKerja": "cat-non-kerja", "netral": "cat-netral", "idle": "cat-idle", "belum-dikategorikan": "cat-belum-dikategorikan" };
    return map[key] || "cat-netral";
  };
  els.topApps.innerHTML = entries.map((e) =>
    '<div class="top-app-row"><div class="ta-top"><b>' + esc(e.app) + '</b><span>' + fmtDur(e.activeSec) + ' · <span class="cat-chip ' + classOf(e.topCat) + '">' + esc(labelOf(e.topCat)) + "</span></span></div>" +
    '<div class="bar"><i style="width:' + Math.max(4, Math.round((e.activeSec / max) * 100)) + '%"></i></div></div>'
  ).join("");
}

function renderDetail(intervals, clients) {
  const hostOf = (cid) => effName(clients.find((c) => c.client_id === cid) || { client_id: cid });
  const rows = [...intervals]
    .sort((a, b) => new Date(b.start) - new Date(a.start))
    .slice(0, 100);
  els.detailSub.textContent = state.days.length === 1
    ? state.days[0] + " · " + intervals.length + " interval" + (intervals.length > 100 ? " (ditampilkan 100 terbaru)" : "")
    : state.days[0] + " s/d " + state.days[state.days.length - 1] + " · " + intervals.length + " interval" + (intervals.length > 100 ? " (ditampilkan 100 terbaru)" : "");
  els.detailCount.textContent = rows.length + " aktivitas";
  els.detailBody.innerHTML = rows.length ? rows.map((r) => {
    const cat = CAT.categorize(r, state.rules);
    return "<tr><td>" + wibTime(r.start) + "</td><td><b>" + esc(hostOf(r.client_id)) + "</b></td>" +
      "<td><b>" + esc(r.app || "—") + '</b></td><td class="title-cell">' + esc(r.title || "") + '</td><td><span class="cat-chip ' + (CAT_CLASS[cat.category] || "cat-netral") + '">' + esc(displayLabel(cat)) + "</span></td>" +
      "<td>" + fmtDur(r.dur) + "</td></tr>";
  }).join("") : '<tr><td colspan="6"><div class="empty">Belum ada interval pada rentang ini.</div></td></tr>';
}

/* ---------- inventaris & aturan (admin) ---------- */
const CAT_OPTIONS = [
  ["kerja", "Kerja"], ["non-kerja", "Non-kerja"], ["netral", "Netral"],
  ["media", "Media"], ["rapat", "Rapat"], ["pelatihan", "Pelatihan"],
  ["belum-dikategorikan", "Belum dikategorikan"],
];
const CAT_LABEL = Object.fromEntries(CAT_OPTIONS);
function fmtDateTime(iso) {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("id-ID", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}
/* H-D2: satu-satunya POST state-changing di halaman ini (POST /rules).
   Token CSRF diambil dari GET /csrf via WorkPulseCsrf (csrf.js, memori
   saja); 403 = token ditolak server → token dibuang, error status 403
   dengan pesan yang jelas. */
async function postJSON(path, body) {
  const headers = { "Content-Type": "application/json" };
  if (window.WorkPulseCsrf) {
    headers["X-CSRF-Token"] = await window.WorkPulseCsrf.ensureToken();
  }
  const r = await fetch(path, { method: "POST", headers: headers, body: JSON.stringify(body), cache: "no-store" });
  if (r.status === 401) { window.location.href = "/login"; throw new Error("401 -> /login"); }
  if (r.status === 403) {
    if (window.WorkPulseCsrf) window.WorkPulseCsrf.clear();
    const err = new Error(window.WorkPulseCsrf
      ? window.WorkPulseCsrf.forbiddenMessage()
      : "Token keamanan (CSRF) tidak valid — silakan login ulang.");
    err.status = 403;
    throw err;
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data && data.error) || (path + " -> " + r.status));
  return data;
}
function setAdminStatus(msg, isErr) {
  els.adminStatus.hidden = !msg;
  els.adminStatus.textContent = msg || "";
  els.adminStatus.classList.toggle("err", !!isErr);
}
/* Simpan satu perubahan aturan, lalu ambil ulang /rules dan hitung ulang
   tampilan (kategori dihitung saat tampil, jadi perubahan langsung berlaku). */
async function saveRule(action, kind, pattern, category) {
  setAdminStatus("Menyimpan…");
  try {
    const body = { action, kind, pattern };
    if (category) body.category = category;
    const updated = await postJSON("/rules", body);
    state.rules = updated;
    setAdminStatus(action === "delete"
      ? "Aturan " + kind + " \"" + pattern + "\" dihapus."
      : "Tersimpan: " + kind + " \"" + pattern + "\" → " + (CAT_LABEL[category] || category) + ".");
    render();
  } catch (e) {
    // 403 = token CSRF ditolak server: tampilkan pesan yang jelas, lalu
    // arahkan ke login (diberi 2 detik supaya pesannya terbaca).
    if (e && e.status === 403) {
      setAdminStatus(e.message, true);
      setTimeout(() => { window.location.href = "/login"; }, 2000);
      return;
    }
    setAdminStatus("Gagal menyimpan: " + e.message, true);
  }
}
function renderAdmin() {
  if (!state.rules || !state.inventory) {
    els.inventoryCount.textContent = "0 aplikasi";
    els.inventoryBody.innerHTML = '<tr><td colspan="5"><div class="empty">' +
      (!state.rules ? "Aturan belum dimuat." : "Daftar aplikasi belum tersedia — server belum mencatat aktivitas apa pun, atau gagal memuat data.") +
      "</div></td></tr>";
    els.domainList.innerHTML = '<div class="empty">Aturan domain belum dimuat.</div>';
    els.titleList.innerHTML = '<div class="empty">Aturan judul belum dimuat.</div>';
    return;
  }
  const appRuleOf = {};
  for (const r of (state.rules.appRules || [])) appRuleOf[String(r.app).toLowerCase()] = r.category;
  const all = state.inventory.all || [];
  els.inventoryCount.textContent = all.length + " aplikasi";
  els.inventoryBody.innerHTML = all.length ? all.map((a) => {
    const cur = appRuleOf[String(a.app).toLowerCase()] || "belum-dikategorikan";
    const titles = (a.sample_titles || []).slice(0, 2).map((t) => esc(t)).join("<br>");
    return "<tr><td><b>" + esc(a.app) + "</b><br><span style='font-size:12px'>" + (a.client_count || 1) + " PC</span></td>" +
      '<td><div class="inv-titles">' + (titles || "—") + "</div></td>" +
      "<td>" + (a.intervals || 0) + "</td>" +
      "<td>" + fmtDateTime(a.last_seen) + "</td>" +
      '<td><select class="cat-select" data-app="' + esc(a.app) + '">' +
      CAT_OPTIONS.map(([v, label]) => '<option value="' + v + '"' + (v === cur ? " selected" : "") + ">" + label + "</option>").join("") +
      "</select></td></tr>";
  }).join("") : '<tr><td colspan="5"><div class="empty">Belum ada aplikasi yang tercatat.</div></td></tr>';
  els.inventoryBody.querySelectorAll("select.cat-select").forEach((sel) =>
    sel.addEventListener("change", () => {
      const app = sel.dataset.app;
      if (sel.value === "belum-dikategorikan") saveRule("delete", "app", app);
      else saveRule("upsert", "app", app, sel.value);
    }));

  // Daftar domain + hapus.
  const domains = state.rules.domainRules || [];
  els.domainList.innerHTML = domains.length ? domains.map((r) =>
    '<div class="rule-row"><b>' + esc(r.domain) + '</b><span class="cat-chip ' +
    ({ "kerja": "cat-kerja", "non-kerja": "cat-non-kerja", "netral": "cat-netral", "media": "cat-media", "rapat": "cat-rapat", "pelatihan": "cat-pelatihan" }[r.category] || "cat-netral") +
    '">' + esc(CAT_LABEL[r.category] || r.category) + '</span><span class="spacer"></span>' +
    '<button class="rule-del" data-kind="domain" data-pattern="' + esc(r.domain) + '">Hapus</button></div>'
  ).join("") : '<div class="empty">Belum ada aturan domain.</div>';
  els.domainList.querySelectorAll("button.rule-del").forEach((btn) =>
    btn.addEventListener("click", () => saveRule("delete", btn.dataset.kind, btn.dataset.pattern)));

  // Daftar aturan judul (hanya tampil + hapus; penambahan pola judul baru
  // sengaja tidak disediakan di UI — pola judul hanya untuk yang khas).
  const titles = state.rules.titleRules || [];
  els.titleList.innerHTML = titles.length ? titles.map((r) =>
    '<div class="rule-row"><b>judul mengandung “' + esc(r.contains) + '”</b><span class="cat-chip ' +
    ({ "kerja": "cat-kerja", "non-kerja": "cat-non-kerja" }[r.category] || "cat-netral") +
    '">' + esc(CAT_LABEL[r.category] || r.category) + '</span><span class="spacer"></span>' +
    '<button class="rule-del" data-kind="title" data-pattern="' + esc(r.contains) + '">Hapus</button></div>'
  ).join("") : '<div class="empty">Belum ada aturan judul.</div>';
  els.titleList.querySelectorAll("button.rule-del").forEach((btn) =>
    btn.addEventListener("click", () => saveRule("delete", btn.dataset.kind, btn.dataset.pattern)));
}

/* ---------- wiring ---------- */
const sidebarEl = document.querySelector(".sidebar");
const backdropEl = $("backdrop");
function closeDrawer() { sidebarEl.classList.remove("open"); backdropEl.classList.remove("show"); }
$("menuBtn").addEventListener("click", () => {
  const open = !sidebarEl.classList.contains("open");
  sidebarEl.classList.toggle("open", open);
  backdropEl.classList.toggle("show", open);
});
backdropEl.addEventListener("click", closeDrawer);
document.querySelectorAll("[data-nav]").forEach((a) => a.addEventListener("click", (e) => {
  if (a.classList.contains("disabled")) { e.preventDefault(); return; }
  closeDrawer();
}));
function setRange(range) {
  state.range = range;
  [els.rangeHari, els.rangeMinggu, els.rangeBulan].forEach((b) => b.classList.toggle("active", b.dataset.range === range));
  load();
}
els.rangeHari.addEventListener("click", () => setRange("hari"));
els.rangeMinggu.addEventListener("click", () => setRange("minggu"));
els.rangeBulan.addEventListener("click", () => setRange("bulan"));
els.dateInput.addEventListener("change", load);
els.pcSelect.addEventListener("change", () => { state.pc = els.pcSelect.value; render(); });
/* H-D2: tombol Keluar — POST /logout dengan header CSRF, lalu ke /login. */
const btnLogout = $("btnLogout");
if (btnLogout && window.WorkPulseCsrf) btnLogout.addEventListener("click", () => window.WorkPulseCsrf.logout());
els.domainAddBtn.addEventListener("click", () => {
  let domain = els.domainInput.value.trim().toLowerCase();
  // Normalisasi: buang skema dan path bila ikut tertempel.
  domain = domain.replace(/^https?:\/\//, "").split("/")[0].trim();
  if (!domain || domain.includes(" ") || !domain.includes(".")) {
    setAdminStatus("Domain tidak valid — contoh yang benar: tokopedia.com", true);
    return;
  }
  els.domainInput.value = "";
  saveRule("upsert", "domain", domain, els.domainCategory.value);
});

els.dateInput.value = wibDate();
load();
