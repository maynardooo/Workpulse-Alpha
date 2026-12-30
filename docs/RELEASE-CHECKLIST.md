# Checklist Rilis — Reset Manifest Update (v1.0.0)

> Dokumen ini bagian dari rekomendasi bersama blocker 6 (WP-UPD-005).
> Manifest adalah **data server**, bukan kode repo: ia dibaca dari disk
> (`<data>/updates/manifest.json`) dan tidak ikut ter-version di Git.
> Karena itu reset manifest adalah langkah eksplisit di checklist rilis,
> bukan sesuatu yang "ikut" dari commit.

## Aturan penomoran manifest (tetap)

- Setiap rilis (tag `vX.Y.Z`) menerbitkan manifest dengan `version = X.Y.Z`.
- `min_service_version` = versi Service rilis itu — atau lebih rendah bila
  Agent baru memang kompatibel dengan Service lama, TAPI tidak pernah lebih
  tinggi dari Service yang dirilis bersamaan.
- `min_service_version` juga tidak boleh lebih tinggi dari versi Agent yang
  ditawarkan — server menolak manifest seperti itu (validasi di
  `UpdateManifestStore.Parse`; Muat ulang manifest menjawab 500 WP-UPD-007).

## Reset manifest untuk rilis 1.0.0

Ikuti prosedur "Menerbitkan rilis client" di README-deploy.md, dengan
nilai rilis 1.0.0:

1. Publish Agent SAJA, self-contained win-x64, dengan stempel versi 1.0.0:
   `dotnet publish src/WorkPulse.Agent -c Release -r win-x64 --self-contained
   /p:Version=1.0.0 /p:AssemblyVersion=1.0.0 /p:FileVersion=1.0.0
   -o /tmp/wp-agent-1.0.0`
2. Zip isi publish (top level: WorkPulseAgent.exe + runtime) menjadi
   `/tmp/WorkPulseAgent.zip`; hitung `SHA=$(sha256sum ...)` dan
   `SIZE=$(stat -c%s ...)`.
3. Tulis manifest.json untuk 1.0.0 (isi placeholder `<...>` dari langkah 2):

   ```json
   {
     "version": "1.0.0",
     "published_at": "<tanggal-publish-ISO-8601>",
     "agent": {
       "version": "1.0.0",
       "url": "/client/updates/package/1.0.0",
       "sha256": "<sha256-dari-langkah-2>",
       "size_bytes": <ukuran-byte-dari-langkah-2>
     },
     "service": { "version": "1.0.0", "requires_msi": true },
     "min_service_version": "1.0.0"
   }
   ```

   (`published_at` diisi tanggal publish sebenarnya.)
4. Salin paket + manifest ke server rilis (direktori data yang di-mount
   `./data:/data` di docker-compose.yml):
   - paket ke `./data/updates/1.0.0/WorkPulseAgent.zip`
   - manifest ke `./data/updates/manifest.json`
   - simpan juga salinan sha256 di samping zip
     (`WorkPulseAgent.zip.sha256`) untuk verifikasi manual.
5. Muat ulang manifest tanpa restart server: klik "Muat ulang manifest"
   di kartu Update Agent (dashboard), atau
   `POST /admin/updates/reload` (sesi admin + CSRF).
   Jawaban: `{"ok":true,"version":"1.0.0"}`; manifest tidak valid ->
   500 WP-UPD-007 (termasuk `min_service_version` di atas versi Agent).

## Pemeriksaan manifest (wajib)

- Sebelum tag: `manifest.version == <versi rilis>` dan
  `min_service_version <= <versi Service rilis>`.
- Sesudah deploy server rilis: cek log Service client 1.0.0 — tidak boleh
  ada lagi baris `WP-UPD-005`.
- Sesudah rilis: client 1.0.0 yang mengecek update harus mendapat penawaran
  Agent 1.0.0 (atau "tidak diperlukan" bila sudah 1.0.0), bukan penolakan.

## Migrasi client pra-rilis 1.0.44–1.0.48

Client pra-rilis 1.0.44–1.0.48 pindah ke 1.0.0 lewat **satu install MSI
manual**, bukan lewat update server. Alasannya: `MajorUpgrade` MSI menolak
downgrade numerik (1.0.0 < 1.0.44 dari sudut Windows Installer) — jadi
uninstall dulu versi pra-rilisnya, lalu install MSI 1.0.0. Sesudah itu
client 1.0.0 mendapat update Agent berikutnya lewat server seperti biasa.
