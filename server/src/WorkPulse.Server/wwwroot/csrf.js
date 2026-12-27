/* WorkPulse — token CSRF (H-D2).
   Satu tempat untuk token CSRF dashboard:
   - diambil dari GET /csrf saat halaman dimuat — BUKAN dari login.html
     (login terjadi di sana dan file itu tidak disentuh; wiring ini tidak
     boleh rusak saat login.html di-redesign nanti),
   - disimpan di MEMORI saja, bukan localStorage/sessionStorage: token ini
     terikat pada cookie sesi HttpOnly dan tidak boleh bertahan melewati
     sesi browser,
   - dikirim sebagai header X-CSRF-Token pada semua POST state-changing.
   Bila GET /csrf 401 → sesi tidak valid → alur login seperti biasa
   (redirect ke /login). */
"use strict";

window.WorkPulseCsrf = (function () {
  let token = null;
  let inflight = null;

  async function fetchToken() {
    const r = await fetch("/csrf", { cache: "no-store" });
    if (r.status === 401) {
      try { location.href = "/login"; } catch (e) { /* lingkungan tanpa location */ }
      const err = new Error("/csrf -> 401");
      err.status = 401;
      throw err;
    }
    if (!r.ok) throw new Error("/csrf -> " + r.status);
    const data = await r.json().catch(() => ({}));
    if (!data || typeof data.csrfToken !== "string" || data.csrfToken === "") {
      throw new Error("/csrf: respons tidak membawa csrfToken");
    }
    token = data.csrfToken;
    return token;
  }

  /* Token yang sudah ada dipakai lagi; bila belum ada, ambil sekali —
     pemanggilan bersamaan berbagi satu request yang sama (inflight). */
  function ensureToken() {
    if (token) return Promise.resolve(token);
    if (!inflight) {
      inflight = fetchToken().finally(() => { inflight = null; });
    }
    return inflight;
  }

  /* Buang token dari memori — dipakai saat server menolaknya (403):
     token berikutnya diambil ulang dari /csrf. */
  function clear() { token = null; }

  /* Pesan 403 CSRF yang jelas, dipakai semua halaman. */
  function forbiddenMessage() {
    return "Sesi login kedaluwarsa (token keamanan tidak valid) — silakan login ulang.";
  }

  /* Logout: POST /logout dengan header CSRF, lalu ke /login apa pun
     hasilnya (logout idempotent di server; bila token tidak bisa diambil
     — mis. sesi sudah habis — tetap POST tanpa header lalu redirect). */
  async function logout() {
    let t = null;
    try { t = await ensureToken(); } catch (e) { /* tanpa token: tetap coba logout */ }
    const headers = {};
    if (t) headers["X-CSRF-Token"] = t;
    try {
      await fetch("/logout", { method: "POST", headers: headers, cache: "no-store" });
    } catch (e) { /* jaringan gagal: tetap redirect ke login */ }
    clear();
    try { location.href = "/login"; } catch (e) { /* lingkungan tanpa location */ }
  }

  return { ensureToken: ensureToken, clear: clear, logout: logout, forbiddenMessage: forbiddenMessage };
})();
