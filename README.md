# Aplikasi WorkPulse

Program pencatatan aktivitas PC pegawai (Windows): client Windows
(Service + Agent) mencatat keadaan PC sebagai interval, server Linux
(Docker) menerima, menyimpan, dan menampilkan keadaan live serta
laporan lewat dashboard web. Satu file JSONL per hari per PC di server
adalah sumber kebenaran; SQLite hanya read-model.

> **Status (koreksi 27 Des 2026, E-2):** server + dashboard + Laporan +
> PC & Agent sudah live di tag `deploy-39` (commit `0f10710`).
> Pernyataan lama — "hanya pencatatan lokal satu PC" dan "Milestone 3
> terimplementasi" — sudah tidak benar dan diganti oleh paragraf di
> atas. Ekstensi browser **tidak** dipakai (sumber NativeHost dihapus
> di `98c1081`; lihat `docs/DEVELOPMENT-BROWSER.md`). Kontrak output
> tetap `docs/JSON-SCHEMA.md` (JSONL v2). Panduan deploy:
> `README-deploy.md`.

## Arsitektur

Tiga komponen, satu tujuan: mencatat aktivitas tanpa bisa dimatikan pegawai.

```mermaid
graph TD
    subgraph "Session 0 (SYSTEM)"
        S[WorkPulseService<br/>Windows Service]
    end
    subgraph "Sesi Pegawai"
        A[WorkPulseAgent<br/>foreground app, idle, dokumen Office]
    end
    subgraph "Browser (TIDAK DIPAKAI — E-1)"
        E[Ekstensi — terputus,<br/>tanpa NativeHost/receiver]
    end
    A -->|Named Pipe| S
    S -->|tulis + unggah| J["JSONL harian<br/>+ server"]
    S -->|awasi & nyalakan lagi| A
```

- **WorkPulseService** — menyala otomatis saat boot, berjalan sebagai SYSTEM,
  mencatat event login/logout/lock/unlock dari Windows, menyalakan Agen di
  sesi pegawai (dan menyalakannya lagi bila ditutup paksa), satu-satunya
  yang menulis file JSON. Hanya bisa dihentikan admin.
- **WorkPulseAgent** — berjalan di sesi pegawai: aplikasi foreground, idle
  (default 3 menit), nama dokumen Word/Excel/PowerPoint. Tanpa sinyal
  rapat — tidak ada sumber rapat yang terimplementasi
  (`MeetingSource` selalu null). Mengirim
  data ke Service via Named Pipe, tidak menulis file sendiri.
- **Ekstensi browser — TIDAK DIPAKAI (E-1).** Kode JS-nya ada
  (`src/Extension/`, 13 tes Node) tapi terputus total: sumber NativeHost
  dihapus di `98c1081`, tidak ada receiver di Agent, server tidak punya
  kolom `url`/`meeting`/`media`. Tidak ada force-install dan tidak ada
  installer yang memasangnya.

Tanpa driver kernel: driver berisiko blue screen, perlu penandatanganan
Microsoft, dan sering diblokir antivirus.

## Prasyarat

- Windows 10/11 (PC pengembangan maupun PC uji).
- .NET 10 SDK.
- Node.js LTS (build dan test ekstensi; tanpa dependency npm).
- Visual Studio 2022 / VS Code + Cline (untuk pengembangan dengan agen AI).
- Akun admin di PC uji (untuk instalasi Service dan policy ekstensi).

## Cara Build

```powershell
dotnet restore
dotnet build --configuration Debug
dotnet test --no-build --configuration Debug
dotnet build --configuration Release
dotnet test --no-build --configuration Release
node src/Extension/build.cjs
node --test tests/Extension.Tests/
```

Binary hasil build:

- `src/WorkPulse.Service/bin/Release/net10.0/WorkPulseService.exe`
- `src/WorkPulse.Agent/bin/Release/net10.0/WorkPulseAgent.exe`

Ekstensi hasil build berada di `src/Extension/dist/{chrome,edge,firefox}`.
Dokumen ekstensi (arsip, sebagian tidak berlaku — lihat koreksi di
file itu): `docs/DEVELOPMENT-BROWSER.md`.

## Struktur Direktori

```text
.
├── .github/
│   ├── ISSUE_TEMPLATE/          # bug_report.md, feature_request.md
│   ├── workflows/ci.yml         # dotnet build + dotnet test (windows-latest)
│   └── pull_request_template.md
├── src/
│   ├── WorkPulse.Service/          # Windows Service (Session 0)
│   ├── WorkPulse.Agent/            # Agen sesi pegawai + collector Windows
│   ├── WorkPulse.Core/   # Domain, rollover, serializer, JSON writer
│   └── Extension/
│       ├── shared/              # Logic background, snapshot, dan Meet observer
│       ├── chrome/              # Manifest/bootstrap Chrome
│       ├── edge/                # Manifest/bootstrap Edge
│       ├── firefox/             # WebExtension Firefox
│       ├── native-host/         # Template manifest development per browser
│       ├── build.cjs            # Build/validasi paket ke dist
│       └── register-dev.ps1     # Registrasi HKCU development, bukan installer
├── tests/
│   ├── WorkPulse.Service.Tests/    # xUnit Service
│   ├── Extension.Tests/         # node:test ekstensi
│   └── WorkPulse.Core.Tests/ # xUnit domain/storage/rollover
├── docs/
│   ├── SRS.md                   # Kebutuhan sistem dan Milestone 3
│   ├── ARCHITECTURE.md          # Desain Core, Agen, Service, dan browser IPC
│   ├── PLAN.md                  # Rencana Milestone 4 (arsip)
│   ├── BROWSER-IPC.md           # Protokol ekstensi → Agen v1 (desain, tidak diimplementasikan di sisi host/Agen)
│   ├── DEVELOPMENT-BROWSER.md   # Registrasi dev + checklist uji Windows (sebagian tidak berlaku, lihat koreksi di file itu)
│   ├── JSON-SCHEMA.md           # Kontrak final JSON v1
│   └── example-2026-12-18.json  # Contoh JSON satu hari (data fiktif)
├── .clinerules                  # Standar proyek untuk Cline
├── .gitignore
├── CONTRIBUTING.md
├── LICENSE                      # MIT
└── workpulse.sln
```

## Rencana Eksekusi (9 Tugas)

> **Koreksi 27 Des 2026 (E-2):** rencana 9 tugas ini adalah rencana
> v1/Milestone 3. Tugas 8 (paket instalasi) tidak dapat dijalankan apa
> adanya — proyek `Installer`/`NativeHost` dihapus di `98c1081`; MSI v2
> adalah Fase 3.1 plan deploy (`README-deploy.md`). Tugas 4/5/6 sudah
> selesai dan live; server + dashboard live di `deploy-39`.

1. Finalisasi struktur JSON → 2. Port Agen ke C#/.NET → 3. Ekstensi browser
   → 4. Kerangka Windows Service → 5. Service menyalakan & mengawasi Agen
   → 6. Agen → Service → JSON → 7. Pengamanan & ketahanan
   → 8. Paket instalasi → 9. Uji coba di PC berbeda (langkah manusia).

Detail lengkap ada di dokumen rencana proyek. Dikerjakan berurutan;
satu tugas selesai saat Definisi Selesainya terpenuhi.

## Lisensi

MIT — lihat `LICENSE`.
