using WorkPulse.Server.Auth;
using WorkPulse.Server.Models;
using WorkPulse.Server.Services;
using WorkPulse.Server.Storage;

namespace WorkPulse.Server.Endpoints;

/// <summary>
/// Endpoint baca untuk dashboard: health, clients, latest, timeline.
/// Tidak butuh token di MVP (server Tailscale-only).
///
/// GET /clients dan GET /clients/discovered menambahkan `status` +
/// `status_reason` per client (lihat ClientHealthEvaluator): status
/// disimpulkan server dari 3 sinyal yang sudah ada (live, upload,
/// discovery), jadi dashboard tidak lagi menebak Online/Offline sendiri.
/// Field lama (`client_id`, `last_seen`, dst.) dipertahankan apa adanya.
/// </summary>
public sealed class ReadEndpoints
{
    private readonly SqliteStorage _sqliteStorage;
    private readonly JsonlStorage _jsonlStorage;
    private readonly TokenStore _tokenStore;
    private readonly LiveStateStore? _liveStateStore;

    public ReadEndpoints(SqliteStorage sqliteStorage, JsonlStorage jsonlStorage, TokenStore tokenStore)
        : this(sqliteStorage, jsonlStorage, tokenStore, null)
    {
    }

    /// <summary>
    /// Konstruktor yang dipakai DI: LiveStateStore terdaftar sebagai singleton
    /// di Program.cs, jadi container otomatis memakai konstruktor ini (yang
    /// parameternya paling banyak dan semuanya bisa di-resolve) — TIDAK perlu
    /// ubah Program.cs. Tanpa LiveStateStore, status dihitung dari upload +
    /// discovery saja (live dianggap tidak ada).
    /// </summary>
    public ReadEndpoints(SqliteStorage sqliteStorage, JsonlStorage jsonlStorage, TokenStore tokenStore, LiveStateStore? liveStateStore)
    {
        _sqliteStorage = sqliteStorage;
        _jsonlStorage = jsonlStorage;
        _tokenStore = tokenStore;
        _liveStateStore = liveStateStore;
    }

    public IResult Health() => Results.Ok(new { status = "ok" });

    public IResult GetClients()
    {
        var clients = _sqliteStorage.GetClientsWithLastSeen();
        var discovered = _sqliteStorage.GetDiscoveredClients()
            .ToDictionary(r => r.ClientId, r => r.LastSeen, StringComparer.Ordinal);
        var displayNames = _sqliteStorage.GetDisplayNames();
        var result = clients.Select(c =>
        {
            var health = EvaluateHealth(
                c.ClientId,
                Parse(c.LastSeen),
                discovered.TryGetValue(c.ClientId, out var d) ? Parse(d) : null,
                _tokenStore.IsKnownClient(c.ClientId));
            return new
            {
                client_id = c.ClientId,
                last_seen = c.LastSeen,
                display_name = displayNames.TryGetValue(c.ClientId, out var n) ? n : null,
                status = health.Status,
                status_reason = health.StatusReason,
            };
        }).ToList();
        return Results.Ok(result);
    }

    /// <summary>
    /// Client yang terdeteksi lewat discovery LAN (sudah/belum enroll).
    /// `enrolled` true kalau client_id ada di tokens.json.
    /// </summary>
    public IResult GetDiscovered()
    {
        var uploads = _sqliteStorage.GetClientsWithLastSeen()
            .ToDictionary(c => c.ClientId, c => c.LastSeen, StringComparer.Ordinal);
        var displayNames = _sqliteStorage.GetDisplayNames();
        var rows = _sqliteStorage.GetDiscoveredClients();
        var result = rows.Select(r =>
        {
            var enrolled = _tokenStore.IsKnownClient(r.ClientId);
            var health = EvaluateHealth(
                r.ClientId,
                uploads.TryGetValue(r.ClientId, out var u) ? Parse(u) : null,
                Parse(r.LastSeen),
                enrolled);
            return new
            {
                client_id = r.ClientId,
                hostname = r.Hostname,
                display_name = displayNames.TryGetValue(r.ClientId, out var n) ? n : null,
                lan_ip = r.LanIp,
                version = r.Version,
                first_seen = r.FirstSeen,
                last_seen = r.LastSeen,
                enrolled,
                status = health.Status,
                status_reason = health.StatusReason,
            };
        }).ToList();
        return Results.Ok(result);
    }

    public IResult GetLatest(string clientId)
    {
        return GetLatestAt(clientId, JakartaTime.Today(DateTimeOffset.UtcNow));
    }

    /// <summary>
    /// GetLatest dengan tanggal eksplisit (seam S6: tes memanggil ini dengan
    /// tanggal WIB tertentu tanpa bergantung pada jam dinding).
    /// </summary>
    internal IResult GetLatestAt(string clientId, DateOnly today)
    {
        var todayStr = today.ToString("yyyy-MM-dd");
        var latest = _sqliteStorage.GetLatestToday(clientId, todayStr);
        if (latest is null)
        {
            return Results.NotFound(new { error = $"Belum ada baris untuk client '{clientId}' pada hari {todayStr}." });
        }
        return Results.Ok(latest);
    }

    public IResult GetTimeline(string clientId, string? date)
    {
        if (string.IsNullOrEmpty(date) || !DateOnly.TryParseExact(date, "yyyy-MM-dd", out _))
        {
            return Results.BadRequest(new { error = $"Format tanggal '{date}' tidak valid. Gunakan YYYY-MM-DD." });
        }

        var timeline = _sqliteStorage.GetTimeline(clientId, date);
        return Results.Ok(timeline);
    }

    private ClientHealth EvaluateHealth(string clientId, DateTimeOffset? uploadLastSeen, DateTimeOffset? discoveryLastSeen, bool enrolled)
    {
        DateTimeOffset? liveUpdatedAt = null;
        if (_liveStateStore is not null
            && _liveStateStore.TryGet(clientId, out var state)
            && state is not null)
        {
            liveUpdatedAt = state.UpdatedAt;
        }

        return ClientHealthEvaluator.Evaluate(
            new ClientHealthSignals(liveUpdatedAt, uploadLastSeen, discoveryLastSeen, enrolled),
            DateTimeOffset.UtcNow);
    }

    private static DateTimeOffset? Parse(string value)
        => DateTimeOffset.TryParse(value, out var parsed) ? parsed : null;
}
