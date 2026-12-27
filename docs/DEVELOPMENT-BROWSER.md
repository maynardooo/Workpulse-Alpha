# Pengembangan dan Uji Browser Windows — Milestone 3

> **KOREKSI 27 Des 2026 (E-1/E-3): dokumen ini sebagian TIDAK BERLAKU.**
> Sumber NativeHost (`src/WorkPulse.Agent.NativeHost`) dihapus di
> `98c1081`; tidak ada receiver browser di Agent (0 kemunculan "browser"
> di `src/WorkPulse.*`) dan server tidak punya kolom `url`/`meeting`/
> `media`, jadi ekstensi terputus total dan tidak dipakai live.
> Bagian 3 (registrasi native host) **tidak dapat dijalankan** — proyek
> yang di-build di sana tidak ada. Bagian 4 memakai flag Agen yang
> tidak ada (`--debug-output`, `--output-dir`, `--privacy-mode`; Agen
> tidak punya parsing CLI sama sekali) — lihat koreksi di bagian itu.
> Yang masih berlaku: Bagian 1 (build ekstensi JS + tes Node) dan
> Bagian 2 (memuat ekstensi development di browser, untuk uji ekstensi
> saja, tanpa jalur ke Agen). Template manifest di
> `src/Extension/native-host/` adalah placeholder untuk exe yang tidak
> ada — jangan dipakai apa adanya. Installer, policy force-install, dan
> ID publik final adalah Tugas 8 yang direncanakan di `docs/PLAN.md`
> §8; tugas itu sendiri tidak dapat dijalankan apa adanya (proyek
> `Installer`/`Installer.Wix` juga dihapus di `98c1081`; MSI v2 adalah
> Fase 3.1 plan deploy, lihat `README-deploy.md`).

## 1. Build

Dari root repository pada Windows dengan .NET 10 SDK dan Node LTS:

```powershell
& "$HOME\.dotnet\dotnet" build --configuration Debug
& "$HOME\.dotnet\dotnet" test --configuration Debug
node src/Extension/build.cjs
node --test tests/Extension.Tests/
```

Hasil ekstensi berada di `src/Extension/dist/{chrome,edge,firefox}`. Folder ini
merupakan artefak lokal dan tidak di-commit.

## 2. Muat Ekstensi Development

1. Chrome: buka `chrome://extensions`, aktifkan Developer mode, lalu **Load unpacked**
   dan pilih `src/Extension/dist/chrome`. Catat ID 32 karakter `a-p`.
2. Edge: buka `edge://extensions` dan lakukan hal yang sama untuk
   `src/Extension/dist/edge`. Catat ID yang berbeda bila ada.
3. Firefox: buka `about:debugging#/runtime/this-firefox`, pilih **Load Temporary
   Add-on**, lalu pilih `src/Extension/dist/firefox/manifest.json`. Manifest memakai
   ID development `workpulse@example.local`.

Jangan memuat folder source langsung; shared files hanya disalin oleh build ke `dist`.
Tab Meet yang sudah terbuka sebelum ekstensi dimuat harus di-reload agar observer
`document_start` terpasang.

## 3. Registrasi Native Host HKCU — TIDAK DAPAT DIJALANKAN (E-1)

Bagian ini **tidak berlaku**. Perintah di bawah merujuk proyek
`src/WorkPulse.Agent.NativeHost` yang sumbernya dihapus di `98c1081`
(hanya `bin/`+`obj/` tersisa di disk mesin lama, tidak ada di git —
`git ls-files` untuk path itu kosong), sehingga `dotnet build` di sana
gagal dan tidak ada `WorkPulseAgent.NativeHost.exe` yang bisa
didaftarkan. `src/Extension/register-dev.ps1` sendiri menolak path yang
tidak ada (`throw "Executable native host tidak ditemukan"`), dan
template di `src/Extension/native-host/*.json` berisi placeholder
`GANTI_DENGAN_ID_CHROME_32_KARAKTER` dan path ke exe yang tidak ada.

Jangan menjalankan langkah ini. Ekstensi tidak punya jalan ke produksi
tanpa menulis ulang host + receiver di Agen + kolom server — itu
pekerjaan tersendiri di luar plan deploy. Perintah lama dipertahankan
di bawah hanya sebagai arsip — JANGAN dijalankan:

```powershell
# ARSIP — tidak dapat dijalankan (proyek tidak ada sejak 98c1081):
# & "$HOME\.dotnet\dotnet" build src/WorkPulse.Agent.NativeHost --configuration Debug
# $hostExe = (Resolve-Path "src/WorkPulse.Agent.NativeHost/bin/Debug/net8.0/WorkPulseAgent.NativeHost.exe").Path
# powershell -ExecutionPolicy Bypass -File src/Extension/register-dev.ps1 `
#   -ChromeExtensionId "GANTI_ID_CHROME_32_KARAKTER" `
#   -EdgeExtensionId "GANTI_ID_EDGE_32_KARAKTER" `
#   -NativeHostPath $hostExe
```

## 4. Jalankan Agen — KOREKSI (E-3)

**Koreksi 27 Des 2026:** flag `--debug-output`, `--output-dir`, dan
`--privacy-mode` **tidak ada** — Agen tidak punya parsing CLI sama
sekali (`src/WorkPulse.Agent/Program.cs` tidak membaca `args`).
Perintah lama di bawah tidak berlaku dan tidak boleh dipakai sebagai
checklist:

```powershell
# ARSIP — flag tidak ada, jangan dijalankan:
# & "$HOME\.dotnet\dotnet" run --project src/WorkPulse.Agent --configuration Debug -- `
#   --debug-output --output-dir "$env:LOCALAPPDATA\WorkPulse\Debug"
```

Yang benar: Agen dijalankan oleh Service (bukan manual dengan flag);
tidak ada mode snapshot lokal dan tidak ada receiver browser di Agen.
Log Agen ada di `C:\ProgramData\WorkPulse\Logs\Agent\agent-.log`
(lihat `README-deploy.md`, "Lokasi log & data"). Log tidak boleh
memuat URL lengkap atau judul.

## 5. Checklist Acceptance Manual — TIDAK DAPAT DINILAI (E-1/E-3)

> **Koreksi 27 Des 2026:** checklist ini tidak dapat dinilai — semua
> item kecuali yang terakhir bergantung pada native host + receiver
> Agen yang tidak ada. Jangan menyatakan DoD Tugas 3 selesai dari
> checklist ini. Satu-satunya item yang masih dapat diuji adalah
> "Semua test otomatis Debug/Release dan Node lulus" (tes Node
> ekstensi: `node --test tests/Extension.Tests/`, 13 tes; tes .NET
> adalah tes solution saat ini, bukan Milestone 3).

Lakukan pada satu profil per jenis browser dan catat bukti/hasilnya:

- [ ] **Chrome:** buka/ganti/navigasikan tab dengan query + fragment. Agen menerima
  URL lengkap, judul, dan `browser: chrome` yang benar.
- [ ] **Edge:** skenario yang sama menghasilkan `browser: edge`.
- [ ] **Firefox:** skenario yang sama menghasilkan `browser: firefox`.
- [ ] Penutupan tab atau kondisi tanpa tab mengirim `active_tab: null`; URL lama tidak
  dipakai kembali saat data kedaluwarsa atau foreground bukan browser tersebut.
- [ ] Halaman Meet tanpa pengiriman tidak langsung dianggap rapat. Saat outbound
  audio/video berjalan, `meet-streaming` muncul dan mencegah idle.
- [ ] Saat media berhenti/tab ditutup, sinyal hilang setelah state terbaru/freshness
  berakhir. Meet di background tidak menggandakan `meeting_seconds`.
- [ ] Putuskan/hidupkan kembali Agen atau native host. State lama kedaluwarsa,
  snapshot terbaru pulih, dan tidak ada instance collector Agen tambahan.
- [ ] Dengan `--privacy-mode`, URL/judul/`meeting_url` tidak muncul pada snapshot JSON. — TIDAK DAPAT DIUJI: flag tidak ada (E-3).
- [ ] Semua test otomatis Debug/Release dan Node lulus; CI branch hijau setelah push
  yang disetujui.

Hasil: **BELUM DINILAI**. Centang dan catat tanggal/hasil aktual sebelum menyatakan
DoD Tugas 3 selesai. Force-install, ACL, dan laporan Service bukan bagian checklist.

## 6. Hapus Registrasi Development (Opsional)

Hanya relevan bila registrasi pernah dibuat manual — dengan host yang
tidak bisa dibangun (Bagian 3), kunci di bawah ini semestinya tidak
pernah ada di mesin mana pun:

```powershell
Remove-Item -Recurse -Force "HKCU:\Software\Google\Chrome\NativeMessagingHosts\id.workpulse.agent"
Remove-Item -Recurse -Force "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\id.workpulse.agent"
Remove-Item -Recurse -Force "HKCU:\Software\Mozilla\NativeMessagingHosts\id.workpulse.agent"
```
