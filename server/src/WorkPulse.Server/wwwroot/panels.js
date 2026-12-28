/* WorkPulse — animasi panel berurutan + scroll halaman (Hoshino, pilihan 3,
   contoh-animasi-berurutan.html + contoh-scroll-halaman.html, "terapkan persis").
   Panel tersembunyi hanya bila JS aktif (class .js di <html>); --i menurut
   urutan DOM (maks 6); IntersectionObserver (threshold 0.12) menambahkan
   .panel-in SEKALI saat panel masuk layar, lalu berhenti mengamati. Panel di
   atas layar beranimasi saat muat; panel bawah layar saat di-scroll ke sana.
   Polling data 2 detik TIDAK memanggil ini lagi — isi panel diperbarui tanpa
   menyentuh class .panel-in, jadi animasi tidak berulang. Bila IO tak ada,
   semua panel langsung .panel-in. .card/.kpi dicakup sebagai padanan live
   dari .panel contoh; login.html tidak memuat berkas ini. */
(function () {
  "use strict";
  document.documentElement.classList.add("js");
  function playPanels(root) {
    var panels = root.querySelectorAll(".panel, .card, .kpi");
    panels.forEach(function (el, i) {
      el.style.setProperty("--i", Math.min(i, 6));
    });
    if (!("IntersectionObserver" in window)) {
      panels.forEach(function (el) { el.classList.add("panel-in"); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("panel-in");
          io.unobserve(e.target);
        }
      });
    }, { threshold: 0.12 });
    panels.forEach(function (el) { io.observe(el); });
  }
  function run() { playPanels(document); }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else {
    run();
  }
  window.WorkPulsePanels = { playPanels: playPanels };
})();
