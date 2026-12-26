using System.Text.Json;
using Microsoft.Extensions.Logging;
using WorkPulse.Server.Auth;

namespace WorkPulse.Server.Endpoints;

/// <summary>
/// Opsi cookie sesi admin. Secure HANYA true bila aplikasi berjalan di
/// belakang TLS (lihat M-O2): di HTTP polos cookie Secure tidak pernah
/// dikirim browser, jadi dashboard tidak bisa login. Default false —
/// JANGAN ubah jadi true sebelum TLS di LAN aktif. Diatur lewat
/// konfigurasi WorkPulse:CookieSecure atau env WORKPULSE_COOKIE_SECURE.
/// </summary>
public sealed record AdminCookieOptions(bool Secure = false);

/// <summary>
/// Login admin tunggal untuk dashboard:
/// - GET /login → redirect 302 ke /login.html (satu sumber halaman login).
/// - POST /login {password} → 200 + cookie sesi HttpOnly + csrfToken bila
///   cocok; 401 bila salah; 429 bila IP terkunci (5 gagal / 15 menit).
/// - GET /csrf → token CSRF milik sesi saat ini (butuh cookie sesi valid).
/// - POST /logout → cabut sesi (cookie tidak lagi berlaku) + hapus cookie.
/// Login berhasil/gagal, logout, dan IP terkunci dicatat (audit log, M-S6).
/// </summary>
public sealed class LoginEndpoints
{
    private readonly AdminAuthService _auth;
    private readonly ILogger<LoginEndpoints> _logger;
    private readonly AdminCookieOptions _cookieOptions;

    public LoginEndpoints(AdminAuthService auth, ILogger<LoginEndpoints> logger, AdminCookieOptions cookieOptions)
    {
        _auth = auth;
        _logger = logger;
        _cookieOptions = cookieOptions;
    }

    public IResult GetLogin() => Results.Redirect("/login.html");

    public async Task<IResult> HandleLoginAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        var ip = request.HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";

        string? password;
        try
        {
            using var reader = new StreamReader(request.Body);
            var body = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
            using var doc = JsonDocument.Parse(body);
            password = doc.RootElement.TryGetProperty("password", out var prop)
                && prop.ValueKind == JsonValueKind.String
                ? prop.GetString()
                : null;
        }
        catch (JsonException)
        {
            return Results.Json(new { error = "Body JSON tidak valid." }, statusCode: 400);
        }

        if (_auth.IsLocked(ip))
        {
            var retryAfter = _auth.LockedRetryAfterSeconds(ip);
            request.HttpContext.Response.Headers.RetryAfter = retryAfter.ToString();
            _logger.LogWarning("Login admin ditolak (terkunci) dari {Ip}", ip);
            return Results.Json(
                new { error = "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit." },
                statusCode: 429);
        }

        if (!_auth.VerifyPassword(password))
        {
            _auth.RecordFailure(ip);
            _logger.LogWarning("Login admin gagal dari {Ip}", ip);
            return Results.Json(new { error = "Kata sandi salah." }, statusCode: 401);
        }

        _auth.ResetFailures(ip);
        _logger.LogInformation("Login admin berhasil dari {Ip}", ip);
        var token = _auth.CreateSession();
        // Token CSRF sesi: dashboard mengirimnya di header X-CSRF-Token
        // pada POST state-changing (kontrak H-D2).
        _auth.TryGetCsrfToken(token, out var csrfToken);
        var options = new CookieOptions
        {
            HttpOnly = true,
            SameSite = SameSiteMode.Lax,
            Path = "/",
            Expires = DateTimeOffset.UtcNow.Add(AdminAuthService.SessionLifetime),
            // Secure dari konfigurasi (default false): server berjalan HTTP
            // polos di LAN; cookie Secure tidak akan pernah dikirim browser
            // lewat HTTP. Aktifkan hanya bila TLS sudah berjalan.
            Secure = _cookieOptions.Secure,
        };
        return Results.Json(new { ok = true, csrfToken }, statusCode: 200)
            .AddCookie(AdminAuthService.CookieName, token, options);
    }

    /// <summary>
    /// GET /csrf: kembalikan token CSRF milik sesi saat ini, supaya
    /// dashboard (app.js) bisa mendapat token tanpa bergantung pada
    /// login.html — login terjadi di sana dan file itu tidak boleh disentuh
    /// (redesign-nya on hold). Butuh cookie sesi valid: middleware sudah
    /// memvalidasi sesi sebelum sampai ke sini (tanpa cookie → 401 JSON,
    /// seperti route API lain); cabang 401 di sini hanya pengaman bila sesi
    /// kedaluwarsa di antara middleware dan handler.
    /// </summary>
    public IResult HandleGetCsrf(HttpRequest request)
    {
        var token = request.Cookies[AdminAuthService.CookieName];
        if (!_auth.TryGetCsrfToken(token, out var csrfToken) || csrfToken is null)
        {
            return Results.Json(new { error = "Unauthorized" }, statusCode: 401);
        }
        return Results.Json(new { csrfToken });
    }

    /// <summary>
    /// POST /logout: cabut sesi di sisi server (cookie tidak lagi berlaku)
    /// lalu hapus cookie di browser. Idempotent: sesi yang sudah tidak ada
    /// tetap dijawab 200. Dijaga CSRF oleh middleware (butuh X-CSRF-Token).
    /// </summary>
    public IResult HandleLogout(HttpRequest request)
    {
        var ip = request.HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var token = request.Cookies[AdminAuthService.CookieName];
        var revoked = _auth.RevokeSession(token);
        _logger.LogInformation("Logout admin dari {Ip} (sesi dicabut: {Revoked})", ip, revoked);
        request.HttpContext.Response.Cookies.Delete(AdminAuthService.CookieName);
        return Results.Json(new { ok = true }, statusCode: 200);
    }
}

/// <summary>Helper kecil: Results.Json tidak punya AddCookie — tempel cookie ke hasil.</summary>
internal static class LoginResultExtensions
{
    public static IResult AddCookie(this IResult result, string name, string value, CookieOptions options)
    {
        return new CookieResult(result, name, value, options);
    }

    private sealed class CookieResult : IResult
    {
        private readonly IResult _inner;
        private readonly string _name;
        private readonly string _value;
        private readonly CookieOptions _options;

        public CookieResult(IResult inner, string name, string value, CookieOptions options)
        {
            _inner = inner;
            _name = name;
            _value = value;
            _options = options;
        }

        public async Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.Cookies.Append(_name, _value, _options);
            await _inner.ExecuteAsync(httpContext);
        }
    }
}
