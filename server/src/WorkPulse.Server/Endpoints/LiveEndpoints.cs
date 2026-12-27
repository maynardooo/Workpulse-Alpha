using System.Text.Json;
using Microsoft.Extensions.Logging;
using WorkPulse.Server.Auth;
using WorkPulse.Server.Models;
using WorkPulse.Server.Services;
using WorkPulse.Server.Storage;

namespace WorkPulse.Server.Endpoints;

/// <summary>
/// Endpoint live-state + config interval live:
/// - POST /live/{client_id} (auth Bearer, sama seperti /ingest)
/// - GET /clients/{client_id}/live (tanpa auth, seperti read endpoint lain)
/// - GET /clients/{client_id}/config (auth Bearer)
/// - POST /clients/{client_id}/config dan POST /config: TANPA auth tambahan —
///   keputusan sadar: server LAN-only tanpa login, sama seperti dashboard
///   yang saat ini tanpa login (MVP). Siapa pun di LAN bisa mengubah
///   interval; auth admin adalah pekerjaan lanjutan. JANGAN menganggap
///   endpoint ubah ini aman dari LAN.
/// </summary>
public sealed class LiveEndpoints
{
    private readonly TokenStore _tokenStore;
    private readonly LiveStateStore _liveStateStore;
    private readonly SqliteStorage _sqliteStorage;
    private readonly ILogger<LiveEndpoints> _logger;

    public LiveEndpoints(TokenStore tokenStore, LiveStateStore liveStateStore, SqliteStorage sqliteStorage, ILogger<LiveEndpoints> logger)
    {
        _tokenStore = tokenStore ?? throw new ArgumentNullException(nameof(tokenStore));
        _liveStateStore = liveStateStore ?? throw new ArgumentNullException(nameof(liveStateStore));
        _sqliteStorage = sqliteStorage ?? throw new ArgumentNullException(nameof(sqliteStorage));
        _logger = logger ?? throw new ArgumentNullException(nameof(logger));
    }

    /// <summary>
    /// Jawaban 500 generik (T3): tanpa tipe/pesan exception; detail hanya di log.
    /// </summary>
    private IResult InternalError(HttpRequest request, Exception ex)
    {
        var traceId = request.HttpContext.TraceIdentifier;
        _logger.LogError(ex, "Unhandled exception {TraceId}", traceId);
        return Results.Json(new { error = "Internal server error", correlation_id = traceId }, statusCode: 500);
    }

    public async Task<IResult> HandleLivePostAsync(string clientId, HttpRequest request, CancellationToken cancellationToken)
    {
        try
        {
            return await HandleLivePostCoreAsync(clientId, request, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            return InternalError(request, ex);
        }
    }

    private async Task<IResult> HandleLivePostCoreAsync(string clientId, HttpRequest request, CancellationToken cancellationToken)
    {
        if (!IsAuthorized(clientId, request))
        {
            return Results.Json(new { error = "Unauthorized" }, statusCode: 401);
        }

        using var reader = new StreamReader(request.Body);
        var body = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);

        if (!TryParseLivePayload(clientId, body, out var liveState, out var error))
        {
            return Results.Json(new { error }, statusCode: 400);
        }

        _liveStateStore.Set(liveState!);
        return Results.Ok(new { ok = true });
    }

    public IResult GetLive(string clientId)
    {
        if (!_liveStateStore.TryGet(clientId, out var state) || state is null)
        {
            return Results.NotFound(new { error = $"Belum ada live state untuk client '{clientId}'." });
        }

        return Results.Ok(new
        {
            client_id = state.ClientId,
            state = state.State,
            app = state.App,
            title = state.Title,
            since = state.Since,
            updated_at = state.UpdatedAt,
        });
    }

    public IResult GetConfig(string clientId, HttpRequest request)
    {
        if (!IsAuthorized(clientId, request))
        {
            return Results.Json(new { error = "Unauthorized" }, statusCode: 401);
        }

        var (intervalMs, source) = GetEffectiveInterval(clientId);
        return Results.Ok(new { client_id = clientId, live_interval_ms = intervalMs, source });
    }

    public async Task<IResult> SetClientConfigAsync(string clientId, HttpRequest request, CancellationToken cancellationToken)
    {
        try
        {
            return await SetClientConfigCoreAsync(clientId, request, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            return InternalError(request, ex);
        }
    }

    private async Task<IResult> SetClientConfigCoreAsync(string clientId, HttpRequest request, CancellationToken cancellationToken)
    {
        using var reader = new StreamReader(request.Body);
        var body = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);

        if (!TryParseConfigInterval(body, out var intervalMs, out var error))
        {
            return Results.Json(new { error }, statusCode: 400);
        }

        _sqliteStorage.SetLiveIntervalMs(clientId, intervalMs);
        return Results.Ok(new { client_id = clientId, live_interval_ms = intervalMs, scope = "client" });
    }

    public async Task<IResult> SetGlobalConfigAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        try
        {
            return await SetGlobalConfigCoreAsync(request, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            return InternalError(request, ex);
        }
    }

    private async Task<IResult> SetGlobalConfigCoreAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        using var reader = new StreamReader(request.Body);
        var body = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);

        string? targetClientId = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("client_id", out var clientProp)
                && clientProp.ValueKind == JsonValueKind.String)
            {
                targetClientId = clientProp.GetString();
            }
        }
        catch (JsonException)
        {
            return Results.Json(new { error = "Body JSON tidak valid." }, statusCode: 400);
        }

        if (!TryParseConfigInterval(body, out var intervalMs, out var error))
        {
            return Results.Json(new { error }, statusCode: 400);
        }

        if (!string.IsNullOrWhiteSpace(targetClientId))
        {
            _sqliteStorage.SetLiveIntervalMs(targetClientId, intervalMs);
            return Results.Ok(new { client_id = targetClientId, live_interval_ms = intervalMs, scope = "client" });
        }

        _sqliteStorage.SetLiveIntervalMs(LiveIntervalConfig.GlobalKey, intervalMs);
        return Results.Ok(new { client_id = LiveIntervalConfig.GlobalKey, live_interval_ms = intervalMs, scope = "global" });
    }

    internal (int IntervalMs, string Source) GetEffectiveInterval(string clientId)
    {
        var clientMs = _sqliteStorage.GetLiveIntervalMs(clientId);
        if (clientMs.HasValue)
        {
            return (clientMs.Value, "client");
        }

        var globalMs = _sqliteStorage.GetLiveIntervalMs(LiveIntervalConfig.GlobalKey);
        if (globalMs.HasValue)
        {
            return (globalMs.Value, "global");
        }

        return (LiveIntervalConfig.DefaultMs, "default");
    }

    private bool IsAuthorized(string clientId, HttpRequest request)
    {
        var authHeader = request.Headers.Authorization.ToString();
        string? token = null;
        if (!string.IsNullOrEmpty(authHeader) && authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            token = authHeader["Bearer ".Length..].Trim();
        }

        return _tokenStore.TryValidate(clientId, token, out var isValid) && isValid;
    }

    /// <summary>
    /// Parse body POST /live: {state (0-5), app, title, since (ISO 8601)}.
    /// False + pesan error bila field hilang / tidak valid.
    /// </summary>
    internal static bool TryParseLivePayload(string clientId, string body, out LiveState? liveState, out string? error)
    {
        liveState = null;
        error = null;

        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(body);
        }
        catch (JsonException)
        {
            error = "Body JSON tidak valid.";
            return false;
        }

        using (doc)
        {
            var root = doc.RootElement;
            if (!root.TryGetProperty("state", out var stateProp)
                || stateProp.ValueKind != JsonValueKind.Number
                || !stateProp.TryGetInt32(out var state)
                || state is < 0 or > 5)
            {
                error = "Field 'state' wajib ada dan harus angka 0-5.";
                return false;
            }

            if (!root.TryGetProperty("app", out var appProp) || appProp.ValueKind != JsonValueKind.String)
            {
                error = "Field 'app' wajib ada.";
                return false;
            }

            if (!root.TryGetProperty("title", out var titleProp) || titleProp.ValueKind != JsonValueKind.String)
            {
                error = "Field 'title' wajib ada.";
                return false;
            }

            if (!root.TryGetProperty("since", out var sinceProp)
                || sinceProp.ValueKind != JsonValueKind.String
                || !DateTimeOffset.TryParse(sinceProp.GetString(), out var since))
            {
                error = "Field 'since' wajib ada dan harus ISO 8601.";
                return false;
            }

            liveState = new LiveState
            {
                ClientId = clientId,
                State = state,
                App = appProp.GetString() ?? string.Empty,
                Title = titleProp.GetString() ?? string.Empty,
                Since = since,
                UpdatedAt = DateTimeOffset.UtcNow,
            };
            return true;
        }
    }

    /// <summary>
    /// Parse body config: {live_interval_ms (500-60000)}. False + pesan bila hilang / di luar batas.
    /// </summary>
    internal static bool TryParseConfigInterval(string body, out int intervalMs, out string? error)
    {
        intervalMs = 0;
        error = null;

        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(body);
        }
        catch (JsonException)
        {
            error = "Body JSON tidak valid.";
            return false;
        }

        using (doc)
        {
            if (!doc.RootElement.TryGetProperty("live_interval_ms", out var prop)
                || prop.ValueKind != JsonValueKind.Number
                || !prop.TryGetInt32(out intervalMs))
            {
                error = "Field 'live_interval_ms' wajib ada dan harus angka.";
                return false;
            }

            if (!LiveIntervalConfig.IsValid(intervalMs))
            {
                error = $"live_interval_ms harus 500–60000 ms (diterima {intervalMs}).";
                return false;
            }

            return true;
        }
    }
}
