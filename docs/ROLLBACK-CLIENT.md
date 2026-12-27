# Rollback client WorkPulse ke deploy lama (prosedur manual tingkat rilis)

> Status: prosedur ditulis 2026-12-27 (Fase 3.4). Simulasi ke deploy-39
> TERTUNDA — Dell tidak terjangkau (tidur, terakhir melapor 22:00:52 WIB
> 27 Des 2026; SSH gagal). Simulasi hanya boleh jalan setelah instalasi
> MSI 1.0.42 di Dell (Fase 3.1) selesai dan Dell kembali online.
>
> JANGAN dicampur dengan rollback OTOMATIS updater 3.3 (§6.5 scoping):
> itu rollback Agent-di-dalam-updater bila Agent baru gagal start.
> Prosedur di sini adalah rollback MANUAL seluruh client ke tag lama.

## 0. Artefak rollback (sekali per tag, di viculus)

Artefak disimpan di luar repo (jangan commit binari ke git):

```text
~/workspace/workpulse-releases/
  publish-deploy-39/      <- deploy-39 (0f10710), 237 file, sudah dibuat 27 Des 2026
    WorkPulseService.exe  <- sha256 9459168afbed3a5cf54590e0c3b50058ec50379c9ce30e2a5d13673a10507f99
    WorkPulseAgent.exe    <- sha256 aaed0e8eca0cc2f5a0d2f39d7cafca2725a7e0224fe9f0a043fd6d6eb251d0d9
    SHA256SUMS
    VERSION               <- tag, commit, waktu build, hash, file_version 1.0.0.0
```

Cara membuat artefak untuk tag lain (atau otomatisasi): skrip
`installer/scripts/save-publish-artifact.sh <tag>` (viculus). Skrip itu
membuat worktree terpisah (HEAD repo utama tidak pindah), publish
Service + Agent self-contained win-x64 Release, menyimpan ke
`publish-deploy-<N>/`, menulis `SHA256SUMS` + `VERSION`, lalu menghapus
worktree. Jalankan tiap deploy, bukan hanya saat simulasi.

Catatan versi: deploy-39 BELUM distempel (FileVersion kedua exe
`1.0.0.0`); yang membedakan adalah hash + tag git. Deploy-40 ke atas
distempel `1.0.<N>` (MSI 1.0.42 = deploy-42).

## 1. Cadangkan keadaan berjalan (di Dell, SEBELUM rollback)

- `sc.exe query WorkPulseService` → RUNNING; catat versi file kedua exe
  (`(Get-Item ...).VersionInfo.FileVersion`), `agent_version` di
  dashboard, satu baris JSONL terakhir.
- Salin `C:\Program Files\WorkPulse\` ke
  `C:\ProgramData\WorkPulse\Updates\backup-pre-rollback-42\`
  (sesuaikan angka dengan versi berjalan saat itu).
- **Data TIDAK dicadangkan terpisah**: `C:\ProgramData\WorkPulse\`
  tidak disentuh rollback sama sekali (JSONL + token DPAPI + cursor
  tetap) — ini yang membuat rollback aman terhadap data.

## 2. Stop → salin → start

```powershell
sc.exe stop WorkPulseService   # tunggu STATE: STOPPED
# Salin isi publish-deploy-39 ke C:\Program Files\WorkPulse\ (timpa),
# lalu bagi ke layout MSI 3.1 — root vs subdirektori Agent\:
#   - Root: SELURUH isi publish-deploy-39, KECUALI WorkPulseAgent.exe,
#     WorkPulseAgent.dll (+ .pdb bila ada).
#   - Agent\: SELURUH isi publish-deploy-39, KECUALI WorkPulseService.exe,
#     WorkPulseService.dll, WorkPulse.Core.dll, appsettings.json.
#   (Runtime DLL .NET ada di KEDUA tempat — sama seperti MSI, yang
#   mengemas runtime di root dan di Agent\ masing-masing.)
sc.exe start WorkPulseService
```

## 3. Verifikasi rollback berhasil (bukti, bukan asumsi)

1. `sc.exe query` → RUNNING; Agent hidup di sesi pengguna.
2. Hash `WorkPulseService.exe` dan `WorkPulseAgent.exe` di Dell
   **sama persis** dengan hash di `VERSION` artefak deploy-39.
3. Log Service memuat baris startup tanpa error berulang; interval
   baru masuk (JSONL bertambah; `/live` bergerak).
4. Dashboard: PC kembali melapor; `agent_version` kembali ke `1.0.0.0`
   (nilai deploy-39).
5. Uploader: tidak ada `AuthProblem` (token tidak berubah karena
   rollback tidak menyentuh `ProgramData\Auth`).

## 4. Kembali ke depan (setelah simulasi lulus)

Jangan biarkan PC di versi lama. Instal ulang MSI berjalan
(`msiexec /i WorkPulse-1.0.42-x64.msi /quiet /norestart /l*v rollback-kembali.log`,
sesuaikan versi dengan yang berjalan saat simulasi) — lalu ulangi
verifikasi langkah 3 dengan nilai versi berjalan (ARP DisplayVersion =
FileVersion kedua exe = `agent_version` dashboard = `1.0.42`).
Simulasi rollback tidak lengkap bila PC dibiarkan di versi lama.

> PERHATIAN (27 Des 2026 ~22:45 WIB): MSI dari tag deploy-42 CACAT —
> tidak berisi file payload (cabinet `cab1.cab` eksternal, tidak
> ter-embed; MSI hanya 120 KB). JANGAN pakai MSI 1.0.42 itu untuk kembali
> ke depan sebelum diperbaiki (`<MediaTemplate EmbedCab="yes" />` di
> `Package.wxs`, lalu build ulang + verifikasi ukuran puluhan MB dan
> `Media.Cabinet` = `#cab1.cab`). Sementara itu, kembali ke depan dengan
> publish flat versi berjalan (salin seperti langkah 2, dari
> `publish-deploy-<N>/` yang sesuai) atau tunggu MSI yang sudah
> diperbaiki.
