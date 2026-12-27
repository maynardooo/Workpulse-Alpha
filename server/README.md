# WorkPulse Server (MVP)

Server penerima log WorkPulse: client (PC kantor) mendorong baris JSONL
hasil pencatatan ke server ini lewat HTTPS, server menyimpan per client
dan menyediakan endpoint baca untuk dashboard.

Satu-satunya sumber kebenaran adalah berkas JSONL per client
(`<data_root>/<client_id>/activity_YYYY-MM-DD.jsonl`). SQLite hanya
read-model yang bisa di-rebuild penuh dari JSONL saat startup.

## Prasyarat

- .NET SDK 10.0.405 — dipin lewat `global.json` (rollForward latestFeature).
  Di laptop ini binary-nya di `~/.dotnet/dotnet` (bukan di PATH).

## Menjalankan lokal

```bash
cd "/home/joey/Dokumen/Proj/Workpulse Server"
dotnet run --project src/WorkPulse.Server/WorkPulse.Server.csproj --urls http://localhost:5199
```

Server jalan di port 5199. Data disimpan di `./data/` kecuali diatur
lewat variabel lingkungan.

## Konfigurasi (env var)

| Variabel | Default | Keterangan |
|---|---|---|
| `WORKPULSE_DATA_ROOT` | `./data` | Folder data (JSONL + SQLite per client) |
| `WORKPULSE_TOKENS_FILE` | `/app/tokens/tokens.json` | Peta client_id → hash token SHA256 |
| `WORKPULSE_DISCOVERY_PORT` | `5198` | Port UDP listener discovery LAN |
| `WORKPULSE_DISCOVERY_ENABLED` | `true` | Listener discovery aktif |
| `ASPNETCORE_URLS` | — | Alamat listen, mis. `http://+:5199` |

## Enrollment client baru

Setiap client punya `client_id` (GUID, dibuat sekali saat install dan
disimpan di PC client) dan token rahasia. Server hanya menyimpan
hash SHA256 dari token, bukan tokennya.

```bash
# 1. Buat client_id + token (jalankan di server / tempat aman)
CLIENT_ID=$(uuidgen | tr '[:upper:]' '[:lower:]')
TOKEN=$(openssl rand -hex 16)
echo "client_id: $CLIENT_ID"
echo "token (simpan di client, JANGAN dibagikan ulang): $TOKEN"

# 2. Hitung hash token dan daftarkan ke tokens.json
#    (Sejak Fase 3.2 cara utama adalah dashboard/API:
#    POST /admin/tokens/issue — prosedur manual ini hanya darurat.)
HASH=$(echo -n "$TOKEN" | sha256sum | cut -d' ' -f1)
python3 -c "import json; p='tokens/tokens.json'; d=json.load(open(p)) if __import__('os').path.exists(p) else {}; d['$CLIENT_ID']='$HASH'; json.dump(d, open(p,'w'), indent=2)"
```

Aturan reinstall (keputusan Toshi, sesuai desain): PC yang di-install
ulang mendapat `client_id` baru — histori lama tidak ikut pindah.

## Endpoint

| Endpoint | Keterangan |
|---|---|
| `GET /health` | Health check → `{"status":"ok"}` |
| `POST /ingest/{client_id}/{artifact_type}/{date}` | Terima batch JSONL |
| `GET /clients/{client_id}/config` | Interval live + daftar pengecualian (Bearer client; lihat "Daftar pengecualian") |
| `GET /clients` | Daftar client + `last_seen` |
| `GET /clients/discovered` | Client terdeteksi lewat discovery LAN + `enrolled` |
| `GET /clients/{client_id}/latest` | State terbaru hari ini |
| `GET /clients/{client_id}/timeline?date=YYYY-MM-DD` | Timeline satu hari |

## Discovery LAN

Client WorkPulse mengumumkan dirinya lewat UDP broadcast di LAN setiap
60 detik (port 5198), supaya server menemukannya tanpa enrollment dulu.
Server mencatat setiap pengumuman di tabel `discovered_clients`
(`client_id`, `hostname`, `lan_ip`, `version`, `first_seen`, `last_seen`).

```bash
# Client terdeteksi di LAN (enrolled = client_id ada di tokens.json)
curl $BASE/clients/discovered
```

**Discovery = siapa yang ADA. Token = siapa yang BOLEH upload.** Client
yang terdeteksi tapi belum di-enroll terlihat di daftar ini, tapi
upload-nya tetap ditolak (401) sampai di-enroll sekali. Auto-approve
(server menerbitkan token otomatis saat pertama melihat client) adalah
keputusan terpisah yang BELUM diambil.

Format datagram (JSON, maks 2048 byte):
```json
{"protocol_version":1,"client_id":"11111111-2222-3333-4444-555555555555","hostname":"DESKTOP-MI9EAOU","version":"1.0.0.0","uploader_enabled":false}
```
Parser yang sama ada di sisi client
(`WorkPulse.Service.Uploader.DiscoveryAnnouncement`) — ubah keduanya
kalau format berubah. Datagram yang tidak valid diabaikan diam-diam.

**Docker: container HARUS memakai `network_mode: host`** untuk menerima
broadcast LAN — network bridge Docker tidak meneruskan broadcast ke
container. Karena itu di joey server jalan dengan host networking dan
`ASPNETCORE_URLS=http://+:5199` (port HTTP tetap 5199 di host).

Liveness client hanya dari `last_seen` (waktu upload terakhir yang
berhasil) — tidak ada heartbeat.

### Format ingest

`{artifact_type}` hanya `activity`, `{date}` format `YYYY-MM-DD`.
Header wajib: `Authorization: Bearer <token>`. Body:

```json
{
  "protocol_version": 1,
  "lines": [
    {
      "start": "2026-12-23T04:18:25.0000000+07:00",
      "end": "2026-12-23T04:18:36.7030000+07:00",
      "dur": 11,
      "state": "active_app",
      "app": "chrome.exe",
      "title": "Rain Sounds | YouTube"
    }
  ]
}
```

`state` dikirim sebagai string snake_case (`boot_login_screen`,
`desktop_idle`, `active_app`, `locked`, `sleep_hibernate`, `shutdown`)
— sama persis seperti di berkas JSONL client. Response:

```json
{ "accepted": 1, "duplicates": 0, "rejected": 0, "excluded": 0, "errors": [] }
```

`excluded` (Fase 5.1) = baris valid yang dibuang karena cocok dengan
daftar pengecualian — tidak ditulis ke JSONL/SQLite.

Dedupe: kombinasi `(client_id, start, end, state, app, title)` unik —
batch yang sama dikirim dua kali akan dihitung `duplicates`, bukan
duplikat data. Batas batch: 500 baris (lebih dari itu → 413).

## Daftar pengecualian (Fase 5)

Aplikasi/situs yang tidak dicatat sama sekali (keputusan 0.3). Server
membaca daftar dari `<dataRoot>/exclusions.json` bila ada, bila tidak
dari default bawaan image (`server/exclusions.default.json`, seed:
perbankan, kesehatan, pesan pribadi — lihat README-deploy.md "Daftar
pengecualian"). File override dibaca ulang otomatis tanpa restart;
yang korup → default + log error WP-PRV-001.

`GET /clients/{client_id}/config` (Bearer client) selalu membawa field
`exclusions` — array aturan `{"kind":"process"|"title","pattern":"..."}` —
yang diambil client tiap ~30 detik. Detail format, semantik pencocokan
(process = sama persis setelah normalisasi; title = batas kata), dan
cara edit ada di README-deploy.md.

## Contoh curl

```bash
BASE=http://localhost:5199
TOKEN="token-client-1"

# Health check
curl $BASE/health

# Ingest satu batch (state sebagai string, format asli client)
curl -X POST $BASE/ingest/test-client-1/activity/2026-12-23 \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"protocol_version":1,"lines":[{"start":"2026-12-23T04:18:25.0000000+07:00","end":"2026-12-23T04:18:36.7030000+07:00","dur":11,"state":"active_app","app":"chrome.exe","title":"Rain Sounds | YouTube"}]}'

# Timeline satu hari
curl "$BASE/clients/test-client-1/timeline?date=2026-12-23"

# State terbaru hari ini
curl $BASE/clients/test-client-1/latest

# Daftar client + last_seen
curl $BASE/clients
```

## Docker

```bash
docker build -t workpulse-server .
docker run -d --name workpulse-server \
  -p 5199:5199 \
  -v workpulse-data:/data \
  -v ./tokens:/app/tokens \
  -e WORKPULSE_DATA_ROOT=/data \
  -e WORKPULSE_TOKENS_FILE=/app/tokens/tokens.json \
  workpulse-server
```

Image multi-stage (sdk:10.0 → aspnet:10.0), berjalan sebagai user
non-root `workpulse`, expose 5199, volume `/data`.

> **Di joey (dan di mana pun discovery dipakai): jangan pakai `-p` /
> bridge.** Container harus memakai `network_mode: host` supaya broadcast
> UDP LAN sampai ke listener discovery (lihat compose di paket deploy joey:
> `ASPNETCORE_URLS=http://+:5199`, `WORKPULSE_DISCOVERY_PORT=5198`).

## Verifikasi (gate)

```bash
dotnet test                                            # 29 tes
dotnet format WorkPulse.Server.sln --verify-no-changes # exit 0
dotnet build -c Release /p:RunAnalyzers=true /p:TreatWarningsAsErrors=true
dotnet build -c Release /p:RunAnalyzers=true /p:TreatWarningsAsErrors=true -p:DefineConstants=WINDOWS
```

## Yang TIDAK ada di MVP

Dashboard UI, retention sweep, dan fitur Task 2 (`tag`, `events_*.jsonl`,
`summary_*.json`, `live_state.json`) — hanya slot forward-compat
(kolom `tag` nullable sudah ada sejak hari pertama). Uploader client sudah
dibangun (repo workpulse, `src/WorkPulse.Service/Uploader/`, commit
`99bb4d9`) dan discovery LAN sudah dibangun (client + server).

## Dashboard web

Dashboard disajikan langsung oleh server di `/` (http://192.168.77.155:5199/) — file statis di `src/WorkPulse.Server/wwwroot/` (index.html, styles.css, app.js), gaya Vision UI (dark navy, glass). Isi: 4 kartu statistik (PC terdaftar/online, waktu aktif hari ini, aplikasi teratas), grafik aktivitas per jam, gauge tingkat keaktifan, 5 aplikasi teratas, tabel PC/klien (klik baris = timeline PC), feed aktivitas terakhir, pemilih tanggal + refresh otomatis (10/30/60 dtk). Data diambil dari endpoint baca di atas (same-origin, tanpa token di MVP). Kalau API tidak terjangkau, dashboard menampilkan data contoh + banner.
