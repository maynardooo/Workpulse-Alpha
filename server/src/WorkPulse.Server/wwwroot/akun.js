/* WorkPulse — Akun Admin (Fase 2.9).
   Mandiri (tidak bergantung pada internals app.js): memakai
   WorkPulseCsrf.ensureToken() untuk token CSRF dan fetch biasa.
   - GET /admin/accounts → daftar akun (tanpa hash).
   - POST /admin/account/change-password → ganti kata sandi sendiri;
     sukses mencabut sesi sendiri (requires_relogin) → ke /login.
   - POST /admin/accounts → buat akun baru (409 bila nama sudah ada).
   - GET /admin/tokens → daftar client terdaftar.
   - POST /admin/tokens/issue → terbitkan token untuk PC baru (Fase 3.2;
     client_id kosong → GUID baru; duplikat → 409).
   - POST /admin/tokens/rotate → token baru, ditampilkan SEKALI.
   - POST /admin/tokens/revoke → cabut token (client langsung ditolak).
   401 → sesi habis → ke /login. 403 CSRF → token dibuang, pesan jelas.
   Token/kata sandi TIDAK pernah ditulis ke console atau localStorage. */
"use strict";

(function () {
  var $ = function (id) { return document.getElementById(id); };
  /* Kartu Akun Admin dihapus dari Dashboard (keputusan Ziko 2026-12-28;
     Akun Admin hanya di Settings); token enrollment (#tokenCard) PINDAH
     dari Dashboard ke panel Akun Admin di Settings (keputusan
     Ziko/Hoshino 28 Des 2026). Terima keduanya supaya skrip tetap jalan
     di halaman mana pun yang memuat salah satunya. */
  var akunCard = $("akunCard") || $("tokenCard");
  if (!akunCard) return; /* halaman lain tanpa kartu akun/token */

  function goLogin() {
    try { location.href = "/login"; } catch (e) { /* tanpa location */ }
  }

  function setMsg(el, text, ok) {
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("ok", !!ok);
    el.classList.toggle("err", !!text && !ok);
  }

  async function api(path, method, body) {
    var token = await window.WorkPulseCsrf.ensureToken();
    var init = {
      method: method || "GET",
      headers: { "X-CSRF-Token": token, "Content-Type": "application/json" },
      cache: "no-store",
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    var r = await fetch(path, init);
    if (r.status === 401) { goLogin(); throw new Error("sesi habis"); }
    var data = await r.json().catch(function () { return {}; });
    if (r.status === 403) {
      window.WorkPulseCsrf.clear();
      throw new Error(window.WorkPulseCsrf.forbiddenMessage());
    }
    if (!r.ok) throw new Error((data && (data.error || data.code)) || ("HTTP " + r.status));
    return data;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ---- Daftar akun ---- */
  async function loadAccounts() {
    var list = $("akunList");
    if (!list) return; /* Dashboard baru: daftar akun pindah ke Settings */
    try {
      var data = await api("/admin/accounts");
      var accounts = (data && data.accounts) || [];
      if (!accounts.length) {
        list.innerHTML = '<div class="empty">Belum ada akun ber-hash salted — login masih memakai kata sandi lama (env). Ganti kata sandi di atas untuk bermigrasi.</div>';
        return;
      }
      list.innerHTML = accounts.map(function (a) {
        return '<div class="akun-row"><b>' + esc(a.username) + '</b>' +
          '<span class="akun-meta">dibuat ' + esc(a.created_at || "—") + '</span></div>';
      }).join("");
    } catch (e) {
      list.innerHTML = '<div class="empty">Gagal memuat akun: ' + esc(e.message) + '</div>';
    }
  }

  /* ---- Daftar token ---- */
  async function loadTokens() {
    var list = $("akunTokenList");
    if (!list) return;
    try {
      var data = await api("/admin/tokens");
      var clients = (data && data.clients) || [];
      if (!clients.length) {
        list.innerHTML = '<div class="empty">Belum ada client terdaftar.</div>';
        return;
      }
      list.innerHTML = clients.map(function (id) {
        return '<div class="akun-row"><b>' + esc(id) + '</b>' +
          '<span class="akun-actions">' +
          '<button class="btn-export" type="button" data-rotate="' + esc(id) + '">Rotasi token</button>' +
          '<button class="btn-export" type="button" data-revoke="' + esc(id) + '">Cabut</button>' +
          '</span></div>';
      }).join("");
      list.querySelectorAll("[data-rotate]").forEach(function (b) {
        b.addEventListener("click", function () { rotateToken(b.getAttribute("data-rotate")); });
      });
      list.querySelectorAll("[data-revoke]").forEach(function (b) {
        b.addEventListener("click", function () { revokeToken(b.getAttribute("data-revoke")); });
      });
    } catch (e) {
      list.innerHTML = '<div class="empty">Gagal memuat token: ' + esc(e.message) + '</div>';
    }
  }

  async function rotateToken(clientId) {
    var msg = $("akunTokenMsg");
    setMsg(msg, "");
    if (!window.confirm("Rotasi token " + clientId + "? Token lama langsung tidak berlaku — client harus memakai token baru.")) return;
    try {
      var data = await api("/admin/tokens/rotate", "POST", { client_id: clientId });
      $("akunNewTokenClient").textContent = clientId;
      $("akunNewTokenValue").textContent = data.token || "";
      $("akunNewToken").hidden = false;
      setMsg(msg, "Token baru diterbitkan untuk " + clientId + " — salin sekarang, token ini tidak ditampilkan lagi.", true);
    } catch (e) {
      setMsg(msg, "Rotasi gagal: " + e.message, false);
    }
  }

  async function revokeToken(clientId) {
    var msg = $("akunTokenMsg");
    setMsg(msg, "");
    if (!window.confirm("Cabut token " + clientId + "? Client itu langsung ditolak server sampai di-enroll ulang.")) return;
    try {
      await api("/admin/tokens/revoke", "POST", { client_id: clientId });
      setMsg(msg, "Token " + clientId + " dicabut.", true);
      loadTokens();
    } catch (e) {
      setMsg(msg, "Pencabutan gagal: " + e.message, false);
    }
  }

  async function issueToken() {
    var msg = $("akunTokenMsg");
    setMsg(msg, "");
    try {
      // client_id kosong → server membangkitkan GUID baru.
      var data = await api("/admin/tokens/issue", "POST", {});
      $("akunNewTokenClient").textContent = data.client_id || "";
      $("akunNewTokenValue").textContent = data.token || "";
      $("akunNewToken").hidden = false;
      setMsg(msg, "Token diterbitkan untuk " + (data.client_id || "") + " — salin sekarang, token ini tidak ditampilkan lagi.", true);
      loadTokens();
    } catch (e) {
      setMsg(msg, "Penerbitan token gagal: " + e.message, false);
    }
  }

  /* ---- Ganti kata sandi ---- */
  var changeForm = $("akunChangeForm");
  if (changeForm) changeForm.addEventListener("submit", async function (e) {
    e.preventDefault();
    var msg = $("akunChangeMsg");
    var cur = $("akunCurrent").value;
    var next = $("akunNew").value;
    var confirm = $("akunNewConfirm").value;
    if (next !== confirm) { setMsg(msg, "Kata sandi baru tidak sama dengan ulangannya.", false); return; }
    if (next.length < 8) { setMsg(msg, "Kata sandi baru minimal 8 karakter.", false); return; }
    setMsg(msg, "Menyimpan…", true);
    try {
      await api("/admin/account/change-password", "POST", { current_password: cur, new_password: next });
      setMsg(msg, "Kata sandi diganti — sesi ini dicabut, silakan login ulang.", true);
      changeForm.reset();
      setTimeout(goLogin, 1500);
    } catch (err) {
      setMsg(msg, "Gagal mengganti kata sandi: " + err.message, false);
    }
  });

  /* ---- Buat akun ---- */
  var createForm = $("akunCreateForm");
  if (createForm) createForm.addEventListener("submit", async function (e) {
    e.preventDefault();
    var msg = $("akunCreateMsg");
    var username = $("akunNewUser").value.trim().toLowerCase();
    var password = $("akunNewUserPass").value;
    if (password.length < 8) { setMsg(msg, "Kata sandi minimal 8 karakter.", false); return; }
    setMsg(msg, "Membuat akun…", true);
    try {
      var data = await api("/admin/accounts", "POST", { username: username, password: password });
      setMsg(msg, "Akun " + (data.username || username) + " dibuat — sudah bisa login.", true);
      createForm.reset();
      loadAccounts();
    } catch (err) {
      setMsg(msg, "Gagal membuat akun: " + err.message, false);
    }
  });

  /* ---- Terbitkan token PC baru ---- */
  var issueBtn = $("akunIssueToken");
  if (issueBtn) issueBtn.addEventListener("click", function () { issueToken(); });

  /* ---- Salin token ---- */
  var copyBtn = $("akunCopyToken");
  if (copyBtn) copyBtn.addEventListener("click", function () {
    var value = $("akunNewTokenValue").textContent;
    var done = function () { copyBtn.textContent = "Disalin"; setTimeout(function () { copyBtn.textContent = "Salin token"; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(done, function () { fallbackCopy(value); done(); });
    } else { fallbackCopy(value); done(); }
  });
  function fallbackCopy(value) {
    var ta = document.createElement("textarea");
    ta.value = value;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (e) { /* abaikan */ }
    document.body.removeChild(ta);
  }

  loadAccounts();
  loadTokens();
})();
