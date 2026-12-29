using System.Text.Json;
using Microsoft.Extensions.Logging;
using WorkPulse.Server.Services;

namespace WorkPulse.Server.Endpoints;

/// <summary>
/// Zona waktu server (fitur waktu v1.0.0):
/// - GET /admin/timezone — zona aktif + jam server (sesi admin; middleware).
/// - POST /admin/timezone {zone_id} — ubah override zona waktu (sesi admin
///   + CSRF via middleware, seperti endpoint /admin/... lain). zone_id null/
///   kosong/"auto" menghapus override (kembali ke deteksi lokal). Zona tidak
///   dikenal → 400.
///
/// Respons memakai snake_case seperti endpoint lain; server_time dalam zona
/// efektif, server_time_utc selalu UTC (patokan sinkronisasi client).
/// </summary>
public sealed class TimeEndpoints
{
    private readonly IServerTime _serverTime;
    private readonly ILogger<TimeEndpoints> _logger;

    public TimeEndpoints(IServerTime serverTime, ILogger<TimeEndpoints> logger)
    {
        _serverTime = serverTime ?? throw new ArgumentNullException(nameof(serverTime));
        _logger = logger ?? throw new ArgumentNullException(nameof(logger));
    }

    public IResult GetTimezone()
    {
        return Results.Ok(TimezoneState());
    }

    public async Task<IResult> SetTimezoneAsync(HttpRequest request)
    {
        string body;
        using (var reader = new StreamReader(request.Body))
        {
            body = await reader.ReadToEndAsync().ConfigureAwait(false);
        }

        string? zoneId;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (!doc.RootElement.TryGetProperty("zone_id", out var zoneIdElement)
                || (zoneIdElement.ValueKind != JsonValueKind.String
                    && zoneIdElement.ValueKind != JsonValueKind.Null))
            {
                return Results.Json(
                    new { error = "Field 'zone_id' wajib diisi (string zona waktu, atau null/\"auto\" untuk deteksi lokal).", code = "WP-TIME-001" },
                    statusCode: 400);
            }

            zoneId = zoneIdElement.ValueKind == JsonValueKind.Null
                ? null
                : zoneIdElement.GetString();
        }
        catch (JsonException)
        {
            return Results.Json(
                new { error = "Body harus JSON valid dengan field 'zone_id'.", code = "WP-TIME-001" },
                statusCode: 400);
        }

        if (!_serverTime.TrySetOverride(zoneId, out var error))
        {
            return Results.Json(
                new { error = error ?? "Zona waktu tidak dikenal.", code = "WP-TIME-002" },
                statusCode: 400);
        }

        _logger.LogInformation(
            "Zona waktu server diubah ke {ZoneId} (override: {Overridden}).",
            _serverTime.ZoneId, _serverTime.IsOverridden);
        return Results.Ok(TimezoneState());
    }

    private object TimezoneState()
    {
        return new
        {
            zone_id = _serverTime.ZoneId,
            is_overridden = _serverTime.IsOverridden,
            server_time = _serverTime.Now.ToString("O"),
            server_time_utc = DateTimeOffset.UtcNow.ToString("O"),
        };
    }
}
