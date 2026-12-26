using System.Text.Json;
using WorkPulse.Server.Models;
using WorkPulse.Server.Storage;
using Xunit;

namespace WorkPulse.Server.Tests;

public class StorageTests
{
    [Fact]
    public void Sqlite_RebuildFromJsonl_RestoresRows()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), $"workpulse-storage-test-{Guid.NewGuid():N}");
        try
        {
            Directory.CreateDirectory(tempRoot);
            var clientId = "test-client";
            var date = "2026-12-23";

            // Tulis JSONL manual
            var clientDir = Path.Combine(tempRoot, clientId);
            Directory.CreateDirectory(clientDir);
            var jsonlPath = Path.Combine(clientDir, $"activity_{date}.jsonl");
            var line = new ActivityLine
            {
                Start = DateTimeOffset.Parse("2026-12-23T04:18:25.0000000+07:00"),
                End = DateTimeOffset.Parse("2026-12-23T04:18:36.7030000+07:00"),
                Dur = 11,
                State = ComputerState.ActiveApp,
                App = "chrome.exe",
                Title = "Test Title"
            };
            var options = new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
                Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower) }
            };
            File.WriteAllText(jsonlPath, JsonSerializer.Serialize(line, options) + "\n");

            var dbPath = Path.Combine(tempRoot, "workpulse.db");
            using var sqlite = new SqliteStorage(dbPath);

            // DB awalnya kosong (rebuild belum dipanggil)
            var timelineBefore = sqlite.GetTimeline(clientId, date);
            Assert.Empty(timelineBefore);

            // Rebuild dari JSONL
            sqlite.RebuildFromJsonl(tempRoot);

            // Data harus kembali
            var timelineAfter = sqlite.GetTimeline(clientId, date);
            Assert.Single(timelineAfter);
            Assert.Equal("chrome.exe", timelineAfter[0].App);
            Assert.Equal("Test Title", timelineAfter[0].Title);
            Assert.Equal(11, timelineAfter[0].Dur);
        }
        finally
        {
            try { Directory.Delete(tempRoot, true); } catch { }
        }
    }
}
