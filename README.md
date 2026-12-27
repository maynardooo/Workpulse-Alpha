# Aplikasi WorkPulse

Program pencatatan aktivitas PC pegawai (Windows) dengan hasil akhir
**1 file JSON per hari**, disimpan di PC itu sendiri. Tahap ini hanya
pencatatan lokal satu PC — server, dashboard, dan penggabungan data
banyak PC sengaja tidak dibahas.

> **Status: Milestone 3 (ekstensi browser/Tugas 3) terimplementasi.**
> Build/test Debug dan Release serta test JavaScript lulus secara lokal. CI remote
> menunggu push yang disetujui; **DoD Tugas 3 belum selesai** sebelum checklist
> `docs/DEVELOPMENT-BROWSER.md` lulus pada browser Windows nyata. Kontrak output
> tetap `docs/JSON-SCHEMA.md` (JSON v1 final).

## Arsitektur

Tiga komponen, satu tujuan: mencatat aktivitas tanpa bisa dimatikan pegawai.

```mermaid
graph TD
    subgraph "Session 0 (SYSTEM)"
        S[WorkPulseService<br/>Windows Service]
    end
    subgraph "Sesi Pegawai"
        A[WorkPulseAgent<br/>foreground app, idle, dokumen Office, sinyal rapat]
    end
    subgraph "Browser"
        E[Ekstensi<br/>URL tab aktif + sinyal Meet]
    end
    E -->|native messaging| A
    A -->|Named Pipe| S
    S -->|tulis| J["JSON harian<br/>folder admin-only"]
    S -->|awasi & nyalakan lagi| A
```

- **WorkPulseService** — menyala otomatis saat boot, berjalan sebagai SYSTEM,
  mencatat event login/logout/lock/unlock dari Windows, menyalakan Agen di
  sesi pegawai (dan menyalakannya lagi bila ditutup paksa), satu-satunya
  yang menulis file JSON. Hanya bisa dihentikan admin.
- **WorkPulseAgent** — berjalan di sesi pegawai: aplikasi foreground, idle
  (default 15 menit), nama dokumen Word/Excel/PowerPoint, sinyal rapat
  (Zoom mic/kamera, Meet streaming, Capability Access Manager). Mengirim
  data ke Service via Named Pipe, tidak menulis file sendiri.
- **Ekstensi browser** — Manifest V3 (Chrome/Edge) + WebExtension (Firefox).
  Mengirim URL lengkap tab aktif + status streaming Google Meet ke Agen.
  Dipasang otomatis via policy (force-install) agar tidak bisa dicopot
  pegawai — dikerjakan installer (Tugas 8).

Tanpa driver kernel: driver berisiko blue screen, perlu penandatanganan
Microsoft, dan sering diblokir antivirus.

## Prasyarat

- Windows 10/11 (PC pengembangan maupun PC uji).
- .NET 8 SDK.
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

- `src/WorkPulse.Service/bin/Release/net8.0/WorkPulseService.exe`
- `src/WorkPulse.Agent/bin/Release/net8.0/WorkPulseAgent.exe`
- `src/WorkPulse.Agent.NativeHost/bin/Release/net8.0/WorkPulseAgent.NativeHost.exe`

Ekstensi hasil build berada di `src/Extension/dist/{chrome,edge,firefox}`. Petunjuk
registrasi development dan checklist uji Windows: `docs/DEVELOPMENT-BROWSER.md`.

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
│   ├── WorkPulseAgent.NativeHost/ # Adapter native messaging
│   ├── WorkPulse.Browser/ # Kontrak/cache browser IPC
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
│   ├── WorkPulse.Agent.Tests/      # xUnit parser/konfigurasi Agen
│   ├── WorkPulse.Browser.Tests/ # xUnit browser IPC
│   ├── Extension.Tests/         # node:test ekstensi
│   └── WorkPulse.Core.Tests/ # xUnit domain/storage/rollover
├── docs/
│   ├── SRS.md                   # Kebutuhan sistem dan Milestone 3
│   ├── ARCHITECTURE.md          # Desain Core, Agen, Service, dan browser IPC
│   ├── PLAN.md                  # Rencana Milestone 3 (menunggu persetujuan)
│   ├── BROWSER-IPC.md           # Protokol ekstensi → Agen v1
│   ├── DEVELOPMENT-BROWSER.md   # Registrasi dev + checklist uji Windows
│   ├── JSON-SCHEMA.md           # Kontrak final JSON v1
│   └── example-2026-12-18.json  # Contoh JSON satu hari (data fiktif)
├── .clinerules                  # Standar proyek untuk Cline
├── .gitignore
├── CONTRIBUTING.md
├── LICENSE                      # MIT
└── workpulse.sln
```

## Rencana Eksekusi (9 Tugas)

1. Finalisasi struktur JSON → 2. Port Agen ke C#/.NET → 3. Ekstensi browser
   → 4. Kerangka Windows Service → 5. Service menyalakan & mengawasi Agen
   → 6. Agen → Service → JSON → 7. Pengamanan & ketahanan
   → 8. Paket instalasi → 9. Uji coba di PC berbeda (langkah manusia).

Detail lengkap ada di dokumen rencana proyek. Dikerjakan berurutan;
satu tugas selesai saat Definisi Selesainya terpenuhi.

## Lisensi

MIT — lihat `LICENSE`.
