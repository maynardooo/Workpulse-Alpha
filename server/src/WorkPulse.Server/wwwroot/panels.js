/* WorkPulse — animasi panel berurutan (Hoshino, pilihan 3,
   contoh-animasi-berurutan.html, "terapkan persis").
   Tiap .panel/.card/.kpi masuk .55s cubic-bezier(.16,1,.3,1) dari
   opacity 0 + translateY(22px), jeda 70ms antar panel menurut urutan DOM
   (--i, dibatasi 6). Dijalankan HANYA saat muat pertama / ganti menu
   (tiap halaman adalah dokumen sendiri, jadi muat halaman = ganti menu).
   Polling data 2 detik TIDAK memanggil ini lagi — isi panel diperbarui
   tanpa menyentuh class .panel-in, jadi animasi tidak berulang.
   .card/.kpi dicakup sebagai padanan live dari .panel contoh (seperti
   patch slotIn sebelumnya); login.html tidak memuat berkas ini. */
(function () {
  "use strict";
  function playPanels(root) {
    root.querySelectorAll(".panel, .card, .kpi").forEach(function (el, i) {
      el.style.setProperty("--i", Math.min(i, 6));
      el.classList.remove("panel-in");
      void el.offsetWidth;
      el.classList.add("panel-in");
    });
  }
  function run() { playPanels(document); }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else {
    run();
  }
  window.WorkPulsePanels = { playPanels: playPanels };
})();
