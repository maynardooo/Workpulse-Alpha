using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;

namespace WorkPulse.Server.Auth;

/// <summary>
/// Login admin tunggal untuk dashboard (item 5).
///
/// - Kata sandi admin TIDAK disimpan: server hanya membaca SHA256-hex dari
///   env var WORKPULSE_ADMIN_PASSWORD_HASH dan membandingkannya dengan
///   FixedTimeEquals, mengikuti pola TokenStore.
/// - Sesi: token acak 32 byte (hex), disimpan in-memory saja, berlaku 7 hari.
///   Cookie HttpOnly "wp_admin_session". Restart server = semua sesi hangus.
/// - Rate limit login: 5 kegagalan per IP per 15 menit, lalu kunci sementara
///   (429) — mengikuti pola archive (5 failures per IP per 15 min).
/// - FAIL-CLOSED: bila env var kosong / tidak ada / bukan SHA256-hex 64
///   karakter, konstruktor melempar InvalidOperationException dan server
///   MENOLAK START. Jangan pernah berjalan tanpa login.
/// </summary>
public sealed class AdminAuthService
{
    public const string EnvVarName = "WORKPULSE_ADMIN_PASSWORD_HASH";
    public const string CookieName = "wp_admin_session";
    public static readonly TimeSpan SessionLifetime = TimeSpan.FromDays(7);
    public const int MaxFailures = 5;
    public static readonly TimeSpan FailureWindow = TimeSpan.FromMinutes(15);

    public const string FailClosedMessage =
        "WORKPULSE_ADMIN_PASSWORD_HASH tidak diset atau tidak valid: server menolak start (fail-closed). "
        + "Set env var ke SHA256 hex (64 karakter hex) dari kata sandi admin. "
        + "Cara generate: printf '%s' 'kata-sandi' | sha256sum. "
        + "Lihat README-deploy.md bagian 'Login admin'.";

    private readonly string _passwordHashHex;
    private readonly ConcurrentDictionary<string, DateTimeOffset> _sessions = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, List<DateTimeOffset>> _failures = new(StringComparer.Ordinal);

    /// <summary>Baca hash dari env var. Melempar bila kosong/tidak valid (fail-closed).</summary>
    public AdminAuthService()
        : this(Environment.GetEnvironmentVariable(EnvVarName))
    {
    }

    /// <summary>Konstruktor untuk tes: hash diberikan langsung (tetap divalidasi formatnya).</summary>
    internal AdminAuthService(string? passwordHashHex)
    {
        if (string.IsNullOrWhiteSpace(passwordHashHex)
            || passwordHashHex.Length != 64
            || !passwordHashHex.All(c => Uri.IsHexDigit(c)))
        {
            throw new InvalidOperationException(FailClosedMessage);
        }

        _passwordHashHex = passwordHashHex.ToLowerInvariant();
    }

    /// <summary>SHA256-hex (huruf kecil) dari sebuah kata sandi. Dipakai tes untuk
    /// meng-generate hash dari password test di dalam tes itu sendiri.</summary>
    public static string HashPassword(string password)
    {
        var hashBytes = SHA256.HashData(Encoding.UTF8.GetBytes(password));
        return Convert.ToHexString(hashBytes).ToLowerInvariant();
    }

    /// <summary>Bandingkan kata sandi dengan hash yang disimpan (FixedTimeEquals, pola TokenStore).</summary>
    public bool VerifyPassword(string? password)
    {
        if (string.IsNullOrEmpty(password))
        {
            return false;
        }

        var candidateHex = HashPassword(password);
        return CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(candidateHex),
            Encoding.UTF8.GetBytes(_passwordHashHex));
    }

    /// <summary>Buat sesi baru, kembalikan tokennya. Berlaku 7 hari.</summary>
    public string CreateSession()
    {
        var tokenBytes = RandomNumberGenerator.GetBytes(32);
        var token = Convert.ToHexString(tokenBytes).ToLowerInvariant();
        _sessions[token] = DateTimeOffset.UtcNow.Add(SessionLifetime);
        return token;
    }

    /// <summary>Validasi token sesi dari cookie. Sesi kedaluwarsa dibuang.</summary>
    public bool ValidateSession(string? token)
    {
        if (string.IsNullOrEmpty(token))
        {
            return false;
        }

        if (!_sessions.TryGetValue(token, out var expires))
        {
            return false;
        }

        if (expires <= DateTimeOffset.UtcNow)
        {
            _sessions.TryRemove(token, out _);
            return false;
        }

        return true;
    }

    /// <summary>Apakah IP ini terkunci (sudah 5 gagal dalam 15 menit terakhir)?</summary>
    public bool IsLocked(string ip)
    {
        PruneFailures(ip);
        return _failures.TryGetValue(ip, out var list) && list.Count >= MaxFailures;
    }

    /// <summary>Sisa detik sampai kunci terbuka (untuk header Retry-After).</summary>
    public int LockedRetryAfterSeconds(string ip)
    {
        if (!_failures.TryGetValue(ip, out var list) || list.Count == 0)
        {
            return (int)FailureWindow.TotalSeconds;
        }

        var oldest = list.Min();
        var remaining = oldest.Add(FailureWindow) - DateTimeOffset.UtcNow;
        return Math.Max(1, (int)Math.Ceiling(remaining.TotalSeconds));
    }

    /// <summary>Catat satu kegagalan login dari IP ini.</summary>
    public void RecordFailure(string ip)
    {
        PruneFailures(ip);
        _failures.AddOrUpdate(ip,
            _ => new List<DateTimeOffset> { DateTimeOffset.UtcNow },
            (_, list) => { lock (list) { list.Add(DateTimeOffset.UtcNow); } return list; });
    }

    /// <summary>Hapus semua kegagalan IP ini (dipanggil saat login berhasil).</summary>
    public void ResetFailures(string ip) => _failures.TryRemove(ip, out _);

    private void PruneFailures(string ip)
    {
        if (!_failures.TryGetValue(ip, out var list))
        {
            return;
        }

        var cutoff = DateTimeOffset.UtcNow - FailureWindow;
        lock (list)
        {
            list.RemoveAll(t => t < cutoff);
        }
    }
}

/// <summary>
/// Middleware auth admin untuk SEMUA route + file statis, kecuali:
/// - /health (health check tetap terbuka),
/// - GET /login, POST /login, dan GET /login.html (halaman login),
/// - endpoint client yang punya auth Bearer-nya sendiri via TokenStore
///   (POST /ingest/..., POST /live/..., GET /clients/{id}/config) — ini
///   TIDAK boleh diblokir cookie admin, karena Service/Agent di PC client
///   tidak punya cookie admin; mereka sudah diautentikasi token client.
///   Keputusan sadar: memblokir /ingest akan mematikan seluruh monitoring.
///
/// Tanpa cookie sesi yang valid:
/// - route API dashboard (/clients..., /config) → 401 JSON (kontrak untuk
///   app.js: apiFetch mengarahkan ke /login saat menerima 401),
/// - sisanya (/, file statis) → redirect 302 ke /login.
/// </summary>
public sealed class AdminAuthMiddleware
{
    private readonly RequestDelegate _next;
    private readonly AdminAuthService _auth;

    public AdminAuthMiddleware(RequestDelegate next, AdminAuthService auth)
    {
        _next = next;
        _auth = auth;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path.Value ?? string.Empty;

        if (IsPublic(path, context.Request.Method)
            || IsClientAuthenticated(path, context.Request.Method)
            || _auth.ValidateSession(context.Request.Cookies[AdminAuthService.CookieName]))
        {
            await _next(context);
            return;
        }

        // Route API dashboard → 401 JSON (kontrak 401 untuk apiFetch).
        if (path.StartsWith("/clients", StringComparison.OrdinalIgnoreCase)
            || path.StartsWith("/config", StringComparison.OrdinalIgnoreCase)
            || path.StartsWith("/rules", StringComparison.OrdinalIgnoreCase)
            || path.StartsWith("/inventory", StringComparison.OrdinalIgnoreCase))
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            context.Response.ContentType = "application/json";
            await context.Response.WriteAsync("""{"error":"Unauthorized"}""");
            return;
        }

        // Halaman / file statis → arahkan ke halaman login.
        context.Response.Redirect("/login");
    }

    private static bool IsPublic(string path, string method)
    {
        if (path.Equals("/health", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (path.Equals("/login", StringComparison.OrdinalIgnoreCase)
            && (HttpMethods.IsGet(method) || HttpMethods.IsPost(method)))
        {
            return true;
        }

        // Aset halaman login (login.html mandiri: CSS + JS inline, tanpa
        // aset eksternal; hanya file ini yang dibuka).
        if (path.Equals("/login.html", StringComparison.OrdinalIgnoreCase)
            && HttpMethods.IsGet(method))
        {
            return true;
        }

        return false;
    }

    private static bool IsClientAuthenticated(string path, string method)
    {
        // POST /ingest/{clientId}/{artifactType}/{date} — auth Bearer (TokenStore).
        if (path.StartsWith("/ingest/", StringComparison.OrdinalIgnoreCase)
            && HttpMethods.IsPost(method))
        {
            return true;
        }

        // POST /live/{clientId} — auth Bearer (TokenStore).
        if (path.StartsWith("/live/", StringComparison.OrdinalIgnoreCase)
            && HttpMethods.IsPost(method))
        {
            return true;
        }

        // GET /clients/{id}/config — auth Bearer (TokenStore), dipakai Agent.
        if (path.EndsWith("/config", StringComparison.OrdinalIgnoreCase)
            && HttpMethods.IsGet(method))
        {
            return true;
        }

        return false;
    }
}
