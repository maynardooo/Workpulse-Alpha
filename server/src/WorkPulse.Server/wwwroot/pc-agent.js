'use strict';
/* PC & Agent — halaman live (polling 2 detik, GET saja, tanpa POST).
   Sumber data: GET /clients/agents (lihat ReadEndpoints.BuildAgentRow).
   Tanpa data contoh: bila server tidak menjawab, tampilkan keadaan
   error/basi yang jujur (DESIGN §7), bukan data contoh. Tanpa CDN/framework. */

const POLL_MS = 2000;
const UNKNOWN_VERSION = 'tidak diketahui';

let rows = [];
let filter = 'all';
let latestVersion = null;
let pollTimer = null;
let lastOkAt = null;

const $ = (id) => document.getElementById(id);
const bodyEl = $('agentsBody');
const badgeEl = $('liveBadge');
const errBanner = $('errBanner');
const agentsCard = $('agentsCard');

/* ---------- Drawer sidebar di HP + tombol Keluar (pola sama seperti app.js) ---------- */
const sidebarEl = document.querySelector('.sidebar');
const backdropEl = $('backdrop');
const healthDotEl = $('healthDot');
function closeDrawer() { sidebarEl.classList.remove('open'); backdropEl.classList.remove('show'); }
$('menuBtn').addEventListener('click', () => {
  const open = !sidebarEl.classList.contains('open');
  sidebarEl.classList.toggle('open', open);
  backdropEl.classList.toggle('show', open);
});
backdropEl.addEventListener('click', closeDrawer);
/* H-D2: tombol Keluar — POST /logout dengan header CSRF, lalu ke /login. */
const btnLogout = $('btnLogout');
if (btnLogout && window.WorkPulseCsrf) btnLogout.addEventListener('click', () => window.WorkPulseCsrf.logout());
function setHealth(ok) {
  if (!healthDotEl) return;
  healthDotEl.textContent = ok ? 'Server OK' : 'Server tidak terjangkau';
  healthDotEl.classList.toggle('down', !ok);
}

/* ---------- Waktu (WIB, 24 jam) ---------- */
const timeFmt = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false,
});
/* Tanggal tampil DD/MM/YYYY (item 6 Ziko) — jam tetap timeFmt di atas. */
const dateFmt = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric',
});

function parseTime(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* "baru saja" / "12 menit lalu" / "kemarin 16:42" / "12/01/2026 16:42"
   (DD/MM/YYYY, item 6 Ziko — sebelumnya "12 Jan 16:42"). */
function formatSince(iso) {
  const d = parseTime(iso);
  if (!d) return '—';
  const now = new Date();
  const ageMs = now - d;
  if (ageMs < 0) return 'baru saja';
  const secs = Math.floor(ageMs / 1000);
  if (secs < 10) return 'baru saja';
  if (secs < 60) return secs + ' detik lalu';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return mins + ' menit lalu';
  const hours = Math.floor(mins / 60);
  if (hours < 24 && d.toDateString() === now.toDateString()) return 'hari ini ' + timeFmt.format(d);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'kemarin ' + timeFmt.format(d);
  return dateFmt.format(d) + ' ' + timeFmt.format(d);
}

function isTodayWib(iso) {
  const d = parseTime(iso);
  if (!d) return false;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(d) === today;
}

/* ---------- Versi ---------- */
/* "Terbaru" = versi tertinggi yang TERLIHAT dari data (bukan rilis resmi:
   server belum punya konsep versi terbaru). Bila tidak ada versi yang
   diketahui, null — KPI menulis "terbaru: tidak diketahui". */
function versionParts(v) {
  const core = String(v).split('-')[0].split('+')[0];
  return core.split('.').map((p) => {
    const n = parseInt(p, 10);
    return Number.isNaN(n) ? 0 : n;
  });
}

function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function computeLatestVersion(list) {
  let best = null;
  for (const r of list) {
    if (!r.agent_version || r.agent_version === UNKNOWN_VERSION) continue;
    if (best === null || compareVersions(r.agent_version, best) > 0) best = r.agent_version;
  }
  return best;
}

function needsUpdate(row) {
  return latestVersion !== null
    && row.agent_version
    && row.agent_version !== UNKNOWN_VERSION
    && compareVersions(row.agent_version, latestVersion) < 0;
}

/* ---------- Status ---------- */
/* Bentuk berbeda per status + label teks (DESIGN §2). */
const STATUS_VIEW = {
  online: { shape: '●', label: 'Online', cls: 'st-online' },
  agent_issue: { shape: '▲', label: 'Bermasalah', cls: 'st-issue' },
  pc_off: { shape: '○', label: 'Tidak melapor', cls: 'st-off' },
  not_enrolled: { shape: '◇', label: 'Belum terdaftar', cls: 'st-notenrolled' },
};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

/* Label "Catatan": teks status BUKAN aksi. Tidak ada mekanisme remote
   update/periksa agent, jadi tidak ada tombol Detail/Update/Periksa. */
function noteFor(row) {
  if (!row.enrolled) return { text: 'Belum terdaftar', cls: 'note-pill', title: 'PC ditemukan di jaringan tapi belum didaftarkan; aktivitasnya tidak dicatat.' };
  if (row.status === 'pc_off') return { text: 'Periksa manual', cls: 'note-pill bad', title: 'PC tidak melapor — periksa langsung di tempat. Tidak ada aksi jarak jauh.' };
  if (needsUpdate(row)) return { text: 'Perlu update', cls: 'note-pill warn', title: 'Agent di bawah versi tertinggi yang terlihat (' + latestVersion + '). Update dilakukan manual di PC.' };
  return { text: 'Sehat', cls: 'note-pill ok', title: 'Service berjalan dan data masuk.' };
}

function displayName(row) {
  return row.display_name || row.hostname || row.client_id;
}

/* ---------- Render ---------- */
function filteredRows() {
  if (filter === 'issue') return rows.filter((r) => r.status === 'agent_issue' || r.status === 'pc_off');
  if (filter === 'update') return rows.filter((r) => needsUpdate(r));
  return rows;
}

function renderKpis() {
  const enrolled = rows.filter((r) => r.enrolled);
  const healthy = rows.filter((r) => r.service_status === 'Berjalan');
  const updates = rows.filter((r) => needsUpdate(r));
  const silent = rows.filter((r) => r.status === 'pc_off');

  $('kpiRegistered').textContent = String(enrolled.length);
  const reportedToday = enrolled.filter((r) => isTodayWib(r.last_seen)).length;
  $('kpiRegisteredSub').textContent = reportedToday + ' melapor hari ini';

  $('kpiHealthy').textContent = healthy.length + ' / ' + rows.length;
  $('kpiUpdate').textContent = String(updates.length);
  $('kpiUpdateSub').textContent = latestVersion === null
    ? 'terbaru: tidak diketahui'
    : 'terbaru yang terlihat: ' + latestVersion;

  $('kpiSilent').textContent = String(silent.length);
  if (silent.length === 0) {
    $('kpiSilentSub').textContent = 'semua melapor';
  } else {
    const oldest = silent
      .filter((r) => r.last_seen)
      .sort((a, b) => String(a.last_seen).localeCompare(String(b.last_seen)))[0];
    $('kpiSilentSub').textContent = oldest
      ? displayName(oldest) + ' sejak ' + formatSince(oldest.last_seen)
      : 'tidak ada data terakhir';
  }
}

function renderTable() {
  const list = filteredRows();
  $('agentsCount').textContent = rows.length + ' PC';
  bodyEl.replaceChildren();

  if (rows.length === 0) {
    const tr = el('tr');
    const td = el('td', 'empty', 'Belum ada data. PC akan muncul setelah agen pertama kali melapor.');
    td.colSpan = 8;
    tr.appendChild(td);
    bodyEl.appendChild(tr);
    return;
  }

  if (list.length === 0) {
    const tr = el('tr');
    const td = el('td', 'empty', 'Tidak ada PC yang cocok dengan saringan ini.');
    td.colSpan = 8;
    tr.appendChild(td);
    bodyEl.appendChild(tr);
    return;
  }

  for (const row of list) {
    const tr = document.createElement('tr');

    const pcTd = el('td');
    pcTd.appendChild(el('b', 'mono', displayName(row)));
    if (row.display_name && row.hostname && row.display_name !== row.hostname) {
      pcTd.appendChild(el('div', 'host-sub mono', row.hostname));
    } else if (row.lan_ip) {
      pcTd.appendChild(el('div', 'host-sub mono', row.lan_ip));
    }
    tr.appendChild(pcTd);

    const stTd = el('td');
    const view = STATUS_VIEW[row.status] || STATUS_VIEW.pc_off;
    const st = el('span', 'st ' + view.cls);
    st.appendChild(el('span', 'shape', view.shape));
    st.appendChild(document.createTextNode(view.label));
    stTd.appendChild(st);
    if (row.status_reason) stTd.appendChild(el('span', 'status-reason', row.status_reason));
    tr.appendChild(stTd);

    tr.appendChild(el('td', null, formatSince(row.last_seen)));

    const verTd = el('td');
    if (!row.agent_version || row.agent_version === UNKNOWN_VERSION) {
      verTd.appendChild(el('span', 'ver ver-unknown', UNKNOWN_VERSION));
    } else {
      verTd.appendChild(el('span', 'ver' + (needsUpdate(row) ? ' ver-old' : ''), row.agent_version));
    }
    tr.appendChild(verTd);

    const svcTd = el('td');
    svcTd.appendChild(el('span', row.service_status === 'Berjalan' ? 'svc-ok' : 'mut', row.service_status));
    tr.appendChild(svcTd);

    const gapTd = el('td');
    if (!row.last_data_at) {
      gapTd.appendChild(el('span', 'mut', '—'));
    } else {
      const gap = el('span', row.data_gap === 'lengkap' ? 'gap-ok' : 'gap-bad',
        timeFmt.format(parseTime(row.last_data_at)) + ' · ' + row.data_gap);
      gapTd.appendChild(gap);
    }
    tr.appendChild(gapTd);

    /* Sistem operasi: server belum mencatat OS client — jujur "tidak
       diketahui", bukan tebakan dari hostname. */
    tr.appendChild(el('td', 'mut', 'tidak diketahui'));

    const noteTd = el('td');
    const note = noteFor(row);
    const noteEl = el('span', note.cls, note.text);
    noteEl.title = note.title;
    noteTd.appendChild(noteEl);
    tr.appendChild(noteTd);

    bodyEl.appendChild(tr);
  }
}

function render() {
  latestVersion = computeLatestVersion(rows);
  renderKpis();
  renderTable();
  $('footUpdated').textContent = lastOkAt
    ? 'diperbarui ' + timeFmt.format(lastOkAt) + ' WIB'
    : '—';
}

function setLive(on, stale) {
  badgeEl.classList.toggle('on', on && !stale);
  badgeEl.textContent = on ? (stale ? 'Live (basi)' : 'Live') : 'Tidak live';
}

/* ---------- Polling ---------- */
/* WP-DASH-016 (S-6): in-flight guard — setInterval 2000 ms tidak boleh
   mengirim refresh baru bila refresh sebelumnya belum selesai (pola yang
   sama dengan laporan.js: state.loading). refresh() di sini hanya penjaga;
   isi lama pindah ke refreshInner() supaya flag selalu direset lewat
   finally. */
let pollInFlight = false;
async function refresh() {
  if (pollInFlight) return;
  pollInFlight = true;
  try { await refreshInner(); } finally { pollInFlight = false; }
}
async function refreshInner() {
  let resp;
  try {
    resp = await fetch('/clients/agents', { headers: { Accept: 'application/json' } });
  } catch (e) {
    onPollError('Server tidak terjangkau — menampilkan data terakhir.');
    return;
  }
  /* WP-DASH-001: 401 = sesi login tidak valid -> redirect ke /login
     seperti app.js (apiFetch) dan laporan.js; jangan terjebak polling
     401 tiap 2 detik dengan banner yang tidak pernah hilang. */
  if (resp.status === 401) {
    try { location.href = '/login'; } catch (e) { /* lingkungan tanpa location */ }
    return;
  }
  if (!resp.ok) {
    onPollError('Server menjawab HTTP ' + resp.status + ' — menampilkan data terakhir.');
    return;
  }
  let data;
  try {
    data = await resp.json();
  } catch (e) {
    onPollError('Respons server bukan JSON — menampilkan data terakhir.');
    return;
  }
  if (!Array.isArray(data)) {
    onPollError('Respons server bukan daftar — menampilkan data terakhir.');
    return;
  }
  rows = data;
  lastOkAt = new Date();
  errBanner.hidden = true;
  agentsCard.classList.remove('tbl-stale');
  setHealth(true);
  setLive(true, false);
  render();
}

function onPollError(message) {
  $('errText').textContent = message;
  errBanner.hidden = false;
  setHealth(false);
  setLive(false, false);
  if (rows.length > 0) agentsCard.classList.add('tbl-stale');
}

function startPolling() {
  if (pollTimer !== null) return;
  pollTimer = setInterval(() => { refresh(); }, POLL_MS);
}

document.querySelectorAll('.seg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.seg button').forEach((b) => {
      b.classList.remove('on');
      b.setAttribute('aria-pressed', 'false');
    });
    btn.classList.add('on');
    btn.setAttribute('aria-pressed', 'true');
    filter = btn.getAttribute('data-filter') || 'all';
    renderTable();
  });
});

$('btnRetry').addEventListener('click', () => { refresh(); });

refresh();
startPolling();
