/* Transisi geser saat pindah halaman lewat menu (dan tautan internal .html lain).
   Halaman lama bergeser keluar ke kiri, halaman baru bergeser masuk dari kanan —
   tanpa flicker. Tanpa framework; hormati prefers-reduced-motion (langsung pindah,
   tanpa animasi dan tanpa jeda). Dipakai bersama .main/.page-leave di styles.css. */
(function () {
  var main = document.querySelector(".main");
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var DURATION = 180;

  function samePage(href) {
    try {
      return new URL(href, window.location.href).href.split("#")[0] ===
        window.location.href.split("#")[0];
    } catch (e) {
      return false;
    }
  }

  document.querySelectorAll('a[href$=".html"]').forEach(function (a) {
    a.addEventListener("click", function (e) {
      if (a.classList.contains("disabled") || a.classList.contains("active")) return;
      var href = a.getAttribute("href");
      if (!href || samePage(href)) return;
      if (reduce || !main) return; /* biarkan navigasi normal */
      e.preventDefault();
      main.classList.add("page-leave");
      setTimeout(function () { window.location.href = href; }, DURATION);
    });
  });
})();
