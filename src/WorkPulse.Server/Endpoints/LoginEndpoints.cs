using System.Text.Json;
using WorkPulse.Server.Auth;

namespace WorkPulse.Server.Endpoints;

/// <summary>
/// Login admin tunggal untuk dashboard:
/// - GET /login → redirect 302 ke /login.html (satu sumber halaman login).
/// - POST /login {password} → 200 + cookie sesi HttpOnly bila cocok;
///   401 bila salah; 429 bila IP terkunci (5 gagal / 15 menit).
/// </summary>
public sealed class LoginEndpoints
{
    private readonly AdminAuthService _auth;

    public LoginEndpoints(AdminAuthService auth)
    {
        _auth = auth;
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
            return Results.Json(
                new { error = "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit." },
                statusCode: 429);
        }

        if (!_auth.VerifyPassword(password))
        {
            _auth.RecordFailure(ip);
            return Results.Json(new { error = "Kata sandi salah." }, statusCode: 401);
        }

        _auth.ResetFailures(ip);
        var token = _auth.CreateSession();
        var options = new CookieOptions
        {
            HttpOnly = true,
            SameSite = SameSiteMode.Lax,
            Path = "/",
            Expires = DateTimeOffset.UtcNow.Add(AdminAuthService.SessionLifetime),
            // Secure TIDAK diset: server berjalan HTTP polos di LAN; cookie
            // Secure tidak akan pernah dikirim browser lewat HTTP. Bila suatu
            // saat TLS diaktifkan, set Secure = true di sini.
            Secure = false,
        };
        return Results.Json(new { ok = true }, statusCode: 200)
            .AddCookie(AdminAuthService.CookieName, token, options);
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
