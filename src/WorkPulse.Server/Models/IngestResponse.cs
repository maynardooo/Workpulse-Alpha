namespace WorkPulse.Server.Models;

/// <summary>
/// Response JSON untuk endpoint /ingest.
/// </summary>
public sealed record IngestResponse
{
    public int Accepted { get; init; }
    public int Duplicates { get; init; }
    public int Rejected { get; init; }
    public List<RejectionError> Errors { get; init; } = new();
}

/// <summary>
/// Alasan penolakan satu baris dengan indeks baris dalam batch.
/// </summary>
public sealed record RejectionError
{
    public int Index { get; init; }
    public string Reason { get; init; } = string.Empty;
}
