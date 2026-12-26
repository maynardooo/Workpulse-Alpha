using System.Text;
using System.Text.Json;
using WorkPulse.Server.Models;

namespace WorkPulse.Server.Storage;

/// <summary>
/// Operasi berkas JSONL append-only per klien per hari.
/// Layout: <data_root>/<client_id>/activity_YYYY-MM-DD.jsonl
/// JSONL adalah sumber kebenaran; SQLite adalah read-model yang dapat di-rebuild dari sini.
/// </summary>
public sealed class JsonlStorage
{
    private readonly string _dataRoot;
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        WriteIndented = false,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower) }
    };

    public JsonlStorage(string dataRoot)
    {
        _dataRoot = Path.GetFullPath(dataRoot);
    }

    /// <summary>
    /// Mengembalikan path lengkap berkas JSONL untuk klien dan tanggal tertentu.
    /// </summary>
    public string GetPath(string clientId, string date)
    {
        var clientDir = Path.Combine(_dataRoot, clientId);
        return Path.Combine(clientDir, $"activity_{date}.jsonl");
    }

    /// <summary>
    /// Menambahkan sejumlah baris ActivityLine ke berkas JSONL (append, flush ke disk).
    /// </summary>
    public async Task AppendLinesAsync(string clientId, string date, IEnumerable<ActivityLine> lines, CancellationToken cancellationToken = default)
    {
        var path = GetPath(clientId, date);
        var dir = Path.GetDirectoryName(path)!;
        Directory.CreateDirectory(dir);

        var sb = new StringBuilder();
        foreach (var line in lines)
        {
            sb.Append(JsonSerializer.Serialize(line, JsonOptions));
            sb.Append('\n');
        }

        await File.AppendAllTextAsync(path, sb.ToString(), cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Membaca semua baris ActivityLine dari berkas JSONL klien per hari.
    /// Baris yang tidak valid diabaikan.
    /// </summary>
    public List<ActivityLine> ReadLines(string clientId, string date)
    {
        var path = GetPath(clientId, date);
        if (!File.Exists(path))
            return new List<ActivityLine>();

        var result = new List<ActivityLine>();
        foreach (var line in File.ReadAllLines(path))
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            try
            {
                var activityLine = JsonSerializer.Deserialize<ActivityLine>(line, JsonOptions);
                if (activityLine is not null)
                    result.Add(activityLine);
            }
            catch
            {
                // Baris rusak diabaikan saat pembacaan
            }
        }
        return result;
    }

    /// <summary>
    /// Mengembalikan semua path berkas JSONL untuk klien tertentu (semua tanggal).
    /// </summary>
    public IEnumerable<string> GetAllJsonlPaths(string clientId)
    {
        var clientDir = Path.Combine(_dataRoot, clientId);
        if (!Directory.Exists(clientDir))
            return Enumerable.Empty<string>();

        return Directory.GetFiles(clientDir, "activity_*.jsonl");
    }
}
