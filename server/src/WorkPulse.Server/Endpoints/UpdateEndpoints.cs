using Microsoft.Extensions.Logging;
using WorkPulse.Server.Auth;
using WorkPulse.Server.Services;

namespace WorkPulse.Server.Endpoints;

/// <summary>
/// Endpoint update Agent dari server (Fase 3.3, WP-UPD-007):
/// - GET /client/updates/manifest — Bearer client; 404 bila belum ada manifest.
/// - GET /client/updates/package/{version} — Bearer client; stream zip
///   (404 bila tidak ada; Content-Length = ukuran file).
/// - POST /admin/updates/reload — sesi admin + CSRF (middleware), pola sama
///   seperti POST /admin/tokens/reload (WP-UPL-018).
///
/// Dua GET client dibebaskan dari cookie admin oleh AdminAuthMiddleware
/// (IsClientAuthenticated), seperti /ingest dan POST /live; otorisasi Bearer
/// diperiksa di handler ini (TokenStore). GET bukan POST, jadi tidak masuk
/// hitungan rate limit ingest/live (ClientRateLimitMiddleware hanya POST).
/// </summary>
public sealed class UpdateEndpoints
{
    private readonly TokenStore _tokenStore;
    private readonly UpdateManifestStore _manifestStore;
    private readonly ILogger<UpdateEndpoints> _logger;

    public UpdateEndpoints(TokenStore tokenStore, UpdateManifestStore manifestStore, ILogger<UpdateEndpoints> logger)
    {
        _tokenStore = tokenStore ?? throw new ArgumentNullException(nameof(tokenStore));
        _manifestStore = manifestStore ?? throw new ArgumentNullException(nameof(manifestStore));
        _logger = logger ?? throw new ArgumentNullException(nameof(logger));
    }

    /// <summary>Kembalikan manifest.json apa adanya (404 bila belum ada
    /// manifest yang diterbitkan; 500 WP-UPD-007 bila manifest korup).</summary>
    public IResult GetManifest(HttpRequest request)
    {
        if (!IsAuthorized(request))
        {
            // WP-UPL-001: token client tidak valid / belum enroll.
            return Results.Json(new { error = "Unauthorized", code = "WP-UPL-001" }, statusCode: 401);
        }

        if (_manifestStore.LoadError is not null)
        {
            return Results.Json(new { error = "manifest.json tidak bisa dibaca (file korup?).", code = "WP-UPD-007" }, statusCode: 500);
        }

        var manifest = _manifestStore.Manifest;
        if (manifest is null)
        {
            return Results.NotFound(new { error = "Belum ada update yang diterbitkan." });
        }

        return Results.Content(manifest.RawJson, "application/json");
    }

    /// <summary>Stream file WorkPulseAgent.zip untuk versi itu (404 bila
    /// tidak ada; Content-Length = ukuran file, dari PhysicalFileResult).</summary>
    public IResult GetPackage(string version, HttpRequest request)
    {
        if (!IsAuthorized(request))
        {
            // WP-UPL-001: token client tidak valid / belum enroll.
            return Results.Json(new { error = "Unauthorized", code = "WP-UPL-001" }, statusCode: 401);
        }

        var path = _manifestStore.GetPackagePath(version);
        if (path is null || !File.Exists(path))
        {
            return Results.NotFound(new { error = $"Paket update versi '{version}' tidak ada." });
        }

        return Results.File(path, "application/zip", $"WorkPulseAgent-{version}.zip");
    }

    /// <summary>Baca ulang manifest.json dari disk (pola ReloadTokens).
    /// 500 WP-UPD-007 bila manifest korup.</summary>
    public IResult ReloadManifest()
    {
        try
        {
            _manifestStore.Reload();
        }
        catch (InvalidDataException ex)
        {
            _logger.LogError(ex, "Reload manifest.json gagal (WP-UPD-007)");
            return Results.Json(
                new { error = "manifest.json tidak bisa dibaca (file korup?).", code = "WP-UPD-007" },
                statusCode: 500);
        }

        var manifest = _manifestStore.Manifest;
        _logger.LogInformation(
            "manifest.json di-reload: {Version} (WP-UPD-007)",
            manifest?.Version ?? "(belum ada manifest)");
        return Results.Ok(new { ok = true, version = manifest?.Version });
    }

    /// <summary>Validasi Bearer client. Route /client/updates/... tidak
    /// membawa client_id, jadi token dicocokkan ke semua client terdaftar
    /// (TokenStore tidak punya lookup balik token → client; jumlah client
    /// kantor kecil, iterasi ini murah).</summary>
    private bool IsAuthorized(HttpRequest request)
    {
        var authHeader = request.Headers.Authorization.ToString();
        string? token = null;
        if (!string.IsNullOrEmpty(authHeader) && authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            token = authHeader["Bearer ".Length..].Trim();
        }

        if (string.IsNullOrEmpty(token))
        {
            return false;
        }

        foreach (var clientId in _tokenStore.ListClientIds())
        {
            if (_tokenStore.TryValidate(clientId, token, out var isValid) && isValid)
            {
                return true;
            }
        }

        return false;
    }
}
