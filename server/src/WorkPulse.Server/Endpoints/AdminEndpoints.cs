using System.Text.Json;
using Microsoft.Extensions.Logging;
using WorkPulse.Server.Auth;

namespace WorkPulse.Server.Endpoints;

/// <summary>
/// Endpoint admin khusus (Fase 2.3/2.4/2.9) — SEMUA di balik middleware
/// sesi admin + CSRF (AdminAuthMiddleware: path /admin/... → tanpa sesi
/// 401, POST tanpa X-CSRF-Token 403). Handler di sini tidak mengulang cek
/// sesi; mereka hanya memakai identitas sesi (username) untuk menentukan
/// akun mana yang diubah.
///
/// - GET /admin/accounts — daftar akun (tanpa hash).
/// - POST /admin/accounts {username, password} — buat akun baru.
/// - POST /admin/account/change-password {current_password, new_password,
///   username?} — ganti password sendiri; sesi legacy (tanpa username)
///   memigrasi ke akun DB + mematikan login legacy (Fase 2.3).
/// - GET /admin/tokens — daftar client_id ter-enroll.
/// - POST /admin/tokens/issue {client_id?} — terbitkan token untuk
///   client BARU (Fase 3.2); client_id kosong → GUID baru; duplikat → 409.
/// - POST /admin/tokens/rotate {client_id} — token baru (ditampilkan
///   sekali), token lama langsung dicabut (M-O7).
/// - POST /admin/tokens/revoke {client_id} — cabut token (M-O7).
/// - POST /admin/tokens/reload — baca ulang tokens.json (WP-UPL-018).
///
/// Semua galat validasi memakai kode WP-AUTH-011 (akun) / WP-UPL-019
/// (token); kata sandi dan token TIDAK PERNAH masuk log maupun respons
/// (kecuali token baru hasil rotasi, yang memang harus ditampilkan sekali).
/// </summary>
public sealed class AdminEndpoints
{
    private readonly AdminAuthService _auth;
    private readonly AdminAccountService _accounts;
    private readonly TokenStore _tokenStore;
    private readonly ILogger<AdminEndpoints> _logger;

    public AdminEndpoints(
        AdminAuthService auth,
        AdminAccountService accounts,
        TokenStore tokenStore,
        ILogger<AdminEndpoints> logger)
    {
        _auth = auth ?? throw new ArgumentNullException(nameof(auth));
        _accounts = accounts ?? throw new ArgumentNullException(nameof(accounts));
        _tokenStore = tokenStore ?? throw new ArgumentNullException(nameof(tokenStore));
        _logger = logger ?? throw new ArgumentNullException(nameof(logger));
    }

    // ================= Akun admin (Fase 2.3/2.9) =================

    public IResult ListAccounts()
    {
        var accounts = _accounts.ListAccounts().Select(a => new
        {
            username = a.Username,
            created_at = a.CreatedAt.ToString("O"),
            updated_at = a.UpdatedAt.ToString("O"),
        });
        return Results.Ok(new { accounts });
    }

    public async Task<IResult> CreateAccountAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        string? username;
        string? password;
        try
        {
            using var reader = new StreamReader(request.Body);
            var body = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                return BadAccount("Body JSON harus berupa object.");
            }

            username = GetString(doc.RootElement, "username");
            password = GetString(doc.RootElement, "password");
        }
        catch (JsonException)
        {
            return BadAccount("Body JSON tidak valid.");
        }

        if (string.IsNullOrWhiteSpace(username) || string.IsNullOrEmpty(password))
        {
            return BadAccount("Field 'username' dan 'password' wajib diisi.");
        }

        try
        {
            var account = _accounts.CreateAccount(username, password);
            _logger.LogInformation("Akun admin '{Username}' dibuat (WP-AUTH-011)", account.Username);
            return Results.Json(
                new { username = account.Username, created_at = account.CreatedAt.ToString("O") },
                statusCode: 201);
        }
        catch (ArgumentException ex)
        {
            return BadAccount(ex.Message);
        }
        catch (InvalidOperationException ex)
        {
            // Nama sudah ada — 409 (konflik), bukan 400.
            return Results.Json(new { error = ex.Message, code = "WP-AUTH-011" }, statusCode: 409);
        }
    }

    public async Task<IResult> ChangePasswordAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        string? currentPassword;
        string? newPassword;
        string? bodyUsername;
        try
        {
            using var reader = new StreamReader(request.Body);
            var body = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                return BadAccount("Body JSON harus berupa object.");
            }

            currentPassword = GetString(doc.RootElement, "current_password");
            newPassword = GetString(doc.RootElement, "new_password");
            bodyUsername = GetString(doc.RootElement, "username");
        }
        catch (JsonException)
        {
            return BadAccount("Body JSON tidak valid.");
        }

        if (string.IsNullOrEmpty(currentPassword) || string.IsNullOrEmpty(newPassword))
        {
            return BadAccount("Field 'current_password' dan 'new_password' wajib diisi.");
        }

        var sessionToken = request.Cookies[AdminAuthService.CookieName];
        _auth.TryGetSessionUsername(sessionToken, out var sessionUsername);

        try
        {
            string changedUsername;
            if (!string.IsNullOrEmpty(sessionUsername))
            {
                // Sesi akun DB: hanya akunnya sendiri yang boleh diubah;
                // field username di body diabaikan (tidak bisa mengubah
                // akun orang lain lewat sesi sendiri).
                _accounts.ChangeAccountPassword(sessionUsername, currentPassword, newPassword);
                changedUsername = sessionUsername;
                _auth.RevokeSessionsForUser(sessionUsername);
            }
            else
            {
                // Sesi legacy (hash env): kata sandi saat ini diverifikasi
                // terhadap hash env; kata sandi baru disimpan sebagai akun
                // DB (nama default "admin") dan login legacy dimatikan —
                // sejak ini kata sandi lama DITOLAK (Fase 2.3).
                if (!_auth.VerifyPassword(currentPassword))
                {
                    return Results.Json(new { error = "Kata sandi saat ini salah.", code = "WP-AUTH-011" }, statusCode: 401);
                }

                var target = string.IsNullOrWhiteSpace(bodyUsername) ? "admin" : bodyUsername;
                var account = _accounts.MigrateLegacyPassword(target, newPassword);
                changedUsername = account.Username;
                _auth.RevokeSessionsForUser(null);
                _auth.RevokeSessionsForUser(changedUsername);
            }

            _logger.LogInformation("Kata sandi akun admin '{Username}' diganti (WP-AUTH-011)", changedUsername);
            // Semua sesi akun itu (termasuk sesi saat ini) dicabut — admin
            // harus login ulang dengan kata sandi baru.
            return Results.Ok(new { ok = true, username = changedUsername, requires_relogin = true });
        }
        catch (ArgumentException ex)
        {
            return BadAccount(ex.Message);
        }
        catch (InvalidOperationException ex)
        {
            return Results.Json(new { error = ex.Message, code = "WP-AUTH-011" }, statusCode: 401);
        }
    }

    // ================= Token enrollment (M-O7, Fase 2.4) =================

    public IResult ListTokens()
    {
        return Results.Ok(new { clients = _tokenStore.ListClientIds() });
    }

    public async Task<IResult> RotateTokenAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        var clientId = await ReadClientIdAsync(request, cancellationToken).ConfigureAwait(false);
        if (clientId is null)
        {
            return BadToken("Field 'client_id' wajib diisi.");
        }

        try
        {
            // Token baru dikembalikan SEKALI di respons ini — admin harus
            // menyalinnya sekarang; server tidak menyimpannya dalam bentuk
            // plaintext di mana pun.
            var token = _tokenStore.Rotate(clientId);
            return Results.Ok(new { client_id = clientId, token });
        }
        catch (InvalidOperationException ex)
        {
            return Results.Json(new { error = ex.Message, code = "WP-UPL-019" }, statusCode: 404);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // tokens.json tidak bisa ditulis (mis. mount read-only, atau
            // direktori /app tidak bisa ditulis user container — Fase 3.2)
            // — gagal eksplisit, bukan setengah jalan (WP-UPL-019).
            _logger.LogError(ex, "Rotasi token client '{ClientId}' gagal: tokens.json tidak bisa ditulis", clientId);
            return Results.Json(
                new { error = "Token tidak bisa dirotasi: file token server tidak bisa ditulis.", code = "WP-UPL-019" },
                statusCode: 500);
        }
    }

    public async Task<IResult> IssueTokenAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        // client_id opsional: kosong/tidak ada/body bukan JSON → server
        // membangkitkan GUID baru (format yang sama dengan prosedur manual).
        var clientId = await ReadClientIdAsync(request, cancellationToken).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(clientId))
        {
            clientId = Guid.NewGuid().ToString("D");
        }
        else
        {
            clientId = clientId.Trim();
        }

        try
        {
            // Token baru dikembalikan SEKALI di respons ini — sama seperti
            // rotasi: admin harus menyalinnya sekarang.
            var token = _tokenStore.Register(clientId);
            return Results.Json(
                new { client_id = clientId, token },
                statusCode: 201);
        }
        catch (InvalidOperationException ex)
        {
            // Sudah terdaftar — rotasi adalah jalurnya (WP-UPL-019).
            return Results.Json(new { error = ex.Message, code = "WP-UPL-019" }, statusCode: 409);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Gagal tulis bisa berupa IOException (mis. mount read-only)
            // atau UnauthorizedAccessException (direktori /app tidak bisa
            // ditulis user container — Fase 3.2): gagal eksplisit dengan
            // kode, bukan exception tak tertangani (WP-UPL-019).
            _logger.LogError(ex, "Penerbitan token client '{ClientId}' gagal: tokens.json tidak bisa ditulis", clientId);
            return Results.Json(
                new { error = "Token tidak bisa diterbitkan: file token server tidak bisa ditulis.", code = "WP-UPL-019" },
                statusCode: 500);
        }
    }

    public async Task<IResult> RevokeTokenAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        var clientId = await ReadClientIdAsync(request, cancellationToken).ConfigureAwait(false);
        if (clientId is null)
        {
            return BadToken("Field 'client_id' wajib diisi.");
        }

        try
        {
            if (!_tokenStore.Revoke(clientId))
            {
                return Results.Json(new { error = $"Client '{clientId}' tidak dikenal (belum terdaftar).", code = "WP-UPL-019" }, statusCode: 404);
            }

            return Results.Ok(new { ok = true, client_id = clientId });
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            _logger.LogError(ex, "Pencabutan token client '{ClientId}' gagal: tokens.json tidak bisa ditulis", clientId);
            return Results.Json(
                new { error = "Token tidak bisa dicabut: file token server tidak bisa ditulis.", code = "WP-UPL-019" },
                statusCode: 500);
        }
    }

    public IResult ReloadTokens()
    {
        try
        {
            _tokenStore.Reload();
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or IOException)
        {
            // tokens.json korup (WP-DB-001) — laporkan, jangan crash.
            _logger.LogError(ex, "Reload tokens.json gagal (WP-UPL-018)");
            return Results.Json(
                new { error = "tokens.json tidak bisa dibaca (file korup?).", code = "WP-DB-001" },
                statusCode: 500);
        }

        var count = _tokenStore.ListClientIds().Count;
        _logger.LogInformation("tokens.json di-reload: {Count} client terdaftar (WP-UPL-018)", count);
        return Results.Ok(new { ok = true, clients = count });
    }

    // ================= Helper =================

    private static IResult BadAccount(string message)
    {
        return Results.Json(new { error = message, code = "WP-AUTH-011" }, statusCode: 400);
    }

    private static IResult BadToken(string message)
    {
        return Results.Json(new { error = message, code = "WP-UPL-019" }, statusCode: 400);
    }

    private static string? GetString(JsonElement root, string property)
    {
        return root.TryGetProperty(property, out var prop) && prop.ValueKind == JsonValueKind.String
            ? prop.GetString()
            : null;
    }

    private static async Task<string?> ReadClientIdAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        try
        {
            using var reader = new StreamReader(request.Body);
            var body = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            var clientId = GetString(doc.RootElement, "client_id");
            return string.IsNullOrWhiteSpace(clientId) ? null : clientId;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
