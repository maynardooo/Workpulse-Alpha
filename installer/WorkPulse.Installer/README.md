# WorkPulse Installer — MSI v2 (WiX 5.0.2)

Installer MSI untuk client WorkPulse (Service + Agent). Rancangan lengkap:
`~/workspace/goals/aplikasi-monitoring-kantor/hidden_files/Fase-3-Scoping.md` §4.

## Aturan keras

- **Proyek ini TIDAK PERNAH masuk `workpulse.sln`** dan **TIDAK PERNAH
  di-build di Linux.** WiX hanya didukung di Windows; di viculus (Linux)
  build gagal bahkan untuk file yang benar (validator `Directory/@Name`
  menolak nama yang WiX sendiri wajibkan — bukti di scoping §2.3–2.4).
  Menambahkan proyek ini ke `.sln` akan merusak CI Linux.
- **UpgradeCode JANGAN PERNAH DIUBAH** (lihat di bawah).
- **Tidak ada custom action** di MSI v2 — `ServiceInstall`/`ServiceControl`
  bawaan WiX sudah cukup. Tidak ada code signing (TODO pasca-go-live).

## UpgradeCode — JANGAN PERNAH DIUBAH

```
325BCCD2-92C8-492B-9A4D-168FE9DDC837
```

Nilai ini adalah identitas permanen produk di `Package.wxs`. Mengubahnya
membuat Windows Installer menganggap MSI berikutnya sebagai produk yang
berbeda: upgrade MSI-ke-MSI berhenti bekerja dan instalasi lama tidak
terhapus otomatis. Bila nilai ini hilang, JANGAN generate yang baru —
tanyakan ke koordinator/Toshi.

## Skema versi

Satu nomor versi untuk satu rilis client: **`1.0.<N>` dengan N = nomor
deploy** (deploy-40 → `1.0.40`). Dipakai di tiga tempat sekaligus:

| Tempat | Cara |
|---|---|
| `ProductVersion` MSI | `-p:WorkPulseVersion=1.0.N` saat `dotnet build` (lihat di bawah) |
| `AssemblyVersion`/`FileVersion` kedua exe | stempel saat publish: `/p:Version=1.0.N /p:AssemblyVersion=1.0.N /p:FileVersion=1.0.N` |
| `agent_version` di dashboard | mengalir otomatis dari versi assembly Service |

Tanpa stempel, `agent_version` tetap `1.0.0.0` dan mekanisme update
(Fase 3.3) buta. Sumber kebenaran versi rilis tetap **tag git deploy**.

## Cara build

### CI (jalur utama)

Job `build-msi` di `.github/workflows/ci.yml` (`windows-latest`):

1. Publish Service + Agent self-contained `win-x64` dengan stempel versi
   ke `installer/WorkPulse.Installer/publish/service` dan
   `.../publish/agent`.
2. `dotnet build` proyek ini dengan properti:
   `-p:WorkPulseVersion=1.0.N -p:PublishServiceDir=... -p:PublishAgentDir=...`
   — daftar file publish (grup `ServiceFiles`/`AgentFiles`) di-generate
   Heat OTOMATIS di dalam build (item `HarvestDirectory` di `.wixproj`,
   lihat "Catatan heat" di bawah). Tidak ada langkah heat terpisah.
3. Upload `.msi` sebagai artifact. MSI yang masuk Dell = MSI yang
   dibangun CI dari commit bertag.

### Manual di Windows (fallback darurat)

```powershell
# Dari root repo, di PowerShell (Windows):
dotnet publish src/WorkPulse.Service -c Release -r win-x64 --self-contained `
  /p:Version=1.0.40 /p:AssemblyVersion=1.0.40 /p:FileVersion=1.0.40 `
  -o installer/WorkPulse.Installer/publish/service
dotnet publish src/WorkPulse.Agent -c Release -r win-x64 --self-contained `
  /p:Version=1.0.40 /p:AssemblyVersion=1.0.40 /p:FileVersion=1.0.40 `
  -o installer/WorkPulse.Installer/publish/agent

# TIDAK perlu `dotnet tool install wix` dan TIDAK ADA perintah `wix heat`:
# harvesting jalan otomatis di dalam `dotnet build` (HarvestDirectory).
dotnet build installer/WorkPulse.Installer/WorkPulse.Installer.wixproj `
  -p:WorkPulseVersion=1.0.40 `
  -p:PublishServiceDir="$PWD\installer\WorkPulse.Installer\publish\service" `
  -p:PublishAgentDir="$PWD\installer\WorkPulse.Installer\publish\agent"
```

## Layout instalasi

| Lokasi | Isi |
|---|---|
| `C:\Program Files\WorkPulse\WorkPulseService.exe` + runtime Service | Service + file-file publish Service (self-contained), KeyPath = exe |
| `C:\Program Files\WorkPulse\Agent\WorkPulseAgent.exe` + runtime Agent | Agent di subdirektori sendiri, publish self-contained terpisah |
| `C:\Program Files\WorkPulse\appsettings.json` | Config default — `Permanent` + `NeverOverwrite` (identitas PC bertahan melewati upgrade DAN uninstall) |
| `C:\ProgramData\WorkPulse\Data\` | JSONL (dibuat Service saat jalan; bukan payload MSI) |
| `C:\ProgramData\WorkPulse\Auth\token.dat` | Token DPAPI (dibuat saat enroll; bukan payload MSI) |
| `C:\ProgramData\WorkPulse\Updates\` | Paket update + backup rollback (Fase 3.3; bukan payload MSI) |

Service terdaftar sebagai `WorkPulseService` (start otomatis, LocalSystem),
sama seperti instalasi manual hari ini. Uninstall: Service di-stop +
dihapus, semua file di `C:\Program Files\WorkPulse\` dihapus **kecuali**
`appsettings.json` (Permanent — disengaja, lihat `Config.wxs`), dan
`C:\ProgramData\WorkPulse\` **tidak pernah** dihapus MSI.

## Catatan heat

- Daftar file publish (`ServiceFiles` / `AgentFiles`) di-generate Heat
  OTOMATIS saat `dotnet build`, dari item `HarvestDirectory` di
  `.wixproj` (paket `WixToolset.Heat` 5.0.2). File `.wxs` hasil generate
  dibuat di `obj/` selama build dan **tidak di-commit** (entri
  `ServiceFiles.wxs` / `AgentFiles.wxs` di `.gitignore` adalah
  pengaman). Publish self-contained berisi ratusan file; menulis
  daftarnya dengan tangan pasti basi.
- **Di WiX v4/v5 TIDAK ADA subcommand `wix heat`.** Perintah
  `wix heat dir ...` gagal di CI dengan `WIX0118: Additional argument
  'heat' was unexpected` (run 52120025790) — jangan kembalikan langkah
  heat CLI. Heat v4/v5 hanya jalan sebagai task MSBuild lewat paket
  `WixToolset.Heat` + `HarvestDirectory`.
- Transform `heat-exclude-exe.xsl` dipakai di **kedua** harvest
  (metadata `Transforms` di `HarvestDirectory`): ia menghapus Component
  yang berisi `WorkPulseService.exe` atau `WorkPulseAgent.exe` dari
  output heat, karena kedua exe itu KeyPath di komponen hand-authored
  (`Service.wxs` untuk Service; `Agent.wxs` untuk Agent) dan satu file
  tidak boleh terdaftar di dua komponen.
- `HarvestDirectory` memakai `DirectoryRefId` yang sesuai: Service →
  grup `ServiceFiles`, direktori `INSTALLFOLDER`; Agent → grup
  `AgentFiles`, direktori `AgentFolder`. `SuppressRootDirectory=true`
  WAJIB: tanpa ini heat membuat subdirektori `service/` / `agent/` di
  bawah folder target, padahal file publish harus langsung di folder
  itu. `PreprocessorVariable` membuat Source file hasil generate
  memakai `$(var.PublishServiceDir)` / `$(var.PublishAgentDir)`, sama
  seperti komponen hand-authored.

## Prosedur migrasi Dell (instalasi manual → MSI) — WAJIB

Dell hari ini memakai instalasi manual (`sc.exe create`). MSI
`ServiceInstall` akan tabrakan bila Service `WorkPulseService` sudah
terdaftar di luar MSI. Migrasi dilakukan **SEKALI** saja; setelah Dell
memakai MSI, upgrade berikutnya murni MSI→MSI.

### Perangkap: appsettings.json lama menunjuk path Agent yang lama

Enrollment menulis `Uploader.ClientId` / `ServerBaseUrl` / `TokenFile` /
`Enabled` ke `appsettings.json` (`UploaderEnrollment.cs:41-55`), dan
`AgentLauncher.ResolvePath` mengembalikan path absolut apa adanya. Jadi
`appsettings.json` lama yang bertahan via `NeverOverwrite` masih menunjuk
path Agent flat yang lama (`C:\Program Files\WorkPulse\WorkPulseAgent.exe`),
sementara Agent kini di `Agent\`. Bila kunci `Uploader` diterapkan kembali
dengan menimpa seluruh file, path Agent baru ikut tertimpa dan Service
tidak menemukan Agent. **Karena itu langkah 4 di bawah menerapkan kembali
HANYA kunci `Uploader`, tanpa menyentuh path Agent yang baru.**

### Langkah-langkah

1. Snapshot sebelum: `sc.exe query WorkPulseService`, versi file kedua
   exe, `agent_version` di dashboard, satu baris JSONL terakhir.
2. **Backup `appsettings.json`** (yang berisi identitas enrollment):
   salin `C:\Program Files\WorkPulse\appsettings.json` ke tempat aman
   (mis. `C:\ProgramData\WorkPulse\appsettings-backup.json`).
3. `sc.exe stop WorkPulseService` (tunggu STOPPED) →
   `sc.exe delete WorkPulseService` → hapus
   `C:\Program Files\WorkPulse\` → **biarkan**
   `C:\ProgramData\WorkPulse\` utuh (JSONL + token DPAPI + cursor).
4. Instal MSI: `msiexec /i WorkPulse-1.0.N-x64.msi /quiet /norestart /l*v install.log`
   (tanpa langkah manual lain — bila ada dialog/prompt, itu cacat MSI).
5. **Terapkan kembali HANYA kunci `Uploader` dari backup** ke
   `appsettings.json` baru — `ClientId`, `ServerBaseUrl`, `TokenFile`,
   `Enabled` — **TANPA menimpa `Service.AgentExePath` /
   `Service.AgentWorkingDir` yang baru** (harus tetap menunjuk
   `C:\Program Files\WorkPulse\Agent\...`). Jangan salin seluruh file
   backup menimpa file baru.
6. Restart Service (`sc.exe stop` + `sc.exe start` bila perlu), lalu
   verifikasi **tanpa enroll ulang**: `sc.exe query` → RUNNING; Agent
   hidup di sesi pengguna; uploader langsung jalan dengan identitas lama
   (interval baru masuk); `agent_version` dashboard = `1.0.N`; ARP
   `DisplayVersion` = `1.0.N`; `FileVersion` kedua exe = `1.0.N`.

### Larangan terkait

**JANGAN flat-deploy Service ke Dell setelah commit 3.1 sebelum migrasi
MSI selesai.** Flat-deploy menimpa instalasi dengan layout lama dan
mengacaukan keadaan yang sedang dimigrasi. Penegakan larangan ini ada di
koordinator.
