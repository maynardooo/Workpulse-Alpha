# README-deploy — Deploy & Operasi WorkPulse

Panduan deploy dan operasi WorkPulse (client Windows + server Linux
Docker). Dokumen ini dirujuk `server/src/WorkPulse.Server/Auth/AdminAuth.cs:36`
(bagian "Login admin" di bawah) dan `docker-compose.yml` server.

**Status rilis — tag deploy terakhir: `deploy-43` (commit `45a5b77`,
27 Desember 2026).** Setiap deploy memperbarui baris ini.

> Server live di joey kini commit `5aae54e` (Fase 3.3 lengkap) —
> belum ditag; tag deploy-42 dipertahankan apa adanya (MSI 1.0.42 cacat,
> tidak pernah dipakai), perbaikannya dirilis sebagai deploy-43.
> Image server live: `workpulse-server:f36543f` (Fase 4, 28 Des 2026 —
> HEALTHCHECK; tag commit, bukan tag deploy; penomoran deploy-44 menunggu).

**Keputusan yang memengaruhi deploy ini** (Plan Sampai Layak Deploy,
27 Des 2026): server Linux **tanpa TLS** — hanya dipakai di LAN/Tailscale
(keputusan 0.5); client publish **self-contained** (keputusan 0.7);
perekaman **24/7** (keputusan 0.2); retensi data **90 hari** (keputusan 0.4);
installer **MSI v2 dari nol** (keputusan 0.6, Fase 3.1 — lihat
"Installer MSI" di bawah). Server Windows di luar cakupan.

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

**Login pertama (install baru):** bila belum ada akun admin sama sekali,
server membuat akun `admin` sebagai Admin utama saat start pertama —
kata sandi awal dari `ADMIN_INITIAL_PASSWORD` bila di-set di `.env`, bila
tidak kata sandi awal default (lihat konstanta DefaultInitialPassword di kode server). Halaman login menampilkan kotak
LOGIN PERTAMA (username + kata sandi awal) dan admin wajib mengganti kata
sandinya di Pengaturan; sesudah diganti, kata sandi awal tidak berlaku lagi.

## Zona waktu server

Template kantor (`docker-compose.yml` di repo root) me-mount
`/etc/localtime` + `/etc/timezone` dari host ke dalam container, jadi
server **ikut zona waktu server kantor secara default** (keputusan
2026-12-30: tetap mount). Zona efektif server = override dashboard bila
ada, kalau tidak zona lokal container (`ServerTime.cs`) — jadi override
via dashboard tetap bisa dan menang atas zona host. Server joey memakai
compose tanpa mount ini: container berjalan **UTC** dan zona diatur
manual lewat dashboard saja.

**Mengatur zona waktu:** login ke dashboard → **Pengaturan** → kartu
**"Zona waktu server"** → pilih zona waktu (mis. `Asia/Makassar` / WITA
untuk kantor Tahuna) → simpan. Override tersimpan di `timezone.json`
(data root server) dan berlaku **tanpa restart** — tampilan waktu
dashboard mengikuti zona yang dipilih. Pilih "auto" (kosongkan override)
untuk kembali ke deteksi zona lokal. Endpoint yang sama:
`POST /admin/timezone` (butuh sesi admin + CSRF).

- **Jam PC client mengikuti jam server secara otomatis:** Agent
  membandingkan jam lokalnya dengan `server_time` dari server; bila
  selisihnya melewati ambang, jam client diatur ke jam server
  (Windows, `SetSystemTime`).
- **Ambang selisih jam default 60 detik** — bila selisih jam PC vs
  server melewati ambang ini, dashboard menandainya (badge di Daftar PC
  + kartu Jam PC di Detail PC). Ambang bisa diubah admin lewat
  `POST /admin/clock-threshold` (1–3600 detik).

## Build & tes (sebelum deploy)

Deploy hanya dari commit bertag dan CI hijau (`.github/workflows/ci.yml`:
job client `workpulse.sln` + job server `server/WorkPulse.Server.sln` +
job `build-msi` untuk MSI, yang hanya jalan pada tag `deploy-*` /
`workflow_dispatch`).

```bash
# Client + tes (.NET 10 SDK, dipin server/global.json: 10.0.405)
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
- **Batas jaringan (tanpa TLS, keputusan 0.5):** server mengikat
  `0.0.0.0:5199` di joey (host network) dan HANYA terjangkau via LAN
  (`192.168.77.155:5199`) dan Tailscale — joey tidak punya IP publik,
  tidak ada port-forward untuk 5199, dan tidak ada route Traefik /
  Cloudflare Tunnel untuk server ini (tidak ada label Traefik di
  container). Terverifikasi 28 Des 2026 (`ss` + tidak ada label
  Traefik + `curl` dari VM ke IP LAN = 000 karena tidak ada rute
  VM→LAN). Bila suatu hari server harus terjangkau dari internet,
  keputusan TLS harus dibuka lagi — jangan expose 5199 tanpa itu.

### Image

Build dari direktori `server/` (konteks build adalah `server/`,
lihat `COPY` di `server/Dockerfile`):

```bash
cd server
docker build -t workpulse-server:<sha-commit> .
```

- Multi-stage `sdk:10.0` → `aspnet:10.0`; `EXPOSE 5199`;
  `ASPNETCORE_URLS=http://+:5199` di dalam image
  (`server/Dockerfile`).
- Berjalan sebagai user non-root `workpulse` (**uid 999** di dalam
  container). File di volume data harus bisa ditulis uid 999 —
  lihat "Backup & restore" untuk akibatnya bila tidak.
- **Tag per-deploy = sha commit** (Fase 4.1): image diberi tag sha
  pendek commit yang kodenya ia bawa (mis. `workpulse-server:5aae54e`
  = image dari commit `5aae54e`). Tag lama disimpan untuk rollback;
  tag `workpulse-server:local` (menimpa tag yang sama tiap build)
  sudah dipensiunkan 28 Des 2026. Skema sha dipakai karena penomoran
  tag deploy (`deploy-44`) masih menunggu keputusan — begitu diputuskan,
  image juga boleh diberi tag deploy yang sama.
- **HEALTHCHECK** (Fase 4.2): `server/Dockerfile` memeriksa
  `GET http://127.0.0.1:5199/health` (butuh `curl`, diinstal di image
  runtime). `docker inspect` menampilkan `Healthcheck`; `docker ps`
  menampilkan `(healthy)`. Catatan: Docker TIDAK me-restart container
  yang tidak sehat secara otomatis — status hanya untuk visibilitas;
  restart saat proses mati ditangani `restart: unless-stopped`.

> **Pin wwwroot DICABUT (Banua Wuhu, 28 Des 2026):** `styles.css` di
> repo kini tema Banua Wuhu dan BOLEH di-deploy — hold Akun Admin sudah
> tidak lagi menahan `styles.css`, karena aturan Akun Admin dibawa
> verbatim dari `5aae54e` di dalam `styles.css` baru (bukti diff di
> `hidden_files/Fase-7-Log.md`). Build image dari `server/` repo
> langsung seperti biasa; tidak ada lagi pin ke `5aae54e`.
> Lihat `hidden_files/Fase-7-Log.md`.
### Compose

`server/docker-compose.yml` **ada di repo** (Fase 4.5) dan joey
men-deploy dari repo — `docker-compose.yml` di joey harus sama dengan
repo (`diff` kosong). Sinkronisasi repo → joey mencakup compose ini
(sebelum Fase 4.5 compose sengaja dikecualikan dari rsync).

```yaml
services:
  workpulse-server:
    build: .
    image: workpulse-server:<sha-commit>
    container_name: workpulse-server
    restart: unless-stopped
    network_mode: host
    environment:
      - ASPNETCORE_URLS=http://+:5199
      - WORKPULSE_DATA_ROOT=/data
      - WORKPULSE_TOKENS_FILE=/app/tokens/tokens.json
      - WORKPULSE_DISCOVERY_PORT=5198
      - WORKPULSE_DISCOVERY_ENABLED=true
      - WORKPULSE_ADMIN_PASSWORD_HASH=${WORKPULSE_ADMIN_PASSWORD_HASH}
      # WORKPULSE_COOKIE_SECURE: "false"  # hanya "true" bila sudah ada TLS
    volumes:
      - ./data:/data
      - ./tokens:/app/tokens
```

Catatan:

- Dengan `network_mode: host`, **jangan** pakai `ports:` — pemetaan
  port diabaikan; HTTP didengar di 5199 karena
  `ASPNETCORE_URLS=http://+:5199`. Tanpa host networking, discovery
  UDP tidak jalan (server tetap jalan, tapi tidak menemukan PC baru).
- **Hash admin TIDAK ada di repo** — compose memakai
  `${WORKPULSE_ADMIN_PASSWORD_HASH}` dan nilai sebenarnya tinggal di
  file `.env` di host deploy saja (`/home/joey/docker/workpulse-server/.env`,
  `chmod 600`, tidak pernah di-commit; `server/.gitignore` mengecualikan
  `.env`). Tanpa `.env` yang benar, server fail-closed (hash tidak
  valid → tolak start). Verifikasi interpolasi tanpa mencetak hash:
  `docker compose config | sed -E 's/(HASH=).*/\1<redacted>/'`.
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
| `WORKPULSE_ADMIN_PASSWORD_HASH` | — (wajib) | SHA-256 hex 64 karakter dari kata sandi admin; kosong/tidak valid → server menolak start (`AdminAuth.cs:63`). Hash ini adalah login legacy — tetap berlaku sampai admin mengganti kata sandi lewat dashboard (Fase 2.3/2.9), setelah itu hanya akun ber-hash PBKDF2 yang bisa login. Nilai dari `.env` di host deploy, tidak di repo (lihat "Compose") |
| `WORKPULSE_DATA_ROOT` | `./data` | Folder data (JSONL + SQLite) (`Program.cs:11`) |
| `WORKPULSE_TOKENS_FILE` | `/app/tokens/tokens.json` | Peta client_id → hash token SHA-256 (`Program.cs:12`) |
| `WORKPULSE_DISCOVERY_PORT` | `5198` | Port UDP listener discovery LAN (`Program.cs:98`) |
| `WORKPULSE_DISCOVERY_ENABLED` | `true` | Listener discovery aktif/tidak (`Program.cs:104`) |
| `WORKPULSE_COOKIE_SECURE` | `false` | Cookie sesi `Secure`; hanya `true` bila ada TLS (`Program.cs:77`) |
| `ASPNETCORE_URLS` | `http://+:5199` (image) | Alamat listen (default image = port deploy; compose mengeset nilai yang sama) (`Dockerfile`) |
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

## Daftar pengecualian (Fase 5)

Daftar pengecualian adalah **kebijakan perusahaan** tentang aplikasi dan
situs yang TIDAK dicatat sama sekali (keputusan Toshi 27 Des 2026):
judul direkam **utuh** (0.1), perekaman **24/7** (0.2), dan ada daftar
pengecualian (0.3) — awalnya perbankan, kesehatan, dan pesan pribadi.
Daftar ini yang menentukan apa yang TIDAK masuk JSONL, SQLite, maupun
live state; isinya diputuskan kantor, bukan teknisi.

**Cara kerja (dua lapis):**

- **Client (penegakan utama):** `StateMachine` di Service menahan
  interval dari aplikasi yang dikecualikan — interval sebelumnya
  ditutup, tidak ada interval baru yang dibuka, dan live state
  mengirim app/title kosong selama aplikasi itu di foreground
  (`src/WorkPulse.Service/StateMachine.cs`, mode excluded).
- **Server (defense-in-depth):** ingest membuang baris yang cocok
  sebelum tulis JSONL/SQLite (dihitung `excluded` di respons), dan
  POST `/live` menggosok app/title yang cocok sebelum disimpan
  (`server/src/WorkPulse.Server/Endpoints/IngestEndpoint.cs`,
  `LiveEndpoints.cs`). Ini melindungi penyimpanan dari client lama
  yang belum mengenal exclusion.

**File:**

| File | Isi |
|---|---|
| `server/exclusions.default.json` (di repo, ikut ke image) | Daftar standar bawaan (seed di bawah) |
| `./data/exclusions.json` (di joey, di-mount `./data:/data`) | Override operator — bila ada, dipakai; bila tidak ada, default yang berlaku |

**Format** (`{"rules":[...]}` — `kind` = `process` atau `title`):

```json
{"rules": [{"kind": "process", "pattern": "WhatsApp.exe"}, {"kind": "title", "pattern": "BRI"}]}
```

- `process`: cocok bila nama proses sama persis setelah normalisasi
  (buang akhiran `.exe`, case-insensitive) — `WhatsApp.exe` cocok
  dengan `whatsapp`, tidak dengan `WhatsAppWeb.exe`.
- `title`: cocok bila judul mengandung kata/frasa setelah normalisasi
  (lowercase, non-alfanumerik → spasi, batas kata) — pola `BRI` cocok
  dengan token `BRI`, TIDAK cocok dengan `Bridge`.

**Propagasi:** server mengirim daftar lewat `GET /clients/{id}/config`
(field `exclusions`, selalu ada); client mengambil ulang tiap
**~30 detik** (`LiveState:ConfigRefreshSeconds`) dan memperbarui
filter-nya. Bila server tidak terjangkau, client tetap menegakkan
daftar default terkompilasinya. Field `exclusions` yang absen/tidak
valid di config tidak merusak apa-apa — daftar lama dipertahankan.

**Cara edit (tanpa restart):** edit `./data/exclusions.json` di joey
lalu simpan — server membaca ulang file itu otomatis saat tandanya
(mtime+ukuran) berubah, dan client menerimanya paling lambat pada
refresh config berikutnya (~30 detik). File yang korup/bentuk salah
→ daftar default dipakai + log error **WP-PRV-001** (sekali per versi
file; lihat `docs/ERROR-CODES.md`). Periksa hasil edit dengan
`GET /clients/{id}/config` (butuh Bearer client) — field `exclusions`
menampilkan daftar efektif.

**Seed list (standar bawaan):** process `WhatsApp.exe`, `Telegram.exe`,
`Signal.exe`, `LINE.exe`; title `WhatsApp Web`, `Telegram Web`, `BCA`,
`KlikBCA`, `myBCA`, `Bank Mandiri`, `Livin`, `BRI`, `BRImo`, `BNI`,
`CIMB`, `Danamon`, `Permata`, `Internet Banking`, `Mobile Banking`,
`BSI`, `Bank Syariah`, `OCBC`, `Maybank`, `Panin`, `BTN`, `Jenius`,
`SeaBank`, `Blu`, `Digibank`, `TMRW`, `GoPay`, `OVO`, `ShopeePay`,
`Halodoc`, `Alodokter`, `BPJS Kesehatan`, `SehatQ`, `KlikDokter`,
`Good Doctor`. `DANA` sengaja tidak masuk (kata umum "dana" terlalu
luas) dan `Discord` tidak masuk (campuran kerja/pribadi — admin bisa
menambah bila diputuskan).

**Keterbatasan pencocokan judul (best-effort):** tab bank dengan judul
yang tidak dikenali tidak akan cocok — nama bank/aplikasi baru harus
ditambahkan ke daftar. Daftar ini hanya menahan pencatatan dari
aplikasi/judul yang dikenali; ia bukan redaksi isi judul yang sudah
tercatat.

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

### Installer MSI (Fase 3.1) — jalur utama

Satu MSI per rilis client, dibangun **di CI `windows-latest`** dari commit
bertag (job `build-msi` di `.github/workflows/ci.yml`):

- **Skema versi: `1.0.<N>`**, N = nomor deploy (tag `deploy-41` →
  `1.0.41`). Versi yang sama dipakai di tiga tempat: `ProductVersion` MSI,
  `AssemblyVersion`/`FileVersion` kedua exe (distempel saat publish), dan
  `agent_version` yang dilaporkan Service ke server — jadi versi terpasang
  bisa dibandingkan dengan versi terbaru lewat `GET /clients/agents`.
- **Manufacturer:** `Adalbert Mayhard Tiwa`.
- **UpgradeCode:** `325BCCD2-92C8-492B-9A4D-168FE9DDC837`
  — **JANGAN PERNAH DIUBAH.** UpgradeCode adalah identitas keluarga
  produk MSI: bila diubah, instalasi versi baru tidak lagi mengenali
  versi lama sebagai upgrade — PC berakhir dengan dua entri WorkPulse
  di Add/Remove Programs dan dua Service yang berebut nama
  `WorkPulseService`. UpgradeCode yang sama juga yang membuat upgrade
  MSI→MSI dan penolakan downgrade bekerja.
- **Layout instalasi:** Service + runtime-nya di
  `C:\Program Files\WorkPulse\` (KeyPath `WorkPulseService.exe`),
  Agent + runtime-nya sendiri di subdirektori
  `C:\Program Files\WorkPulse\Agent\` (`AgentExePath` /
  `AgentWorkingDir` di `appsettings.json` menunjuk ke sana). Agent
  dipisah supaya file runtime-nya bisa ditukar tanpa menyentuh Service
  yang sedang hidup (prasyarat update Agent jarak jauh, Fase 3.3).
- **`appsettings.json` Permanent + NeverOverwrite:** file ini setelah
  enroll berisi identitas PC (`ClientId`, `ServerBaseUrl`, `TokenFile`) —
  upgrade MSI tidak menimpanya, uninstall MSI tidak menghapusnya.
  Identitas PC bertahan melewati upgrade DAN uninstall; penghapusan
  total hanya manual.

#### Mendapatkan MSI

Job `build-msi` jalan otomatis pada **push tag `deploy-*`** (versi dari
tag), atau manual lewat **workflow_dispatch** dengan input `version`
(format `1.0.N` — dipakai untuk menguji job sebelum tagging). Job tidak
jalan pada push biasa ke main. Artifact hasil build:
`WorkPulse-1.0.N-x64.msi` (Actions → run `build-msi` → Artifacts),
retensi 90 hari.

#### Instal

```powershell
msiexec /i WorkPulse-1.0.N-x64.msi /quiet /norestart /l*v install.log
```

Tanpa langkah manual lain — bila muncul dialog/prompt, itu cacat MSI,
bukan langkah runbook. PC baru masih butuh enroll sekali setelah instal
(lihat "Enrollment client baru" langkah 2).

#### Verifikasi client

- `sc.exe query WorkPulseService` → `STATE: RUNNING`.
- Proses `WorkPulseAgent.exe` hidup di sesi pengguna (bukan Session 0).
- PC muncul di dashboard (`/clients`); interval pertama masuk;
  keadaan lock/idle/shutdown tercatat.
- Versi sama di tiga tempat: ARP `DisplayVersion` = `1.0.N`
  (`Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\* |
  Where DisplayName -match WorkPulse`); `FileVersion` kedua exe =
  `1.0.N`; `agent_version` di dashboard = `1.0.N`.
- Periksa log (lihat "Lokasi log") — tidak ada error berulang.

#### Update client (MSI→MSI)

Instal MSI versi baru di atas yang lama — `MajorUpgrade` menghentikan
Service lama, menimpa file (kecuali `appsettings.json` —
`NeverOverwrite`), lalu men-start Service lagi. Identitas + data utuh,
versi dashboard naik. Downgrade (instal MSI lebih lama di atas yang
lebih baru) **ditolak** dengan pesan — itu disengaja.
Update Agent jarak jauh yang didorong server (Fase 3.3): sisi server
sudah ada — manifest + endpoint paket + penanda update di config dan
PC & Agent (lihat "Menerbitkan rilis client" di bawah). Update Service
tetap dilakukan per PC dengan MSI ini; Agent ter-update sendiri dari
server bila updater client sudah terpasang.

#### Menerbitkan rilis client (update Agent dari server, Fase 3.3)

Satu nomor versi untuk satu rilis client: **`1.0.<N>` dengan N = nomor
deploy** (deploy-41 → `1.0.41`) — sama seperti `ProductVersion` MSI.
Rilis Agent diterbitkan ke server dengan menyalin file (BUKAN endpoint
upload — sengaja tidak ada; pola yang sama seperti `tokens.json`):
publish Agent → zip + sha256 → salin ke `./data/updates/` di joey →
`POST /admin/updates/reload`. Lokasi `./data/updates/` ikut ter-backup
bersama data (bukan di image Docker), jadi rilis client tidak butuh
rebuild server. **Jangan terbitkan rilis sebelum updater client
(`ClientUpdateService`) terpasang di Service** — tanpa itu tidak ada
yang mengunduh paketnya; penanda "update available" di dashboard hanya
penanda.

```bash
# Di mesin build (viculus), dari root repo. N = nomor deploy (mis. 41).
N=41
# 1. Publish Agent SAJA, self-contained win-x64, dengan stempel versi.
env -u DOTNET_ROOT /home/joey/.dotnet/dotnet publish src/WorkPulse.Agent \
  -c Release -r win-x64 --self-contained \
  /p:Version=1.0.$N /p:AssemblyVersion=1.0.$N /p:FileVersion=1.0.$N \
  -o /tmp/wp-agent-1.0.$N
# 2. Zip isi publish (zip berisi WorkPulseAgent.exe + runtime-nya di top
#    level; updater mengekstraknya langsung ke direktori Agent\).
#    `zip` tidak ada di viculus — pakai zipfile python3.
python3 -c "import pathlib, zipfile; p = pathlib.Path('/tmp/wp-agent-1.0.$N'); z = zipfile.ZipFile('/tmp/WorkPulseAgent.zip', 'w', zipfile.ZIP_DEFLATED); [z.write(f, f.relative_to(p)) for f in sorted(p.rglob('*')) if f.is_file()]; z.close()"
SHA=$(sha256sum /tmp/WorkPulseAgent.zip | cut -d' ' -f1)
SIZE=$(stat -c%s /tmp/WorkPulseAgent.zip)
echo "sha256=$SHA size=$SIZE"
# 3. Tulis manifest.json untuk rilis ini (sesuaikan version/url/sha256/
#    size_bytes; min_service_version = versi Service tertua yang masih
#    boleh memakai Agent ini — naikkan bila protokol pipe berubah).
cat > /tmp/manifest.json <<'EOF'
{
  "version": "1.0.41",
  "published_at": "2026-12-28T10:00:00+07:00",
  "agent": {
    "version": "1.0.41",
    "url": "/client/updates/package/1.0.41",
    "sha256": "<sha256-dari-langkah-2>",
    "size_bytes": 48234496
  },
  "service": { "version": "1.0.41", "requires_msi": true },
  "min_service_version": "1.0.39"
}
EOF
# 4. Salin paket + manifest ke ./data/updates/ di joey (direktori deploy
#    server — yang di-mount ./data:/data di docker-compose.yml).
scp /tmp/WorkPulseAgent.zip joey:<dir-deploy>/data/updates/1.0.41/WorkPulseAgent.zip
scp /tmp/manifest.json joey:<dir-deploy>/data/updates/manifest.json
#    Simpan juga salinan sha256-nya di samping zip (dipakai verifikasi manual):
echo "$SHA  WorkPulseAgent.zip" | ssh joey "cat > <dir-deploy>/data/updates/1.0.41/WorkPulseAgent.zip.sha256"
# 5. Muat ulang manifest tanpa restart server (butuh sesi admin + CSRF;
#    bisa juga dari dashboard — endpoint ini belum ada tombolnya).
curl -s -X POST http://<server>:5199/admin/updates/reload -H "Cookie: <cookie-sesi>" -H "X-CSRF-Token: <token>"
#    Jawaban: {"ok":true,"version":"1.0.41"}; manifest korup -> 500 WP-UPD-007.
```

Verifikasi: `GET /client/updates/manifest` (Bearer client) mengembalikan
manifest; `GET /clients/{id}/config` membawa `update.available=true`
untuk PC yang versinya lebih lama; halaman PC & Agent menandai PC itu
`update_available=true`. PC yang sudah di versi terbaru tidak membawa
field `update`. Bila `min_service_version` tidak terpenuhi di PC,
updater menolak paket (WP-UPD-005) — terbitkan MSI Service baru dulu.
Bila hash tidak cocok, update ditolak total tanpa penukaran file
(WP-UPD-002); bila Agent baru gagal start, rollback otomatis ke versi
lama (WP-UPD-006). Detail kode error: `docs/ERROR-CODES.md` WP-UPD-001..007.

#### Migrasi satu kali dari instalasi manual `sc.exe` (Dell)

PC yang masih memakai instalasi manual (Service dibuat dengan
`sc.exe create`, instalasi flat satu direktori) harus dimigrasi SEKALI
ke MSI — `ServiceInstall` MSI akan tabrakan bila Service
`WorkPulseService` sudah terdaftar di luar MSI. **Backup dulu, baru
hapus** — urutannya penting:

```powershell
# 1. Backup appsettings.json LAMA (berisi identitas enroll: Uploader.Enabled,
#    ServerBaseUrl, ClientId, TokenFile). Simpan di ProgramData — lokasi ini
#    TIDAK disentuh MSI maupun langkah hapus di bawah.
Copy-Item 'C:\Program Files\WorkPulse\appsettings.json' 'C:\ProgramData\WorkPulse\backup-appsettings-sebelum-msi.json'

# 2. Hentikan + hapus Service manual, lalu hapus folder instalasi lama.
#    Biarkan C:\ProgramData\WorkPulse\ utuh (JSONL, token DPAPI, cursor).
sc.exe stop WorkPulseService   # tunggu STATE: STOPPED
sc.exe delete WorkPulseService
taskkill /IM WorkPulseAgent.exe /F   # bila Agent masih hidup
Remove-Item -Recurse 'C:\Program Files\WorkPulse\'

# 3. Instal MSI (lihat "Instal" di atas).
msiexec /i WorkPulse-1.0.N-x64.msi /quiet /norestart /l*v install.log

# 4. Terapkan kembali HANYA kunci Uploader dari backup ke appsettings.json
#    BARU — JANGAN salin file backup menimpa file baru secara utuh:
#    backup masih berisi AgentExePath/AgentWorkingDir FLAT (tanpa Agent\),
#    sedangkan instalasi MSI menaruh Agent di subdirektori Agent\.
#    Menimpa utuh = Service meluncurkan Agent dari path yang salah.
sc.exe stop WorkPulseService
$cfg = Get-Content 'C:\Program Files\WorkPulse\appsettings.json' | ConvertFrom-Json
$bak = Get-Content 'C:\ProgramData\WorkPulse\backup-appsettings-sebelum-msi.json' | ConvertFrom-Json
$cfg.Uploader.Enabled = $bak.Uploader.Enabled
$cfg.Uploader.ServerBaseUrl = $bak.Uploader.ServerBaseUrl
$cfg.Uploader.ClientId = $bak.Uploader.ClientId
$cfg.Uploader.TokenFile = $bak.Uploader.TokenFile
$cfg | ConvertTo-Json -Depth 10 | Set-Content 'C:\Program Files\WorkPulse\appsettings.json'
sc.exe start WorkPulseService
```

Token DPAPI di `C:\ProgramData\WorkPulse\Auth\token.dat` **tidak
disentuh** selama migrasi dan tetap berlaku — uploader langsung jalan
dengan identitas lama, **tanpa enroll ulang**. Verifikasi: `agent_version`
di dashboard = `1.0.N`, interval baru masuk, tidak ada `AuthProblem`.
Setelah Dell memakai MSI, upgrade berikutnya murni MSI→MSI.

#### Rollback client

Rollback antar-rilis berstempel = instal MSI versi lama. Karena downgrade
langsung ditolak `MajorUpgrade`, urutannya: uninstall MSI yang sedang
terpasang dulu (lihat "Uninstall" — identitas + data bertahan), lalu
instal MSI versi lama. Verifikasi: `agent_version` dashboard kembali ke
versi lama, PC melapor lagi. Simpan artifact MSI tiap deploy (retensi
artifact 90 hari); di luar itu, MSI bisa dibangun ulang dari tag
(`workflow_dispatch` dengan versi `1.0.N` pada commit bertag itu).
Prosedur rollback lengkap + simulasi ke tag deploy-39 adalah gerbang
Fase 3.4. Jalur darurat tanpa MSI: publish flat dari tag lama (lihat
"Jalur darurat" di bawah).

#### Uninstall client

```powershell
msiexec /x WorkPulse-1.0.N-x64.msi /quiet /norestart
# atau dengan ProductCode: msiexec /x {ProductCode} /quiet /norestart
```

Service di-stop + dihapus, semua file di
`C:\Program Files\WorkPulse\` dihapus **kecuali `appsettings.json`**
(Permanent — disengaja, bukan "uninstall tidak bersih"), entri
Add/Remove Programs hilang, dan `C:\ProgramData\WorkPulse\` (JSONL,
token DPAPI, cursor upload, antrean offline) **tidak** dihapus. Instal
ulang MSI → PC kembali melapor **tanpa enroll ulang** (bukti identitas
bertahan). Penghapusan total hanya manual: hapus
`C:\Program Files\WorkPulse\appsettings.json` +
`C:\ProgramData\WorkPulse\` sendiri bila memang ingin dibuang.

### Jalur darurat (publish flat + `sc.exe`, tanpa MSI)

Hanya bila MSI tidak bisa dipakai (mis. rollback ke tag sebelum MSI ada).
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

## Backup & restore

**Backup terjadwal jalan** (Fase 4.3, sejak 28 Des 2026): skrip
`server/scripts/backup-server.sh`, cron harian **03:00 WIB** di joey
(`crontab` user `joey`). Backup manual sebelum deploy apa pun tetap
wajib — jalankan skrip yang sama dengan nama eksplisit:

```bash
./scripts/backup-server.sh backup-pre-deploy-<sha>
```

Yang dicadangkan: folder `./data` (JSONL per client + `workpulse.db`
+ `updates/`) dan `tokens/tokens.json`. JSONL adalah sumber kebenaran —
SQLite bisa dibangun ulang dari JSONL saat startup. `workpulse.db`
disalin lewat `sqlite3 .backup` (konsisten walau server jalan); skrip
memverifikasi `PRAGMA integrity_check` pada salinan dan mencatat
`BACKUP-OK` (nama, ukuran, jumlah file, jumlah baris JSONL). Retensi
backup terjadwal: **14 terbaru** dipertahankan (lebih lama dihapus
otomatis); `backup-pre-deploy-*` dan backup manual lain tidak pernah
dihapus skrip. Restore dari backup terjadwal teruji 28 Des 2026
(container terisolasi, `/health` 200, `activity_lines` = baris JSONL).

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

Retensi data 90 hari sudah diputuskan (keputusan 0.4) dan
penghapusan otomatis (sweep) **sudah jalan** (Fase 1.4,
`server/src/WorkPulse.Server/Services/RetentionService.cs` —
`BackgroundService`, default 90 hari): data lebih lama dari 90 hari
dihapus dari JSONL (sumber kebenaran) dan SQLite.

## Rollback server

Image lama disimpan dengan tag sha-nya (Fase 4.1) — rollback = recreate
dari tag lama, **tanpa rebuild**:

```bash
# 1. Backup dulu (skrip yang sama dengan backup terjadwal)
./scripts/backup-server.sh backup-pre-deploy-rollback-<sha-baru>
# 2. Recreate dari image lama (override sementara; compose repo tidak diubah)
printf 'services:\n  workpulse-server:\n    image: workpulse-server:<sha-lama>\n' > /tmp/wp-rollback-override.yml
docker compose -f docker-compose.yml -f /tmp/wp-rollback-override.yml up -d --no-build
# 3. Verifikasi: /health 200, /clients 401 tanpa login, data mengalir
#    (last_seen bergerak; jumlah baris JSONL hanya bertambah, tidak berkurang)
# 4. Kembali ke depan: hapus override, lalu
docker compose up -d --no-build
rm /tmp/wp-rollback-override.yml
```

Data aman selama `./data` tidak disentuh. **Backup `data` +
`tokens/tokens.json` sebelum deploy apa pun** (lihat "Backup &
restore"). Simulasi rollback server teruji 28 Des 2026 (Fase 4.6:
ke `5aae54e` dan kembali ke depan; data utuh, jumlah baris hanya
bertambah). Bila image lama sudah terhapus (`docker images` tidak
menampilkannya), fallback: checkout commit lama lalu
`docker build -t workpulse-server:<sha-lama> .` dari `server/`
(pin wwwroot sudah dicabut sejak Banua Wuhu — lihat "Image").
## Rollback client

Prosedur lengkap: **`docs/ROLLBACK-CLIENT.md`** (Fase 3.4) — rollback
manual seluruh client ke tag deploy lama (stop → salin publish flat
tag lama → start), dengan verifikasi hash + JSONL + `agent_version`.
Jangan dicampur dengan rollback OTOMATIS updater 3.3 (Agent baru gagal
→ kembali ke Agent lama, tanpa tangan).

Artefak rollback disimpan di luar repo (jangan commit binari):
`~/workspace/workpulse-releases/publish-deploy-<N>/` (+ `SHA256SUMS` +
`VERSION`). Buat dengan skrip **`installer/scripts/save-publish-artifact.sh <tag>`**
(di viculus; pakai worktree, HEAD repo utama tidak pindah).
`publish-deploy-39/` sudah ada (237 file, hash di `VERSION`).

**Status simulasi: SELESAI 27 Des 2026 ~23:40–23:55 WIB (Fase 3.4,
commit `80db2ab`)** — rollback ke deploy-39 berhasil (~39 dtk, hash
cocok, upload diterima) dan kembali ke depan lewat uninstall + instal
ulang MSI 1.0.43 (~67 dtk). Tiga koreksi dokumen dari simulasi sudah
masuk `docs/ROLLBACK-CLIENT.md`.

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
| Token server: `./tokens/tokens.json` (direktori `./tokens/` di-mount ke `/app/tokens`) | Peta client_id → hash token (direktori `./tokens/` di-mount read-write sejak Fase 3.2; rotasi butuh tulis) |

Batasan yang diketahui: log Service/Agent dibatasi jumlah file (30),
bukan ukuran — satu file log bisa membengkak (Fase 2.6 menambahkan
batas ukuran). Sejak Fase 5.2, log Service/Agent **tidak lagi**
mengandung judul jendela (temuan N1-priv sudah diperbaiki) — yang
tercatat hanya nama aplikasi, bukan judulnya.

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

- **MSI v2 dari nol** (Fase 3.1, keputusan 0.6, build hijau) —
  instalasi utama sekarang MSI (lihat "Installer MSI" di atas);
  publish-flat + `sc.exe create` tinggal sebagai jalur darurat. Belum
  ada code signing pada MSI/binari. **PERHATIAN (27 Des 2026): MSI dari
  tag deploy-42 CACAT — cabinet `cab1.cab` tidak ter-embed (MSI hanya
  120 KB), tidak bisa diinstal standalone; perbaiki dengan
  `<MediaTemplate EmbedCab="yes" />` di `Package.wxs` lalu build ulang
  + verifikasi ukuran dan `Media.Cabinet` = `#cab1.cab`.**
- **Rotasi token enrollment** (Fase 2.4, selesai) + pencabutan token +
  reload tanpa restart.
- **Sweep retensi 90 hari** (Fase 1.4, sudah jalan). Backup terjadwal
  (Fase 4.3), HEALTHCHECK (Fase 4.2), tag image per-deploy (Fase 4.1),
  dan `docker-compose.yml` di repo (Fase 4.5) selesai 28 Des 2026.
- **Update Agent jarak jauh dari server** (Fase 3.3, selesai sisi
  server + sisi client: manifest + endpoint paket + penanda update di
  config, `ClientUpdateService` + rollback otomatis; bukti live
  end-to-end menunggu instalasi MSI di Dell).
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
