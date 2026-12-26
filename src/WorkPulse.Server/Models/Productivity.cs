namespace WorkPulse.Server.Models;

/// <summary>Satu baris aturan produktivitas (tabel app_rules).</summary>
public sealed record AppRuleRow(string Kind, string Pattern, string Category, string Source, string UpdatedAt);

/// <summary>Satu aplikasi dari inventaris (dibangun dari activity_lines).</summary>
public sealed record InventoryApp(
    string App,
    int Intervals,
    long TotalSeconds,
    string LastSeen,
    string[] SampleTitles,
    int ClientCount);

/// <summary>Inventaris satu client (hostname dari discovered_clients bila ada).</summary>
public sealed record InventoryClient(string ClientId, string Hostname, List<InventoryApp> Apps);
