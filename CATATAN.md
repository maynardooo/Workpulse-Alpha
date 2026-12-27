# Catatan implementasi C#/.NET — Milestone 2

> Milestone 2 selesai pada `4676fda` dengan CI hijau. Implementasi Milestone 3 dan
> test otomatis lokal selesai. DoD Tugas 3 masih menunggu CI remote setelah push yang
> disetujui dan uji browser Windows nyata pada `docs/DEVELOPMENT-BROWSER.md`.

> **Koreksi 27 Des 2026 (E-2/E-3):** dokumen ini adalah catatan sejarah
> Milestone 2/3, bukan keadaan repo saat ini. Bagian "Implementasi
> Milestone 3" di bawah sudah tidak benar — proyek `WorkPulse.Browser`
> dan `WorkPulseAgent.NativeHost` tidak ada di git/solution
> (`git ls-files` kosong; dihapus di `98c1081`), dan flag Agen
> `--debug-output`/`--output-dir`/`--idle-threshold-minutes` tidak ada
> (Agen tidak punya parsing CLI; tidak ada kelas `MonitoringOptions` di
> kode). Angka tes di "Verifikasi Milestone 3" adalah angka pada
> masanya; tes saat ini 431 .NET + 13 JS (audit 27 Des 2026,
> deploy-39).

## Yang sudah jadi

- Solution .NET 10 berisi `WorkPulseService`, `WorkPulseAgent`, library bersama
  `WorkPulse.Core`, dan tiga proyek test xUnit.
- Core berisi immutable domain JSON v1, `DailyReportFactory`,
  `DailyReportValidator`, coordinator periode/rollover, serializer snake_case,
  dan `DailyReportWriter` atomik dengan semaphore serta cancellation.
- Agen berisi adapter foreground/idle Win32 dan parser dokumen Office.
  **Koreksi 27 Des 2026 (E-3/E-4):** "pembaca sinyal Capability Access
  Manager" dan "mode debug lokal opt-in pada build Debug" tidak ada di
  kode — tidak ada sinyal rapat yang terimplementasi (`MeetingSource`
  selalu null) dan Agen tidak punya flag debug apa pun.
- ~~`MonitoringOptions.IdleThresholdMinutes` berdefault 15 dan dapat ditimpa pada
  mode debug melalui `--idle-threshold-minutes <menit>`.~~ **Koreksi
  27 Des 2026 (E-3):** kelas `MonitoringOptions` dan flag
  `--idle-threshold-minutes` tidak ada di kode; ambang idle Agen adalah
  3 menit, hardcode di `src/WorkPulse.Agent/Program.cs`.
- JSON v1 dan contoh resmi tidak diubah. Test memvalidasi agregat, privasi,
  rollover satu/beberapa hari, exact-midnight, round-trip, parallel write,
  replacement, cancellation, dan error I/O.
- CI mencakup push `main` dan `feature/milestone-2-core-storage` serta matrix
  build/test Debug dan Release pada `windows-latest`; kedua konfigurasi hijau pada
  commit `4676fda`. Trigger cabang Milestone 3 ditambahkan saat implementasi.

## Penyesuaian Tugas 2

`activity_logger.py` tidak tersedia, sehingga implementasi didasarkan pada dokumen
Rencana & Eksekusi dan JSON v1, bukan port literal. Tidak ada klaim kesetaraan
dengan Python. Uji manual Windows ditunda dan bukan syarat selesai Milestone 2.

Mode debug Agen menulis ke `%LOCALAPPDATA%\\WorkPulse\\Debug` hanya jika
`--debug-output` diberikan pada build Debug. Mode ini sementara dan akan dihapus
setelah IPC Tugas 6; Release tidak menyediakan penulisan JSON dari Agen.

> **Koreksi 27 Des 2026 (E-3):** paragraf di atas tidak benar — flag
> `--debug-output` tidak ada dan Agen tidak pernah menulis snapshot
> lokal; yang ada adalah log Agent di
> `C:\ProgramData\WorkPulse\Logs\Agent\`.

## Implementasi Milestone 3 (arsip — sebagian sudah tidak berlaku)

> **Koreksi 27 Des 2026 (E-1/E-2):** bagian ini mencatat Milestone 3
> pada masanya. Dua proyek yang disebut di bawah sudah tidak ada di
> repo (dihapus di `98c1081`); ekstensi terputus total dan tidak
> dipakai live. Lihat `docs/DEVELOPMENT-BROWSER.md`.

- **Dulu (Milestone 3):** `WorkPulse.Browser` berisi kontrak/validasi protocol v1, framing 1 MiB,
  cache TTL, handler koneksi, dan buffer snapshot terbaru dengan test xUnit.
  **Sekarang: proyek ini tidak ada di solution/git.**
- **Dulu (Milestone 3):** `WorkPulseAgent.NativeHost` memakai native messaging persisten, ping 15 detik,
  reconnect/backoff, dan pipe per-SID. `BrowserPipeServer` menerima multi-client.
  **Sekarang: sumber NativeHost tidak ada; tidak ada receiver di Agen
  dan tidak ada kolom server untuk data browser.**
- Ekstensi Chrome/Edge/Firefox dibangun dari shared logic ke `src/Extension/dist`;
  URL aktif memakai full snapshot dan Meet memakai metadata `outbound-rtp`.
  **Koreksi:** build ekstensi masih berlaku; pengiriman snapshot/Meet ke
  Agen tidak — jalurnya terputus (tidak ada host/receiver).
- ~~Collector memetakan foreground/URL dan prioritas rapat. Release hanya receiver;
  mode Debug tetap satu-satunya penulis snapshot lokal Agen.~~ **Koreksi
  27 Des 2026 (E-4):** tidak ada pemetaan foreground/URL, tidak ada
  receiver browser di Agen, dan tidak ada mode snapshot lokal.
- Template manifest, registrasi HKCU development, checklist Windows, dan job CI
  ekstensi tersedia. **Koreksi:** template manifest dan
  `register-dev.ps1` masih ada di repo tapi merujuk exe yang tidak ada
  (lihat `docs/DEVELOPMENT-BROWSER.md` §3); checklist Windows tidak
  dapat dinilai. Tidak ada installer/force-install; jalur Agen →
  Service (Named Pipe) sudah ada sejak Tugas 6.

## Yang masih dikerjakan pada tugas berikutnya

> **Koreksi 27 Des 2026 (E-2):** semua item di bawah ini sudah selesai
> sejak lama (Tugas 4/5/6 live; server + dashboard live di deploy-39).
> Yang tersisa dari daftar ini hanyalah Tugas 8 dalam bentuk baru
> (MSI v2, Fase 3.1 plan deploy) dan Tugas 9 (uji coba di PC berbeda,
> Fase 7 plan deploy).

- CI remote dan uji native messaging/Meet Windows untuk menilai DoD Milestone 3.
- Named Pipe Agen → Service dan penggabungan laporan Service (Tugas 6).
- Service lifecycle/session API, peluncuran dan pengawasan Agen (Tugas 4/5).
- Pengamanan monotonic perubahan jam, heartbeat, dan retensi file (Tugas 7).
- Installer, ACL admin-only nyata, dan force-install ekstensi (Tugas 8).
- Uji beberapa hari di PC berbeda tetap Tugas 9.

## Verifikasi Milestone 2

.NET 10 SDK lokal di `~/.dotnet/dotnet` (versi 10.0.405) digunakan untuk build dan
test. Build solution berhasil tanpa warning pada Debug dan Release; seluruh unit test
lulus pada kedua konfigurasi. CI remote pada branch Milestone 2 juga hijau. Tidak ada
push tanpa persetujuan pengguna.

## Verifikasi Milestone 3

- `~/.dotnet/dotnet build` berhasil tanpa warning pada Debug dan Release.
- Debug: 65 test .NET lulus (18 Core + 27 Browser + 19 Agent + 1 Service).
- Release: 60 test .NET lulus (18 Core + 27 Browser + 14 Agent + 1 Service).
- `node --test tests/Extension.Tests/`: 13 test lulus; build tiga paket browser valid.
- Test integrasi named pipe hanya berjalan pada Windows. Lingkungan Linux tidak
  mengeksekusi pipe Windows nyata; CI Windows dan checklist manual tetap wajib.
- CI remote belum dijalankan karena branch belum di-push. Tidak ada klaim DoD Tugas 3.
