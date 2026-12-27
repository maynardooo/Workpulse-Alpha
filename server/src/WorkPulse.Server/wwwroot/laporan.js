/* WorkPulse — halaman Laporan Produktivitas (Fase 1).
   Data: GET /rules + GET /clients + GET /clients/discovered +
   GET /clients/{id}/timeline?date=YYYY-MM-DD (per hari dalam rentang).
   Kategori + skor dihitung di sini oleh WorkPulseCategory (category.js)
   dari rules.json — TIDAK pernah ditebak, TIDAK pernah disimpan.
   Kontrak login (subagent lain): respons 401 -> redirect ke /login.
   Media/Rapat: tampil 0 sampai flag media/rapat tersedia (Fase 2/3) —
   JANGAN pura-pura ada.
   Sangihe Contour: token warna dibaca dari CSS variables styles.css
   (cssVar di bawah, fallback nilai token DESIGN); tanpa CDN, tanpa mock.
   Polling 2 detik: load({full:false}) hanya mengambil ulang timeline
   periode berjalan + /health; timeline periode sebelumnya (untuk kolom
   "Perubahan") diambil ulang hanya saat rentang/tanggal berubah.
   Rumus skor (sama dengan Dashboard, category.js computeMetrics):
   skor = min(100, round((kerja + rapat + pelatihan) / detikJamKerja * 100));
   detikJamKerja = workMinutesPerDay x jumlah hari x jumlah PC terpilih;
   skor null ("—") bila tidak ada interval sama sekali. */
"use strict";

const TZ = "Asia/Jakarta";
const CAT = window.WorkPulseCategory;
const $ = (id) => document.getElementById(id);
const els = {
  dateInput: $("dateInput"), dateError: $("dateError"), pcSelect: $("pcSelect"),
  rangeHari: $("rangeHari"), rangeMinggu: $("rangeMinggu"), rangeBulan: $("rangeBulan"),
  rulesLine: $("rulesLine"), statusLine: $("statusLine"),
  scoreValue: $("scoreValue"), scoreBarFill: $("scoreBarFill"), scoreNote: $("scoreNote"),
  statKerja: $("statKerja"), statKerjaSub: $("statKerjaSub"),
  statRapat: $("statRapat"), statMedia: $("statMedia"),
  cardRapat: $("cardRapat"), cardMedia: $("cardMedia"),
  statNonKerja: $("statNonKerja"), statNonKerjaSub: $("statNonKerjaSub"),
  statIdle: $("statIdle"),
  statTidakTerekam: $("statTidakTerekam"),
  statHariTersibuk: $("statHariTersibuk"), statHariTersibukSub: $("statHariTersibukSub"),
  hourlyChart: $("hourlyChart"), hourlySub: $("hourlySub"), hourlyNote: $("hourlyNote"),
  hourlyAltBody: $("hourlyAltBody"),
  trendChart: $("trendChart"), trendEmpty: $("trendEmpty"),
  trendNote: $("trendNote"), trendAltBody: $("trendAltBody"),
  pcTableBody: $("pcTableBody"), pcCount: $("pcCount"),
  topApps: $("topApps"), detailBody: $("detailBody"),
  detailSub: $("detailSub"), detailCount: $("detailCount"),
  adminStatus: $("adminStatus"), inventoryBody: $("inventoryBody"), inventoryCount: $("inventoryCount"),
  domainList: $("domainList"), domainInput: $("domainInput"), domainCategory: $("domainCategory"),
  domainAddBtn: $("domainAddBtn"), titleList: $("titleList"),
  healthPill: $("healthPill"), footUpdated: $("footUpdated"),
  liveBadge: $("liveBadge"), btnRetry: $("btnRetry"),
  btnCsv: $("btnCsv"), btnPrint: $("btnPrint"),
};

let state = {
  rules: null, clients: [], discovered: [], inventory: null,
  range: "hari", date: "", pc: "semua",
  days: [], prevDays: [], timelines: {}, prevTimelines: {},
  hourlyChart: null, trendChart: null,
  renaming: null, loading: false, loadError: null, loadedOnce: false,
  lastPollOk: null, lastUpdatedAt: null,
};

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
/* Pemilih tanggal KUSTOM DD/MM/YYYY (item 2 fix5-B) — sama seperti
   Dashboard (app.js): kontrol tanggal bawaan browser menampilkan
   MM/DD/YYYY di locale en-US Dell. Nilai API tetap ISO
   (?date=YYYY-MM-DD, wibDate() tidak berubah). parseDateID:
   "DD/MM/YYYY" -> "YYYY-MM-DD" atau null bila tidak valid (tanggal
   kalender sungguhan: 31/02 ditolak, kabisat dihitung). Tanggal tidak
   valid TIDAK PERNAH diam-diam diganti tanggal lain: commitDateInput()
   menampilkan error dan tanggal yang sedang dimuat (state.date) tetap
   berlaku. */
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
   itu (full, supaya kolom "Perubahan" ikut diperbarui); tidak valid ->
   error yang jelas, teks salah dibiarkan, tanggal lama tetap dimuat.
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
/* Baca token warna dari CSS variables styles.css (yang di-re-token
   subagen Dashboard ke Sangihe). Fallback = nilai token DESIGN — hanya
   dipakai bila variabel belum tersedia; bukan warna baru. */
function cssVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (v) return v;
  } catch (e) { /* pakai fallback */ }
  return fallback;
}
/* Palet seri chart kategorikal DESIGN §2, urutan chart-1..8 tetap. */
function chartPalette() {
  return [
    cssVar("--chart-1", "#e07b2a"), cssVar("--chart-2", "#2c8c66"),
    cssVar("--chart-3", "#d9a514"), cssVar("--chart-4", "#2c84e0"),
    cssVar("--chart-5", "#7c44a6"), cssVar("--chart-6", "#cd4239"),
    cssVar("--chart-7", "#1078a3"), cssVar("--chart-8", "#b3a284"),
  ];
}
function chartTheme() {
  return {
    grid: cssVar("--hairline", "#3d3226"),
    label: cssVar("--ink-subtle", "#b3a284"),
    tooltipBg: cssVar("--surface-3", "#33281f"),
    tooltipBorder: cssVar("--hairline-strong", "#57493a"),
  };
}
/* Geser tanggal YYYY-MM-DD sejauh n hari (n negatif = mundur), WIB. */
function shiftDays(dateStr, n) {
  const d = new Date(dateStr + "T12:00:00+07:00");
  d.setDate(d.getDate() + n);
  return wibDate(d);
}
/* Periode sebelumnya: panjang SAMA dengan periode berjalan, tepat
   sebelumnya (untuk "7 hari": 7 hari berjalan vs 7 hari sebelumnya). */
function prevDaysFor(days) {
  const n = days.length;
  if (!n) return [];
  const start = days[0];
  const out = [];
  for (let i = n; i >= 1; i--) out.push(shiftDays(start, -i));
  return out;
}
/* Perubahan skor (poin persentase): skor berjalan − skor periode lalu.
   null bila salah satu skor null (tidak ada interval) — tampil "—",
   bukan 0 dan bukan tebakan. Murni; bisa diuji dengan node. */
function computeChange(currScore, prevScore) {
  if (currScore === null || currScore === undefined || prevScore === null || prevScore === undefined) return null;
  return currScore - prevScore;
}
function formatChange(delta) {
  if (delta === null || delta === undefined) return '<span class="chg-flat">—</span>';
  if (delta > 0) return '<span class="chg-up">▲ ' + delta + "%</span>";
  if (delta < 0) return '<span class="chg-down">▼ ' + Math.abs(delta) + "%</span>";
  return '<span class="chg-flat">— 0%</span>';
}
function fmtClock(date) {
  return new Intl.DateTimeFormat("id-ID", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date);
}
function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
/* Bentuk berbeda per status PC (DESIGN §2: warna tidak berdiri sendiri).
   Bentuk dipakai bersama label teks, bukan sebagai pengganti teks. */
const STATUS_SHAPE = {
  active: "●", idle: "◐", locked: "■", sleep: "◆",
  shutdown: "✕", off: "○", boot: "△",
};
const STATUS_LABEL = {
  active: "Aktif", idle: "Idle", locked: "Terkunci", sleep: "Tidur",
  shutdown: "Shutdown", off: "Tidak melapor", boot: "Boot/Login",
};
const STATUS_CLASS = {
  active: "chg-up", idle: "chg-flat", locked: "chg-flat", sleep: "chg-flat",
  shutdown: "chg-down", off: "chg-flat", boot: "chg-flat",
};
/* Status PC dari interval terakhirnya: state interval terakhir (atau
   "off" bila tidak ada interval pada rentang ini). */
function pcStatusOf(intervals) {
  if (!intervals || !intervals.length) return "off";
  const last = [...intervals].sort((a, b) => new Date(a.end || a.start) - new Date(b.end || b.start)).pop();
  // State bisa angka (0–5, dari /timeline) atau string ("active_app", dst).
  const strState = { "active_app": 2, "active": 2, "desktop_idle": 1, "idle": 1, "locked": 3, "sleep_hibernate": 4, "sleep": 4, "shutdown": 5, "boot_login_screen": 0, "boot": 0 };
  const st = typeof last.state === "string" ? (strState[last.state.trim().toLowerCase()] ?? NaN) : Number(last.state);
  if (st === 2) return "active";
  if (st === 1) return "idle";
  if (st === 3) return "locked";
  if (st === 4) return "sleep";
  if (st === 5) return "shutdown";
  if (st === 0) return "boot";
  return "off";
}
function lastSeenOf(intervals) {
  if (!intervals || !intervals.length) return null;
  let latest = null;
  for (const r of intervals) {
    const t = new Date(r.end || r.start).getTime();
    if (!isNaN(t) && (latest === null || t > latest)) latest = t;
  }
  return latest === null ? null : new Date(latest);
}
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
  // bulan: 30 hari terakhir berakhir pada tanggal yang dipilih
  // (label segmen prototipe: "30 hari").
  for (let i = 29; i >= 0; i--) {
    const d = new Date(base); d.setDate(d.getDate() - i);
    const s = wibDate(d);
    if (s <= today) days.push(s);
  }
  return days;
}

/* ---------- load ---------- */
/* full=true (awal / ganti rentang / ganti tanggal / sesudah simpan aturan):
   ambil juga timeline periode sebelumnya untuk kolom "Perubahan".
   full=false (polling 2 detik): hanya periode berjalan + /health, supaya
   polling ringan; "Perubahan" memakai prevTimelines yang sudah ada.
   Gagal polling TIDAK menghapus data lama: tampilkan peringatan kuning
   (liveBadge) + tombol coba lagi, data terakhir tetap terlihat sebagai
   data basi, bukan layar kosong. */
async function load(opts) {
  const full = !opts || opts.full !== false;
  if (state.loading) return;
  // Saat rename sedang diketik, polling tidak boleh membangun ulang tabel.
  if (state.renaming && !full) return;
  state.loading = true;
  // Nilai API tetap ISO: pemilih tanggal kustom menampilkan DD/MM/YYYY,
  // parseDateID mengubahnya ke ISO; bila tidak valid, tanggal yang sedang
  // dimuat (state.date) tetap dipakai — bukan tanggal lain.
  const date = parseDateID(els.dateInput.value) || state.date || wibDate();
  state.date = date;
  state.days = daysInRange(state.range, date);
  state.prevDays = prevDaysFor(state.days);
  // H-D2: ambil token CSRF sedini mungkin (bila 401 → alur login seperti
  // biasa, diurus fetchToken; gagal jaringan dibiarkan — POST nanti
  // mencoba mengambilnya lagi).
  if (window.WorkPulseCsrf) window.WorkPulseCsrf.ensureToken().catch(() => {});
  if (!state.loadedOnce) setStatus("Memuat…");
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
    if (full) {
      const prevTimelines = {};
      await Promise.all(clients.map(async (c) => {
        prevTimelines[c.client_id] = {};
        await Promise.all(state.prevDays.map(async (day) => {
          try { prevTimelines[c.client_id][day] = await getJSON("/clients/" + encodeURIComponent(c.client_id) + "/timeline?date=" + day); }
          catch (e) { prevTimelines[c.client_id][day] = []; }
        }));
      }));
      state.prevTimelines = prevTimelines;
    }
    state.loadError = null;
    state.loadedOnce = true;
    state.lastPollOk = true;
    state.lastUpdatedAt = new Date();
    setStatus("");
    els.btnRetry.hidden = true;
  } catch (e) {
    setHealth(false);
    state.loadError = e;
    state.lastPollOk = false;
    // Data lama dipertahankan (bila sudah pernah dimuat): polling gagal
    // = peringatan kuning, bukan layar kosong.
    setStatus("Server tidak terjangkau atau aturan belum tersedia (" + e.message + "). " +
      (state.loadedOnce ? "Menampilkan data terakhir — mungkin basi." : "Halaman ini tidak menampilkan data contoh — skor produktivitas tidak boleh ditebak."), true);
    els.btnRetry.hidden = false;
    if (!state.rules) { state.timelines = {}; if (full) state.prevTimelines = {}; }
  } finally {
    state.loading = false;
  }
  setLiveBadge();
  fillPcSelect();
  render();
  els.footUpdated.textContent = "diperbarui " + fmtClock(state.lastUpdatedAt || new Date()) + " WIB";
}
/* Satu titik live saja: titik ::before di CSS (laporan.html); teks tanpa
   karakter "●". Class "on" = titik hijau (polling berhasil),
   "warn" = titik kuning (polling gagal, DESIGN.md §7 butir 5).
   Sebelum poll pertama selesai (lastPollOk null): "Memuat…" tanpa warna. */
function setLiveBadge() {
  if (!els.liveBadge) return;
  if (state.lastPollOk === false) {
    els.liveBadge.textContent = "Polling gagal" + (state.lastUpdatedAt ? " · data terakhir " + fmtClock(state.lastUpdatedAt) : "") + " — mungkin basi";
    els.liveBadge.classList.add("warn");
    els.liveBadge.classList.remove("on");
    return;
  }
  els.liveBadge.classList.remove("warn");
  if (state.lastPollOk === true) {
    els.liveBadge.classList.add("on");
    els.liveBadge.textContent = state.lastUpdatedAt
      ? "Live · " + fmtClock(state.lastUpdatedAt) + " WIB"
      : "Live";
  } else {
    els.liveBadge.classList.remove("on");
    els.liveBadge.textContent = "Memuat…";
  }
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
function intervalsFor(clientIds, days, timelines) {
  const src = timelines || state.timelines;
  const out = [];
  for (const cid of clientIds) {
    for (const day of days) {
      for (const r of ((src[cid] || {})[day] || [])) out.push({ ...r, client_id: cid, day });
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
      esc(fmtDateID(state.rules.effectiveDate)) + "</b> · Jam kerja <b>" +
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
    ["statKerja", "statRapat", "statMedia", "statNonKerja", "statIdle", "statTidakTerekam", "statHariTersibuk"].forEach((id) => { els[id].textContent = "—"; });
    els.statHariTersibukSub.textContent = "—";
    // Tanpa aturan, Rapat/Media tidak bisa dihitung → sembunyikan keduanya.
    els.cardRapat.style.display = "none";
    els.cardMedia.style.display = "none";
    // Error (bukan kosong): sebutkan apa yang gagal + tombol coba lagi.
    els.pcTableBody.innerHTML = '<tr><td colspan="9"><div class="empty">' +
      (state.loadError
        ? "Gagal memuat data laporan: " + esc(state.loadError.message || state.loadError) + '. Tekan "Coba lagi" di atas.'
        : "Tidak ada data — server atau aturan belum tersedia.") +
      '</div></td></tr>';
    els.detailBody.innerHTML = '<tr><td colspan="6"><div class="empty">Tidak ada data.</div></td></tr>';
    els.topApps.innerHTML = '<div class="empty">' +
      (state.loadError ? "Gagal memuat aplikasi teratas: " + esc(state.loadError.message || state.loadError) + '. <button class="btn-retry" type="button" data-retry="1">Coba lagi</button>' : "Tidak ada data.") +
      "</div>";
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
  // Perubahan skor keseluruhan vs periode sebelumnya (panjang sama).
  let overallDelta = null;
  if (m.score !== null && state.prevDays.length) {
    const prevIvs = intervalsFor(cids, state.prevDays, state.prevTimelines);
    const prevM = CAT.computeMetrics(prevIvs, state.rules, { workMinutes: perDayMinutes * state.prevDays.length * cids.length });
    overallDelta = computeChange(m.score, prevM.score);
  }
  const deltaText = overallDelta === null ? ""
    : overallDelta > 0 ? "▲ " + overallDelta + "% dari periode sebelumnya · "
    : overallDelta < 0 ? "▼ " + Math.abs(overallDelta) + "% dari periode sebelumnya · "
    : "— 0% dari periode sebelumnya · ";
  // Waktu produktif 0 -> teks keadaan kosong, bukan "0 dtk kerja".
  const kerjaSec = s.kerja + s.pelatihan;
  const prodSec = kerjaSec + s.rapat;
  const prodText = prodSec > 0
    ? fmtDur(kerjaSec) + " kerja + " + fmtDur(s.rapat) + " rapat"
    : "belum ada waktu produktif tercatat";
  els.scoreNote.textContent = m.intervals === 0
    ? "Tidak ada interval pada rentang ini — skor tidak dihitung (bukan 0%)."
    : deltaText + "dari " + fmtDur(m.totalTerekam) + " tercatat · " + prodText +
      " dari " + fmtDur(m.workSeconds) + " jam kerja (" + state.days.length + " hari)";
  // Kartu Kerja: nilai besar tetap angka bila ada waktu kerja; bila tidak
  // ada waktu produktif sama sekali, nilai "—" + teks kosong di sub-baris
  // (pola keadaan kosong yang sama dengan kartu lain: "—" + penjelasan).
  // Bila rapat > 0 tapi kerja 0, nilai "0 dtk" tetap jujur — ada waktu
  // produktif, hanya bukan di kartu Kerja.
  els.statKerja.textContent = (kerjaSec === 0 && prodSec === 0) ? "—" : fmtDur(kerjaSec);
  els.statKerjaSub.textContent = (kerjaSec === 0 && prodSec === 0) ? "belum ada waktu produktif tercatat"
    : s.pelatihan ? "termasuk pelatihan " + fmtDur(s.pelatihan) : "tidak ada pelatihan";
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

  // Hari tersibuk: hari dengan detik kerja+rapat+pelatihan terbesar
  // pada rentang ini (PC terpilih). Bukan tebakan — dari interval yang ada.
  let busiest = null;
  for (const day of state.days) {
    const dayM = CAT.computeMetrics(intervalsFor(cids, [day]), state.rules, { workMinutes: perDayMinutes * cids.length });
    const activeSec = dayM.seconds.kerja + dayM.seconds.rapat + dayM.seconds.pelatihan;
    if (dayM.intervals > 0 && (!busiest || activeSec > busiest.sec)) busiest = { day, sec: activeSec };
  }
  if (busiest) {
    els.statHariTersibuk.textContent = new Intl.DateTimeFormat("id-ID", { timeZone: TZ, weekday: "long" }).format(new Date(busiest.day + "T12:00:00+07:00"));
    els.statHariTersibukSub.textContent = fmtDateID(busiest.day) + " · " + (busiest.sec > 0 ? fmtDur(busiest.sec) + " kerja" : "belum ada waktu produktif tercatat");
  } else {
    els.statHariTersibuk.textContent = "—";
    els.statHariTersibukSub.textContent = "belum ada interval pada rentang ini";
  }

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
    els.hourlyChart.innerHTML = '<div class="empty">Grafik tidak dapat dimuat — apexcharts.min.js tidak ditemukan. <button class="btn-retry" type="button" data-retry="1">Coba lagi</button></div>';
    return;
  }
  // Padanan tabel/teks untuk chart (DESIGN §6): menit per kategori per jam.
  const minsOf = (key) => hours.map((h) => Math.round(((m.perHour[h] && m.perHour[h][key]) || 0) / 60 * 10) / 10);
  const altKeys = ["kerja", "rapat", "media", "nonKerja", "netral", "idle", "terkunci", "belum-dikategorikan"];
  els.hourlyAltBody.innerHTML = hours.map((h, i) =>
    "<tr><td><b>" + String(h).padStart(2, "0") + ":00</b></td>" +
    altKeys.map((k) => "<td>" + (k === "kerja" ? minsOf("kerja")[i] + minsOf("pelatihan")[i] : minsOf(k)[i]) + "</td>").join("") + "</tr>"
  ).join("");
  const theme = chartTheme();
  const options = {
    chart: { type: "bar", height: 280, stacked: true, background: "transparent", toolbar: { show: false }, fontFamily: "inherit", animations: { enabled: false } },
    theme: { mode: "dark" },
    colors: chartPalette(),
    series,
    plotOptions: { bar: { horizontal: false, columnWidth: "62%" } },
    dataLabels: { enabled: false },
    legend: { show: false },
    grid: { borderColor: theme.grid, strokeDashArray: 4, padding: { top: 4, right: 10, bottom: 0, left: 6 } },
    xaxis: { categories: hours.map((h) => String(h).padStart(2, "0")), labels: { style: { colors: theme.label, fontSize: "11px" } }, axisBorder: { show: false }, axisTicks: { show: false } },
    yaxis: { min: 0, labels: { style: { colors: theme.label, fontSize: "11px" }, formatter: (v) => String(Math.round(v)) }, title: { text: "menit", style: { color: theme.label, fontSize: "11px" } } },
    tooltip: { theme: "dark", shared: true, intersect: false, y: { formatter: (v) => Math.round(v) + " menit" } },
    noData: { text: "Belum ada data pada rentang ini", style: { color: theme.label, fontSize: "13px" } },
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
    els.trendNote.textContent = "";
    return;
  }
  els.trendChart.hidden = false;
  els.trendEmpty.hidden = true;
  // Padanan tabel/teks untuk chart (DESIGN §6) + ringkasan tren.
  els.trendAltBody.innerHTML = points.map((p, i) =>
    "<tr><td><b>" + esc(fmtDateID(days[i])) + "</b></td><td>" + (p.y === null ? "—" : p.y + "%") + "</td></tr>"
  ).join("");
  const filledSorted = filled.slice().sort((a, b) => a.y - b.y);
  els.trendNote.textContent = "Skor tertinggi " + filledSorted[filledSorted.length - 1].y + "% pada " +
    fmtDateWib(new Date(filledSorted[filledSorted.length - 1].x)) +
    " · terendah " + filledSorted[0].y + "% pada " +
    fmtDateWib(new Date(filledSorted[0].x)) + ".";
  els.trendNote.style.display = "block";
  if (typeof ApexCharts === "undefined") {
    els.trendChart.innerHTML = '<div class="empty">Grafik tidak dapat dimuat — apexcharts.min.js tidak ditemukan. <button class="btn-retry" type="button" data-retry="1">Coba lagi</button></div>';
    return;
  }
  const theme = chartTheme();
  const options = {
    chart: { type: "line", height: 280, background: "transparent", toolbar: { show: false }, fontFamily: "inherit", animations: { enabled: false } },
    theme: { mode: "dark" },
    colors: [chartPalette()[0]],
    series: [{ name: "Skor", data: points }],
    stroke: { curve: "smooth", width: 2.5 },
    markers: { size: 4, hover: { size: 6 } },
    dataLabels: { enabled: false },
    grid: { borderColor: theme.grid, strokeDashArray: 4, padding: { top: 4, right: 10, bottom: 0, left: 6 } },
    xaxis: {
      type: "datetime",
      /* Sumbu + tooltip tanggal DD/MM (item 6 Ziko): "27/12", bukan "27 Dec". */
      labels: { style: { colors: theme.label, fontSize: "11px" }, datetimeFormatter: { day: "dd/MM" }, datetimeUTC: false },
      axisBorder: { show: false }, axisTicks: { show: false },
    },
    yaxis: { min: 0, max: 100, tickAmount: 4, labels: { style: { colors: theme.label, fontSize: "11px" }, formatter: (v) => v + "%" } },
    tooltip: { theme: "dark", intersect: false, x: { format: "dd/MM/yyyy" }, y: { formatter: (v) => (v === null || v === undefined ? "tidak ada data" : v + "%") } },
    noData: { text: "Belum ada data", style: { color: theme.label, fontSize: "13px" } },
  };
  if (!state.trendChart) { state.trendChart = new ApexCharts(els.trendChart, options); state.trendChart.render(); }
  else state.trendChart.updateOptions(options, true, true, false);
}

/* Satu sumber baris per-PC untuk tabel + CSV: skor berjalan, skor
   periode sebelumnya (panjang sama), delta, detik per kategori,
   status + terakhir melapor. */
function computePcRows() {
  const all = mergedClients();
  const perDayMinutes = ((state.rules.workHours && state.rules.workHours.workMinutesPerDay) || 480);
  return all.map((c) => {
    const ivs = intervalsFor([c.client_id], state.days);
    const dm = CAT.computeMetrics(ivs, state.rules, { workMinutes: perDayMinutes * state.days.length });
    const prevIvs = intervalsFor([c.client_id], state.prevDays, state.prevTimelines);
    const prevM = CAT.computeMetrics(prevIvs, state.rules, { workMinutes: perDayMinutes * state.prevDays.length });
    const delta = computeChange(dm.score, prevM.score);
    let unrec = null;
    if (ivs.length > 0) {
      unrec = 0;
      for (const day of state.days) {
        const dayM = CAT.computeMetrics((state.timelines[c.client_id] || {})[day] || [], state.rules, { date: day });
        if (dayM.tidakTerekam !== null) unrec += dayM.tidakTerekam;
      }
    }
    return {
      client: c, score: dm.score, prevScore: prevM.score, delta,
      seconds: dm.seconds, unrec, hasData: ivs.length > 0,
      status: pcStatusOf(ivs), lastSeen: lastSeenOf(ivs),
    };
  });
}

function renderPcTable() {
  const rows = computePcRows();
  els.pcCount.textContent = rows.length + " PC";
  if (!rows.length) {
    els.pcTableBody.innerHTML = '<tr><td colspan="9"><div class="empty">Belum ada PC terdaftar.</div></td></tr>';
    return;
  }
  els.pcTableBody.innerHTML = rows.map((r) => {
    const c = r.client;
    const s = r.seconds;
    const status = r.status;
    // Baris status/basi (DESIGN §7 butir 4): "terakhir melapor HH:MM:SS"
    // abu bila PC diam; PC tanpa interval = "tidak melapor".
    const statusLine = r.hasData
      ? '<div class="pc-status' + (status === "off" ? " stale" : "") + '"><span class="st-shape ' + STATUS_CLASS[status] + '" aria-hidden="true">' + STATUS_SHAPE[status] + '</span><span>' + esc(STATUS_LABEL[status]) + (r.lastSeen ? " · terakhir melapor " + fmtClock(r.lastSeen) + " WIB" : "") + "</span></div>"
      : '<div class="pc-status stale"><span class="st-shape st-off" aria-hidden="true">○</span><span>Tidak melapor pada rentang ini</span></div>';
    const nameCell = state.renaming === c.client_id
      ? '<input class="rename-input" type="text" value="' + esc((c.display_name && c.display_name.trim() !== "") ? c.display_name : (c.hostname || "")) + '" maxlength="64" title="Nama tampilan (kosongkan untuk kembali ke hostname)">' +
        '<div class="rename-actions"><button class="rename-save" type="button">Simpan</button>' +
        '<button class="rename-cancel" type="button">Batal</button></div>' +
        '<div class="rename-err" hidden></div>'
      : "<b>" + esc(effName(c)) + '</b> <button class="rename-btn" type="button" data-cid="' + esc(c.client_id) + '" title="Ganti nama PC" aria-label="Ganti nama ' + esc(effName(c)) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg></button>' +
        (hasAlias(c) ? '<div class="host-sub">' + esc(c.hostname) + "</div>" : "") + statusLine;
    // Skor: bar + angka % tertulis (bukan hanya lebar bar).
    const scoreCell = r.hasData
      ? '<div class="pc-score"><div class="bar"><i style="width:' + (r.score === null ? 0 : Math.min(100, r.score)) + '%"></i></div><span class="pct-num">' + fmtScore(r.score) + "</span></div>"
      : '<span class="pill">Periksa agent</span>';
    return '<tr class="clickable' + (state.pc === c.client_id ? " selected" : "") + '" data-cid="' + esc(c.client_id) + '">' +
      "<td>" + nameCell + "</td>" +
      "<td>" + scoreCell + "</td>" +
      "<td>" + formatChange(r.delta) + "</td>" +
      "<td>" + fmtDur(s.kerja + s.pelatihan) + "</td>" +
      "<td>" + fmtDur(s.rapat) + "</td>" +
      "<td>" + fmtDur(s.media) + "</td>" +
      "<td>" + fmtDur(s.nonKerja) + "</td>" +
      "<td>" + fmtDur(s.idle) + "</td>" +
      "<td>" + (r.unrec === null ? "—" : fmtDur(r.unrec)) + "</td></tr>";
  }).join("");
  els.pcTableBody.querySelectorAll("tr.clickable").forEach((tr) =>
    tr.addEventListener("click", () => {
      if (state.renaming) return;
      state.pc = state.pc === tr.dataset.cid ? "semua" : tr.dataset.cid;
      els.pcSelect.value = state.pc;
      render();
    }));
  wireRenameControls();
}

/* ---------- ganti nama client (alias) ---------- */
/* Sama seperti Dashboard (app.js): alias HANYA nama tampilan
   (POST /clients/{id}/rename + CSRF via postJSON); string kosong =
   hapus alias. Tabel TIDAK dibangun ulang selama mengedit. */
function wireRenameControls() {
  els.pcTableBody.querySelectorAll(".rename-btn").forEach((btn) =>
    btn.addEventListener("click", (e) => { e.stopPropagation(); state.renaming = btn.dataset.cid; render(); }));
  const input = els.pcTableBody.querySelector(".rename-input");
  if (!input) return;
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveRename(state.renaming); }
    else if (e.key === "Escape") { e.preventDefault(); state.renaming = null; render(); }
  });
  els.pcTableBody.querySelectorAll(".rename-save").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); saveRename(state.renaming); }));
  els.pcTableBody.querySelectorAll(".rename-cancel").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); state.renaming = null; render(); }));
  if (typeof input.focus === "function") input.focus();
  if (typeof input.select === "function") input.select();
}
function renameError(msg) {
  const el = els.pcTableBody.querySelector(".rename-err");
  if (el) { el.textContent = msg; el.hidden = !msg; }
}
async function saveRename(cid) {
  if (!cid) return;
  const input = els.pcTableBody.querySelector(".rename-input");
  if (!input) { state.renaming = null; render(); return; }
  const c = mergedClients().find((x) => x.client_id === cid);
  const value = input.value.trim();
  const currentAlias = (c && c.display_name && c.display_name.trim() !== "") ? c.display_name.trim() : null;
  if (value === (currentAlias || (c ? (c.hostname || "") : ""))) { state.renaming = null; render(); return; }
  if (value.length > 64) { renameError("Nama tampilan maksimal 64 karakter."); return; }
  renameError("");
  input.disabled = true;
  try {
    await postJSON("/clients/" + encodeURIComponent(cid) + "/rename", { display_name: value });
    state.renaming = null;
    await load();
  } catch (e) {
    if (e && e.status === 403) {
      input.disabled = false;
      renameError(e.message);
      setTimeout(() => { window.location.href = "/login"; }, 2000);
      return;
    }
    if (e && e.status === 401) return; // postJSON sudah mengarahkan ke /login
    input.disabled = false;
    renameError("Gagal menyimpan: " + e.message);
  }
}

/* ---------- CSV laporan per-PC + cetak ---------- */
/* CSV tabel per-PC (seperti tombol prototipe): pc, hostname, skor,
   perubahan vs periode sebelumnya, kerja, rapat, media, non-kerja,
   tidak aktif, tidak tercatat. */
function buildReportCsv() {
  const rows = computePcRows();
  const lines = [["periode", state.days.length ? state.days[0] + " s/d " + state.days[state.days.length - 1] : state.date, "pc_terpilih", state.pc].map(csvEscape).join(",")];
  lines.push(["pc", "hostname", "skor", "perubahan", "kerja", "rapat", "media", "non-kerja", "tidak aktif", "tidak tercatat"].map(csvEscape).join(","));
  for (const r of rows) {
    const s = r.seconds;
    lines.push([
      effName(r.client), r.client.hostname || r.client.client_id,
      r.score === null ? "" : r.score,
      r.delta === null ? "" : (r.delta > 0 ? "+" + r.delta : String(r.delta)),
      Math.round(s.kerja + s.pelatihan), Math.round(s.rapat), Math.round(s.media),
      Math.round(s.nonKerja), Math.round(s.idle),
      r.unrec === null ? "" : Math.round(r.unrec),
    ].map(csvEscape).join(","));
  }
  return lines.join("\n") + "\n";
}
function downloadReportCsv() {
  const csv = buildReportCsv();
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "workpulse-laporan-" + (state.days.length ? state.days[state.days.length - 1] : state.date) + ".csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    els.topApps.innerHTML = '<div class="empty">' +
      (state.loadError ? "Gagal memuat aplikasi teratas: " + esc(state.loadError.message || state.loadError) + '. <button class="btn-retry" type="button" data-retry="1">Coba lagi</button>' : "Belum ada aplikasi aktif pada rentang ini.") +
      "</div>";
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
    ? fmtDateID(state.days[0]) + " · " + intervals.length + " interval" + (intervals.length > 100 ? " (ditampilkan 100 terbaru)" : "")
    : fmtDateID(state.days[0]) + " s/d " + fmtDateID(state.days[state.days.length - 1]) + " · " + intervals.length + " interval" + (intervals.length > 100 ? " (ditampilkan 100 terbaru)" : "");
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
/* "Terakhir terlihat" inventaris: DD/MM/YYYY HH:MM (item 6 Ziko) —
   sebelumnya "27 Des 16:42". Jam tetap formatter id-ID yang sama. */
function fmtDateTime(iso) {
  if (!iso) return "—";
  return fmtDateWib(new Date(iso)) + " " + wibTime(iso);
}
/* H-D2: POST state-changing di halaman ini (POST /rules dan
   POST /clients/{id}/rename). Token CSRF diambil dari GET /csrf via
   WorkPulseCsrf (csrf.js, memori saja); 403 = token ditolak server →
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
els.pcSelect.addEventListener("change", () => { state.pc = els.pcSelect.value; render(); });
/* H-D2: tombol Keluar — POST /logout dengan header CSRF, lalu ke /login. */
const btnLogout = $("btnLogout");
if (btnLogout && window.WorkPulseCsrf) btnLogout.addEventListener("click", () => window.WorkPulseCsrf.logout());
if (els.btnRetry) els.btnRetry.addEventListener("click", () => load());
if (els.btnCsv) els.btnCsv.addEventListener("click", downloadReportCsv);
if (els.btnPrint) els.btnPrint.addEventListener("click", () => window.print());
/* Tombol coba lagi di dalam bagian (error chart / aplikasi teratas). */
document.addEventListener("click", (e) => {
  if (e.target && e.target.dataset && e.target.dataset.retry) load();
});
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

els.dateInput.value = fmtDateID(wibDate());
load();
/* Polling 2 detik (DESIGN §1): muat ulang ringan (periode berjalan saja);
   dilewati bila tab tersembunyi atau load sebelumnya masih berjalan
   (guard di load()), dan tidak mengganggu rename yang sedang diketik. */
setInterval(() => { if (!document.hidden) load({ full: false }); }, 2000);
