namespace WorkPulse.Server.Services;

/// <summary>
/// Waktu Asia/Jakarta (WIB, UTC+7, tanpa DST) — zona waktu yang dipakai
/// dashboard dan tanggal ingest (tanggal lokal client).
/// </summary>
public static class JakartaTime
{
    /// <summary>
    /// Zona Asia/Jakarta. Di Linux (viculus + container) memakai nama IANA;
    /// di Windows memakai "SE Asia Standard Time"; bila keduanya tidak ada,
    /// zona tetap UTC+7 (WIB tidak punya DST, jadi ini aman).
    /// </summary>
    public static TimeZoneInfo Zone { get; } = ResolveZone();

    private static TimeZoneInfo ResolveZone()
    {
        foreach (var id in new[] { "Asia/Jakarta", "SE Asia Standard Time" })
        {
            try
            {
                return TimeZoneInfo.FindSystemTimeZoneById(id);
            }
            catch (TimeZoneNotFoundException)
            {
                // Coba nama berikutnya.
            }
        }

        return TimeZoneInfo.CreateCustomTimeZone("WIB", TimeSpan.FromHours(7), "WIB", "WIB");
    }

    /// <summary>Tanggal "hari ini" dalam WIB untuk satu instan UTC.</summary>
    public static DateOnly Today(DateTimeOffset utcNow)
        => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(utcNow, Zone).DateTime);

    /// <summary>Tanggal kalender (WIB) dari satu instan.</summary>
    public static DateOnly DateOf(DateTimeOffset instant)
        => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(instant, Zone).DateTime);

    /// <summary>Awal hari (00:00 WIB) dari satu tanggal.</summary>
    public static DateTimeOffset StartOfDay(DateOnly date)
    {
        var dt = date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        return new DateTimeOffset(dt, Zone.GetUtcOffset(dt));
    }

    /// <summary>Akhir hari (23:59:59.9999999 WIB) dari satu tanggal.</summary>
    public static DateTimeOffset EndOfDay(DateOnly date)
    {
        var dt = date.ToDateTime(TimeOnly.MaxValue, DateTimeKind.Unspecified);
        return new DateTimeOffset(dt, Zone.GetUtcOffset(dt));
    }
}
