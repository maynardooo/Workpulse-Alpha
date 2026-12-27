# README-deploy — Deploy & Operasi WorkPulse

Panduan deploy dan operasi WorkPulse (client Windows + server Linux
Docker). Dokumen ini dirujuk `server/src/WorkPulse.Server/Auth/AdminAuth.cs:36`
(bagian "Login admin" di bawah) dan `docker-compose.yml` server.

**Status rilis — tag deploy terakhir: `deploy-39` (commit `0f10710`,
27 Desember 2026).** Setiap deploy memperbarui baris ini. Catatan: HEAD
saat ini (`2825294`, job CI server, temuan S-1) belum diberi tag deploy —
deploy berikutnya memakai tag baru, bukan tag lama.

**Keputusan yang memengaruhi deploy ini** (Plan Sampai Layak Deploy,
27 Des 2026): server Linux **tanpa TLS** — hanya dipakai di LAN/Tailscale
(keputusan 0.5); client publish **self-contained** (keputusan 0.7);
perekaman **24/7** (keputusan 0.2); retensi data **90 hari** (keputusan 0.4);
installer **MSI v2 dari nol** (keputusan 0.6, Fase 3.1 — belum ada, lihat
"Yang belum ada" di bawah). Server Windows di luar cakupan.

## Ringkasan sistem

- **Client Windows:** Windows Service `WorkPulseService` (Session 0,
  SYSTEM) mengawasi Agent `WorkPulseAgent.exe` di sesi pengguna; Agent
  melaporkan aplikasi foreground dan keadaan sesi lewat Named Pipe ber-ACL;
  Service satu-satunya penulis/pengirim data
  (`src/WorkPulse.Service/Program.cs:55`, `src/WorkPulse.Service/appsettings.json`).
- **Server Linux:** ASP.NET Core satu container (API + dashboard vanilla
  HTML/JS), JSONL per client sebagai sumber kebenaran, SQLite sebagai
  read-model yang dibangun ulang dari JSONL saat startup
  (`server/src/WorkPulse.Server/Program.cs:42-55`).
- **Dashboard:** Dashboard live, Laporan, PC & Agent; polling 2 detik.
- **Discovery:** client mengumumkan diri lewat UDP broadcast LAN tiap
  60 detik (port 5198); server mencatatnya di `discovered_clients`
  (`server/src/WorkPulse.Server/Services/DiscoveryListener.cs`).
- **Ekstensi browser TIDAK dipakai:** sumber NativeHost dihapus di
  `98c1081`, tidak ada receiver di Agent, server tidak punya kolom
  `url`/`meeting`/`media`. Jangan deploy atau daftarkan ekstensi —
  lihat `docs/DEVELOPMENT-BROWSER.md`.

## Login admin

Server **menolak start** (fail-closed) bila hash kata sandi admin tidak
diset atau tidak valid (`AdminAuth.cs:63`, `Program.cs:70`).
Kata sandi admin **tidak disimpan** — server hanya membaca SHA-256 hex
(64 karakter hex) dari env var dan membandingkannya dengan
`FixedTimeEquals`. Sejak Fase 2.3, akun admin juga bisa memakai hash
ber-salt PBKDF2 yang disimpan di tabel SQLite `admin_accounts`
(`Auth/AdminAccounts.cs`); hash env lama tetap bisa login sampai admin
mengganti kata sandi lewat dashboard (lihat "Ganti kata sandi" di bawah).

**Membuat hash:**

```bash
printf '%s' 'kata-sandi-baru' | sha256sum
# contoh keluaran: 5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8...
```

Set hasilnya sebagai env var `WORKPULSE_ADMIN_PASSWORD_HASH` di compose
(lihat bawah). Jangan pernah menulis kata sandi atau hash ke repo, log,
atau chat.

**Perilaku sesi:**

- Sesi: token acak 32 byte (hex), cookie HttpOnly `wp_admin_session`,
  berlaku 7 hari, disimpan in-memory saja — **restart server = semua
  admin logout** (`AdminAuth.cs:11-16,38-43`).
- Rate limit login: **5 kegagalan per IP per 15 menit**, lalu kunci
  sementara (429 + header `Retry-After`) (`AdminAuth.cs:29-30`,
  `LoginEndpoints.cs:60-68`).
- POST yang mengubah state wajib header `X-CSRF-Token` (token CSRF per
  sesi, diambil dari `GET /csrf`); token salah/hilang → 403
  (`AdminAuth.cs:336`).
- Logout: `POST /logout` (butuh CSRF) mencabut sesi di sisi server.
- Cookie `Secure` default **mati** — hanya nyalakan bila sudah ada TLS
  di depan server; di HTTP polos cookie Secure tidak pernah dikirim
  browser sehingga login mustahil (`Program.cs:69-81`).
- **Ganti kata sandi / buat akun (Fase 2.9, selesai):** di dashboard,
  menu **Akun Admin** — form ganti kata sandi (kata sandi lama wajib
  benar; sukses → hash baru PBKDF2 ber-salt disimpan, login kata sandi
  env lama **dimatikan**, dan sesi sendiri dicabut sehingga harus login
  ulang) dan form buat akun baru (nama 3–64 karakter, kata sandi min.
  8 karakter; akun baru langsung bisa login dengan namanya). Akun
  terdaftar terlihat di halaman yang sama (tanpa hash). **Pemulihan
  bila terkunci:** hapus kunci `admin.legacy_disabled` dari tabel
  `productivity_settings` di SQLite lalu restart container — login
  kata sandi env aktif kembali. Kata sandi yang sudah dibagikan di
  chat harus diganti (audit M-S4).

## Build & tes (sebelum deploy)

Deploy hanya dari commit bertag dan CI hijau (`.github/workflows/ci.yml`:
job client `workpulse.sln` + job server `server/WorkPulse.Server.sln`).

```bash
# Client + tes (.NET 8 SDK, dipin server/global.json: 8.0.428)
dotnet build workpulse.sln --configuration Release
dotnet test workpulse.sln --configuration Release
dotnet format workpulse.sln --verify-no-changes

# Server + tes
dotnet build server/WorkPulse.Server.sln --configuration Release
dotnet test server/WorkPulse.Server.sln --configuration Release

# Tes ekstensi (node:test; tidak masuk solution)
node --test tests/Extension.Tests/
```

## Deploy server Linux (Docker)

### Prasyarat

- Docker Engine + Docker Compose; Linux x64; port **5199 (HTTP)** +
  **5198 (UDP)** tersedia di LAN; disk untuk `./data` + backup.
- Container **harus memakai `network_mode: host`** supaya broadcast UDP
  LAN sampai ke listener discovery — network bridge Docker tidak
  meneruskan broadcast (`server/README.md`, bagian Discovery LAN).

### Image

Build dari direktori `server/` (konteks build adalah `server/`,
lihat `COPY` di `server/Dockerfile`):

```bash
cd server
docker build -t workpulse-server:deploy-40 .
```

- Multi-stage `sdk:8.0` → `aspnet:8.0`; `EXPOSE 8080`;
  `ASPNETCORE_URLS=http://+:8080` di dalam image
  (`server/Dockerfile`).
- Berjalan sebagai user non-root `workpulse` (**uid 999** di dalam
  container). File di volume data harus bisa ditulis uid 999 —
  lihat "Backup & restore" untuk akibatnya bila tidak.
- Tag per-deploy (`workpulse-server:deploy-40`): simpan tag lama untuk
  rollback. Sebelum Fase 4.1, tag yang dipakai adalah
  `workpulse-server:local` (menimpa tag yang sama tiap build).

### Compose

`docker-compose.yml` **belum ada di repo** (hanya ada di host deploy;
memasukkannya ke repo adalah Fase 4.5). Buat file ini di direktori
deploy server:

```yaml
services:
  workpulse-server:
    image: workpulse-server:deploy-40
    network_mode: host
    environment:
      ASPNETCORE_URLS: http://+:5199
      WORKPULSE_DATA_ROOT: /data
      WORKPULSE_TOKENS_FILE: /app/tokens/tokens.json
      WORKPULSE_ADMIN_PASSWORD_HASH: <hash-sha256-64-hex-dari-kata-sandi-admin>
      WORKPULSE_DISCOVERY_PORT: 5198
      # WORKPULSE_COOKIE_SECURE: "false"  # hanya "true" bila sudah ada TLS
    volumes:
      - ./data:/data
      - ./tokens:/app/tokens
    restart: unless-stopped
```

Catatan:

- Dengan `network_mode: host`, **jangan** pakai `ports:` — pemetaan
  port diabaikan; HTTP didengar di 5199 karena
  `ASPNETCORE_URLS=http://+:5199`. Tanpa host networking, discovery
  UDP tidak jalan (server tetap jalan, tapi tidak menemukan PC baru).
- `tokens.json` tinggal di direktori `./tokens/` yang di-mount ke
  `/app/tokens` (bukan single-file mount) sejak Fase 3.2:
  rotasi/pencabutan/penerbitan token dari dashboard **menulis** file ini
  (tulis atomik temp→rename, `TokenStore.cs`). Single-file mount
  (`./tokens.json:/app/tokens.json`) TIDAK bisa di-rename — rename gagal
  `IOException: Device or resource busy` (ditemukan live Fase 3.2;
  mount `:ro` juga gagal 500, WP-UPL-019). Direktori `./tokens/` harus
  bisa ditulis uid 999 (`sudo chown 999:999 tokens`); Dockerfile juga
  `chown workpulse:workpulse /app` (file sementara dibuat di direktori
  yang sama). Setelah tulis pertama berhasil, `tokens.json` di host
  dimiliki uid 999 — edit manual butuh sudo; kelola lewat dashboard.
- Rahasia (hash admin, token client) tidak masuk image/repo — hanya
  lewat env var / file yang di-mount.

### Env var server

| Variabel | Default | Keterangan (sumber) |
|---|---|---|
| `WORKPULSE_ADMIN_PASSWORD_HASH` | — (wajib) | SHA-256 hex 64 karakter dari kata sandi admin; kosong/tidak valid → server menolak start (`AdminAuth.cs:63`). Hash ini adalah login legacy — tetap berlaku sampai admin mengganti kata sandi lewat dashboard (Fase 2.3/2.9), setelah itu hanya akun ber-hash PBKDF2 yang bisa login |
| `WORKPULSE_DATA_ROOT` | `./data` | Folder data (JSONL + SQLite) (`Program.cs:11`) |
| `WORKPULSE_TOKENS_FILE` | `/app/tokens/tokens.json` | Peta client_id → hash token SHA-256 (`Program.cs:12`) |
| `WORKPULSE_DISCOVERY_PORT` | `5198` | Port UDP listener discovery LAN (`Program.cs:98`) |
| `WORKPULSE_DISCOVERY_ENABLED` | `true` | Listener discovery aktif/tidak (`Program.cs:104`) |
| `WORKPULSE_COOKIE_SECURE` | `false` | Cookie sesi `Secure`; hanya `true` bila ada TLS (`Program.cs:77`) |
| `ASPNETCORE_URLS` | `http://+:8080` (image) | Alamat listen; di host networking set `http://+:5199` (`Dockerfile`) |
| `WorkPulse:CookieSecure` | `false` | Sama dengan `WORKPULSE_COOKIE_SECURE`, via appsettings (`server/appsettings.json`) |
| `WorkPulse:DataRoot` / `WorkPulse:TokensFile` | — | Sama dengan env var di atas, via appsettings (`Program.cs:11-12`) |

### Verifikasi server

```bash
curl http://<server>:5199/health            # {"status":"ok"}
curl http://<server>:5199/clients           # tanpa login -> 401
# Login lewat browser di http://<server>:5199/login, lalu:
curl http://<server>:5199/clients -b cookie.txt   # 200, daftar client
curl http://<server>:5199/clients/discovered     # PC terdeteksi di LAN
```

Halaman lindung tanpa login dialihkan ke `/login` (302). Periksa juga
header `Content-Security-Policy` dan `X-Frame-Options: DENY`
(`Program.cs:134-143`). **Jebakan verifikasi:** curl tanpa login ke
`/`, `/styles.css`, `/index.html` mengembalikan 302 dengan body kosong —
verifikasi file yang disajikan harus dengan sesi login.

## Enrollment client baru

Dua langkah — sisi server dulu, lalu sisi client. Token client
**tidak punya masa berlaku**. Rotasi dan pencabutan token tersedia
sejak Fase 2.4 lewat dashboard (menu **Akun Admin** → Token enrollment
PC) atau API admin (`POST /admin/tokens/rotate`, `/revoke`,
`/reload`); simpan token baik-baik, jangan tulis di log/repo —
token baru hanya ditampilkan sekali setelah rotasi.

**1. Sisi server — terbitkan token** (sejak Fase 3.2, lewat dashboard
atau API admin; prosedur manual di bawah hanya darurat):

- Dashboard: menu **Akun Admin** → Token enrollment PC → tombol
  **Terbitkan token PC baru** (client_id baru dibangkitkan sebagai GUID).
  Token ditampilkan sekali — salin sekarang.
- API admin (butuh sesi admin + CSRF): `POST /admin/tokens/issue`
  dengan body `{}` (GUID baru) atau `{"client_id": "<id>"}` — menjawab
  201 `{client_id, token}`; client sudah terdaftar → 409 `WP-UPL-019`
  (pakai rotasi, bukan issue ulang).

Darurat (bila dashboard/API tidak bisa diakses), prosedur manual
(`server/README.md`):

```bash
CLIENT_ID=$(uuidgen | tr '[:upper:]' '[:lower:]')
TOKEN=$(openssl rand -hex 16)
HASH=$(printf '%s' "$TOKEN" | sha256sum | cut -d' ' -f1)
python3 -c "import json; p='tokens/tokens.json'; d=json.load(open(p)) if __import__('os').path.exists(p) else {}; d['$CLIENT_ID']='$HASH'; json.dump(d, open(p,'w'), indent=2)"
```

Server hanya menyimpan **hash** SHA-256 token, bukan tokennya
(`TokenStore.cs`). `tokens.json` yang hilang = semua client 401
diam-diam; yang korup = semua endpoint 500 sejak request pertama
(WP-DB-001, lihat `docs/ERROR-CODES.md`). Validasi file sebelum
deploy (JSON object, semua value string). Setelah menambah entri
manual, muat ulang tanpa restart lewat dashboard (Akun Admin) atau
`POST /admin/tokens/reload` (butuh sesi admin + CSRF); entri yang
tidak valid dilewati dengan LogWarning, bukan gagal total.

Aturan reinstall: PC yang di-install ulang mendapat `client_id` baru —
histori lama tidak ikut pindah.

**2. Sisi client — daftarkan token ke PC** (sekali saat instalasi,
butuh admin; menulis token terproteksi DPAPI + mengaktifkan uploader):

```powershell
WorkPulseService.exe enroll --server-url http://<server>:5199 --client-id <id> --token <token>
```

(`src/WorkPulse.Service/Program.cs:17,163-180`; auth dir default
`C:\ProgramData\WorkPulse\Auth\`). Lalu restart Service. Uploader
nonaktif secara default (`"Enabled": false` di
`src/WorkPulse.Service/appsettings.json`) sampai enroll berhasil.

## Deploy client Windows

### Prasyarat

- Windows 10/11 64-bit; hak admin; akses LAN ke server.
- Tidak perlu instal .NET Runtime di PC (publish self-contained,
  keputusan 0.7).

### Publish & instal

Publish **harus flat** ke satu direktori instalasi — publish ke
subfolder `Service\`/`Agent\` membuat Service tetap menjalankan
binari lama tanpa error apa pun (pelajaran deploy 21 Des 2026):

```powershell
# Di mesin build (viculus), dari root repo:
dotnet publish src/WorkPulse.Service -c Release -r win-x64 --self-contained -o <staging-flat>
dotnet publish src/WorkPulse.Agent -c Release -r win-x64 --self-contained -o <staging-flat>
```

Lalu, di PC target (via SSH/scp dari viculus):

```powershell
# Instal pertama: buat Service (sekali saja)
sc.exe create WorkPulseService binPath= "C:\Program Files\WorkPulse\WorkPulseService.exe" DisplayName= "WorkPulse Service" start= auto obj= LocalSystem

# Deploy ulang / update: hentikan dulu (tunggu sampai STOPPED;
# Service lama kadang menggantung di STOP_PENDING)
sc.exe stop WorkPulseService
# ... salin isi <staging-flat> ke C:\Program Files\WorkPulse\ (timpa) ...
sc.exe start WorkPulseService
```

Lokasi instalasi default (jangan diubah tanpa mengubah
`appsettings.json`): `C:\Program Files\WorkPulse\`
(`AgentExePath` + `AgentWorkingDir` di
`src/WorkPulse.Service/appsettings.json`). Data client di
`C:\ProgramData\WorkPulse\Data\`, antrean offline di
`C:\ProgramData\WorkPulse\Queue\`.

### Verifikasi client

- `sc.exe query WorkPulseService` → `STATE: RUNNING`.
- Proses `WorkPulseAgent.exe` hidup di sesi pengguna (bukan Session 0).
- PC muncul di dashboard (`/clients`); interval pertama masuk;
  keadaan lock/idle/shutdown tercatat.
- Periksa log (lihat "Lokasi log") — tidak ada error berulang.

### Update client

Sama seperti deploy ulang (stop → salin flat → start → verifikasi).
Update Agent jarak jauh yang didorong server **belum ada**
(Fase 3.3) — sampai ada, update dilakukan per PC dengan cara ini.
Versi binari tidak tercatat di `agent_version` (selalu `1.0.0.0`,
temuan N1-client) — versi yang berlaku adalah **tag git deploy**,
bukan angka di dashboard.

### Rollback client

Simpan hasil publish tiap deploy (folder per tag, mis.
`publish-deploy-39/`). Rollback = deploy ulang tag lama:

```powershell
sc.exe stop WorkPulseService
# ... salin isi publish-<tag-lama> ke C:\Program Files\WorkPulse\ ...
sc.exe start WorkPulseService
# Verifikasi: binari + log menunjukkan versi lama; PC melapor lagi
```

(Prosedur ditulis dulu per plan §9.5 / Fase 3.4; simulasi rollback ke
tag deploy-39 adalah gerbang Fase 3.)

### Uninstall client

```powershell
sc.exe stop WorkPulseService
sc.exe delete WorkPulseService
# Hapus C:\Program Files\WorkPulse\
# Matikan proses WorkPulseAgent.exe yang masih hidup bila ada (taskkill)
```

Data di `C:\ProgramData\WorkPulse\` **tidak** ikut terhapus —
hapus manual bila memang ingin dibuang. Belum ada uninstaller MSI
(MSI v2 adalah Fase 3.1); tidak ada code signing pada binari saat ini.

## Backup & restore

**Belum ada backup terjadwal** (Fase 4.3). Sampai ada, backup manual
sebelum deploy apa pun (Fase 1.2):

```bash
cp -a data data-backup-YYYY-MM-DD
cp -a tokens/tokens.json tokens-backup-YYYY-MM-DD.json
```

Yang dicadangkan: folder `./data` (JSONL per client + `workpulse.db`)
dan `tokens/tokens.json`. JSONL adalah sumber kebenaran — SQLite bisa
dibangun ulang dari JSONL saat startup.

### Restore (teruji Fase 1.2, 27 Des 2026)

```bash
# 1. Salin backup ke direktori restore terisolasi (jangan timpa data live)
cp -a data-backup-YYYY-MM-DD <dir-restore>/data
mkdir -p <dir-restore>/tokens
cp -a tokens-backup-YYYY-MM-DD.json <dir-restore>/tokens/tokens.json

# 2. WAJIB: sesuaikan kepemilikan data dengan user container.
#    Backup diambil dengan `cp -a` sebagai uid 1000, sedangkan container
#    server berjalan sebagai uid 999 (workpulse). Tanpa langkah ini,
#    rebuild gagal: `SQLite Error 8: attempt to write a readonly database`
#    di `SqliteStorage.ClearActivityLines()` — server tetap start tapi
#    data tidak ter-rebuild (WP-DB-002, lihat docs/ERROR-CODES.md).
sudo chown -R 999:999 <dir-restore>/data

# 3. Jalankan container restore dengan <dir-restore> sebagai ./data,
#    lalu verifikasi:
curl http://<server-restore>:5199/health    # 200
curl http://<server-restore>:5199/clients   # menampilkan PC (login dulu)
```

File token **harus bisa ditulis user container** (UID 999 sejak Fase
2.4 — rotasi menulis `tokens.json`): samakan kepemilikannya dengan
data (`sudo chown 999:999 <dir-restore>/tokens <dir-restore>/tokens/tokens.json`) atau rotasi
gagal 500 (WP-UPL-019).
Setelah restore terbukti, barulah arahkan compose live ke data hasil
restore (atau salin kembali dengan `cp -a` + `chown` yang sama).

Retensi data 90 hari sudah diputuskan (keputusan 0.4), tapi
penghapusan otomatis (sweep) **belum diimplementasikan** (Fase 1.4) —
sampai ada, data lama tidak terhapus sendiri.

## Rollback server

```bash
git checkout deploy-39        # tag lama yang mau dikembalikan
cd server && docker build -t workpulse-server:deploy-39 .
docker compose down && docker compose up -d   # recreate dari image lama
```

Data aman selama `./data` tidak disentuh. **Salin `data` +
`tokens/tokens.json` manual sebelum deploy apa pun** (lihat "Backup &
restore"). Simulasi rollback server adalah gerbang Fase 4.6.

## Lokasi log & data

| Lokasi | Isi |
|---|---|
| Server: `docker logs <container>` (stdout) | Log server (ASP.NET Core default; **tanpa** file log — server tidak memakai Serilog) |
| Client Service: `<install>\logs\workpulse-service-.log` | Log Service, rolling harian, 30 file dipertahankan (`src/WorkPulse.Service/Program.cs:31-36`) |
| Client Agent: `C:\ProgramData\WorkPulse\Logs\Agent\agent-.log` | Log Agent, rolling harian, 30 file (`src/WorkPulse.Agent/Program.cs:19-33`) |
| Agent fallback: `%TEMP%\workpulse-agent-fallback.log` | Log Agent bila direktori log utama gagal dibuat (`Program.cs:38-50`) |
| Data client: `C:\ProgramData\WorkPulse\Data\` | JSONL harian per PC |
| Antrean offline Agent: `C:\ProgramData\WorkPulse\Queue\agent-queue.jsonl` | Transisi yang belum terkirim ke Service |
| Data server: `./data/` | JSONL per client + `workpulse.db` (SQLite read-model) |
| Token server: `./tokens/tokens.json` (direktori `./tokens/` di-mount ke `/app/tokens`) | Peta client_id → hash token (di-mount read-write sejak Fase 2.4; rotasi butuh tulis) |

Batasan yang diketahui: log Service/Agent dibatasi jumlah file (30),
bukan ukuran — satu file log bisa membengkak (Fase 2.6 menambahkan
batas ukuran). Log Agent mengandung judul jendela (temuan N1-priv) —
jangan bagikan log mentah ke luar tim.

## Verifikasi pasca-deploy (gerbang)

Setelah deploy apa pun (client dan/atau server), luluskan ini sebelum
menyatakan selesai (plan §9.6):

1. `/health` 200; login 200; `/clients` tanpa login 401; `/` tanpa
   login 302 ke `/login`.
2. PC tes melapor; interval pertama masuk; `/live` bergerak.
3. Tidak ada restart loop; tidak ada 500 tanpa `correlation_id`;
   skor Laporan ≤ 100%.
4. Backup terbaru ada; rollback (tag lama) sudah ditulis di atas.

## Yang belum ada (TODO — lihat plan)

- **MSI v2 dari nol** (Fase 3.1, keputusan 0.6) — instalasi saat ini
  publish-flat + `sc.exe create`; tidak ada code signing.
- **Rotasi token enrollment** (Fase 2.4, selesai) + pencabutan token +
  reload tanpa restart.
- **Backup terjadwal + restore otomatis** (Fase 4.3); **sweep retensi
  90 hari** (Fase 1.4); **HEALTHCHECK** di Dockerfile (Fase 4.2);
  **tag image per-deploy** yang formal (Fase 4.1);
  **`docker-compose.yml` masuk repo** (Fase 4.5).
- **Update Agent jarak jauh dari server** (Fase 3.3).
- **Ganti password / buat akun admin di dashboard** (Fase 2.9,
  selesai): menu Akun Admin, hash PBKDF2 ber-salt (Fase 2.3).
- **Rate limit ingest + live** (Fase 2.2, selesai): ingest 60/menit/
  client, live 120/menit/client, gabungan 600/menit/IP → 429
  (WP-AUTH-009).
- **TLS**: diputuskan tanpa TLS, batas LAN/Tailscale tertulis
  (keputusan 0.5) — jangan expose server ke internet.

Dokumen terkait: `server/README.md` (endpoint, format ingest,
discovery), `docs/ERROR-CODES.md` (katalog error `WP-<AREA>-<NNN>`),
`docs/ARCHITECTURE.md`, `docs/DISCOVERY.md`, `docs/UPLOADER.md`,
`docs/JSON-SCHEMA.md`.
