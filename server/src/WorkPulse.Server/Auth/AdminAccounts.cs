using System.Security.Cryptography;
using WorkPulse.Server.Storage;

namespace WorkPulse.Server.Auth;

/// <summary>
/// Satu akun admin di SQLite (tabel admin_accounts, Fase 2.3/2.9).
/// PasswordHash memakai format PBKDF2 ber-salt (lihat <see cref="PasswordHasher"/>),
/// BUKAN SHA-256 polos seperti hash env lama (M-S4).
/// </summary>
public sealed record AdminAccount(string Username, string PasswordHash, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt);

/// <summary>
/// Hash kata sandi admin ber-salt: PBKDF2-HMAC-SHA256 via Rfc2898DeriveBytes
/// (BCL, tanpa dependensi eksternal baru), garam acak 32 byte, hash 32 byte.
/// Format tersimpan: "pbkdf2:{iterasi}:{garam-base64}:{hash-base64}".
/// Iterasi 600.000 mengikuti anjuran OWASP saat ini untuk PBKDF2-HMAC-SHA256;
/// login admin jarang (bukan per request), jadi biaya ~0,2-0,5 detik per
/// login dapat diterima. Salt berbeda tiap hash — dua akun dengan kata
/// sandi sama tetap punya hash berbeda.
/// </summary>
public static class PasswordHasher
{
    public const int Iterations = 600_000;
    public const int SaltBytes = 32;
    public const int HashBytes = 32;
    private const string Prefix = "pbkdf2";

    public static string Hash(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(SaltBytes);
        var hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, Iterations, HashAlgorithmName.SHA256, HashBytes);
        return $"{Prefix}:{Iterations}:{Convert.ToBase64String(salt)}:{Convert.ToBase64String(hash)}";
    }

    /// <summary>True bila formatnya hash PBKDF2 ber-salt dari <see cref="Hash"/>.</summary>
    public static bool IsSaltedHashFormat(string? stored)
    {
        return stored is not null && stored.StartsWith($"{Prefix}:", StringComparison.Ordinal);
    }

    /// <summary>
    /// Verifikasi kata sandi terhadap hash PBKDF2. False untuk format apa
    /// pun yang bukan PBKDF2 (termasuk hash SHA-256 hex legacy — jalur itu
    /// ditangani AdminAuthService, bukan di sini).
    /// </summary>
    public static bool Verify(string password, string? stored)
    {
        if (string.IsNullOrEmpty(password) || string.IsNullOrEmpty(stored))
        {
            return false;
        }

        var parts = stored.Split(':');
        if (parts.Length != 4 || parts[0] != Prefix
            || !int.TryParse(parts[1], out var iterations) || iterations < 1)
        {
            return false;
        }

        byte[] salt;
        byte[] expectedHash;
        try
        {
            salt = Convert.FromBase64String(parts[2]);
            expectedHash = Convert.FromBase64String(parts[3]);
        }
        catch (FormatException)
        {
            return false;
        }

        var hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, expectedHash.Length);
        return CryptographicOperations.FixedTimeEquals(hash, expectedHash);
    }
}

/// <summary>
/// Akun admin persisten di SQLite + migrasi dari hash env lama (M-S4,
/// Fase 2.3/2.9).
///
/// Migrasi (PENTING — jangan membuat server live fail-closed):
/// - Login TANPA username tetap memakai hash env lama (SHA-256 hex,
///   AdminAuthService) selama flag legacy belum dimatikan. Kata sandi live
///   saat ini terus bisa login sampai admin mengganti password lewat fitur
///   baru.
/// - Ganti password dari sesi legacy: kata sandi baru disimpan sebagai akun
///   DB ber-salt (nama default "admin" bila tidak disebut), lalu flag
///   legacy dimatikan — sejak itu kata sandi lama DITOLAK dan hanya akun
///   DB yang berlaku. Pemulihan darurat (bila kata sandi baru hilang):
///   hapus kunci `admin.legacy_disabled` dari tabel productivity_settings
///   lalu restart server — login env lama hidup lagi (README-deploy.md).
/// - Akun DB dicari tanpa memperhatikan huruf besar/kecil; nama disimpan
///   huruf kecil semua.
/// </summary>
public sealed class AdminAccountService
{
    /// <summary>Kunci productivity_settings: login legacy dimatikan ("1").</summary>
    public const string LegacyDisabledKey = "admin.legacy_disabled";

    public const int MinPasswordLength = 8;
    public const int MaxPasswordLength = 256;
    public const int MinUsernameLength = 3;
    public const int MaxUsernameLength = 64;

    private readonly SqliteStorage _storage;

    public AdminAccountService(SqliteStorage storage)
    {
        _storage = storage ?? throw new ArgumentNullException(nameof(storage));
    }

    /// <summary>Normalisasi nama akun: trim + huruf kecil (pencarian case-insensitive).</summary>
    public static string NormalizeUsername(string username) => username.Trim().ToLowerInvariant();

    /// <summary>Validasi nama akun: 3-64 karakter, huruf/angka/titik/strip/underscore.</summary>
    public static void ValidateUsername(string username)
    {
        if (string.IsNullOrWhiteSpace(username))
        {
            throw new ArgumentException("Nama akun wajib diisi.");
        }

        var normalized = NormalizeUsername(username);
        if (normalized.Length < MinUsernameLength || normalized.Length > MaxUsernameLength)
        {
            throw new ArgumentException($"Nama akun harus {MinUsernameLength}–{MaxUsernameLength} karakter.");
        }

        foreach (var c in normalized)
        {
            var ok = char.IsLetterOrDigit(c) || c is '.' or '-' or '_';
            if (!ok)
            {
                throw new ArgumentException("Nama akun hanya boleh berisi huruf, angka, titik, strip, dan underscore.");
            }
        }
    }

    /// <summary>Validasi kata sandi baru: 8-256 karakter.</summary>
    public static void ValidatePassword(string password)
    {
        if (string.IsNullOrEmpty(password) || password.Length < MinPasswordLength)
        {
            throw new ArgumentException($"Kata sandi minimal {MinPasswordLength} karakter.");
        }

        if (password.Length > MaxPasswordLength)
        {
            throw new ArgumentException($"Kata sandi maksimal {MaxPasswordLength} karakter.");
        }
    }

    public AdminAccount? GetAccount(string username)
    {
        return _storage.GetAdminAccount(NormalizeUsername(username));
    }

    public IReadOnlyList<AdminAccount> ListAccounts() => _storage.ListAdminAccounts();

    /// <summary>Buat akun baru (hash ber-salt). Melempar bila nama sudah ada.</summary>
    public AdminAccount CreateAccount(string username, string password)
    {
        ValidateUsername(username);
        ValidatePassword(password);
        var normalized = NormalizeUsername(username);
        if (_storage.GetAdminAccount(normalized) is not null)
        {
            throw new InvalidOperationException($"Akun '{normalized}' sudah ada.");
        }

        var now = DateTimeOffset.UtcNow;
        var account = new AdminAccount(normalized, PasswordHasher.Hash(password), now, now);
        _storage.UpsertAdminAccount(account);
        return account;
    }

    /// <summary>
    /// Ganti kata sandi akun DB (dipakai sesi akun itu sendiri): kata sandi
    /// lama harus cocok, kata sandi baru disimpan ber-salt. Melempar bila
    /// akun tidak ada atau kata sandi lama salah.
    /// </summary>
    public void ChangeAccountPassword(string username, string currentPassword, string newPassword)
    {
        ValidatePassword(newPassword);
        var normalized = NormalizeUsername(username);
        var account = _storage.GetAdminAccount(normalized)
            ?? throw new InvalidOperationException($"Akun '{normalized}' tidak ditemukan.");
        if (!PasswordHasher.Verify(currentPassword, account.PasswordHash))
        {
            throw new InvalidOperationException("Kata sandi saat ini salah.");
        }

        var updated = account with { PasswordHash = PasswordHasher.Hash(newPassword), UpdatedAt = DateTimeOffset.UtcNow };
        _storage.UpsertAdminAccount(updated);
    }

    /// <summary>
    /// Reset kata sandi akun DB lain oleh admin (dipakai Settings, tanpa
    /// kata sandi lama — admin sudah terautentikasi lewat sesi). Kata sandi
    /// baru disimpan ber-salt. Melempar bila akun tidak ada. TIDAK menyentuh
    /// flag legacy (reset bukan migrasi).
    /// </summary>
    public void ResetAccountPassword(string username, string newPassword)
    {
        ValidatePassword(newPassword);
        var normalized = NormalizeUsername(username);
        var account = _storage.GetAdminAccount(normalized)
            ?? throw new InvalidOperationException($"Akun '{normalized}' tidak ditemukan.");
        var updated = account with { PasswordHash = PasswordHasher.Hash(newPassword), UpdatedAt = DateTimeOffset.UtcNow };
        _storage.UpsertAdminAccount(updated);
    }

    /// <summary>
    /// Hapus akun DB. Akun terakhir TIDAK boleh dihapus (InvalidOperationException)
    /// — selalu sisakan satu akun supaya admin tidak mengunci diri keluar.
    /// Melempar bila akun tidak ada. True bila ada baris yang dihapus.
    /// </summary>
    public bool DeleteAccount(string username)
    {
        var normalized = NormalizeUsername(username);
        if (_storage.GetAdminAccount(normalized) is null)
        {
            throw new InvalidOperationException($"Akun '{normalized}' tidak ditemukan.");
        }

        if (_storage.ListAdminAccounts().Count <= 1)
        {
            throw new InvalidOperationException("Akun admin terakhir tidak bisa dihapus.");
        }

        return _storage.DeleteAdminAccount(normalized);
    }

    /// <summary>
    /// Migrasi dari login legacy (dipakai sesi tanpa username): buat/timpa
    /// akun DB dengan kata sandi baru, lalu matikan login legacy.
    /// Kata sandi env lama TIDAK disimpan di mana pun di sini.
    /// </summary>
    public AdminAccount MigrateLegacyPassword(string username, string newPassword)
    {
        ValidateUsername(username);
        ValidatePassword(newPassword);
        var normalized = NormalizeUsername(username);
        var now = DateTimeOffset.UtcNow;
        var existing = _storage.GetAdminAccount(normalized);
        var account = new AdminAccount(
            normalized,
            PasswordHasher.Hash(newPassword),
            existing?.CreatedAt ?? now,
            now);
        _storage.UpsertAdminAccount(account);
        DisableLegacyLogin();
        return account;
    }

    /// <summary>True bila login via hash env sudah dimatikan (sesudah migrasi).</summary>
    public bool IsLegacyLoginDisabled()
    {
        return _storage.GetProductivitySetting(LegacyDisabledKey) == "1";
    }

    /// <summary>Matikan login via hash env (persist di productivity_settings).</summary>
    public void DisableLegacyLogin()
    {
        _storage.SetProductivitySetting(LegacyDisabledKey, "1");
    }
}
