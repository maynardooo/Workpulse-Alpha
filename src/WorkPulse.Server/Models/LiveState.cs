namespace WorkPulse.Server.Models;

/// <summary>
/// Status live terakhir yang dilaporkan sebuah client. Ephemeral: hanya di
/// memori server, tidak pernah ditulis ke JSONL/SQLite. Hilang saat restart.
/// </summary>
public sealed record LiveState
{
    public required string ClientId { get; init; }
    public required int State { get; init; }
    public required string App { get; init; }
    public required string Title { get; init; }
    public required DateTimeOffset Since { get; init; }
    public required DateTimeOffset UpdatedAt { get; init; }
}
