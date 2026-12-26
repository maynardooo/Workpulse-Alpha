using System.Security.Cryptography;
using System.Text.Json;

namespace WorkPulse.Server.Auth;

/// <summary>
/// Membaca dan memvalidasi token klien dari file tokens.json.
/// File berisi mapping client_id → SHA256-hex hash dari token.
/// Server tidak pernah menyimpan token aslinya, hanya hash-nya.
/// </summary>
public sealed class TokenStore
{
    private readonly string _tokensFilePath;
    private Dictionary<string, string> _hashes = new(StringComparer.Ordinal);

    public TokenStore(string tokensFilePath)
    {
        _tokensFilePath = tokensFilePath;
        Load();
    }

    /// <summary>
    /// Memeriksa apakah token cocok dengan hash yang disimpan untuk client_id.
    /// Menggunakan FixedTimeEquals untuk mencegah timing attack.
    /// </summary>
    public bool TryValidate(string clientId, string? token, out bool isValid)
    {
        isValid = false;

        if (string.IsNullOrEmpty(token))
            return false;

        if (!_hashes.TryGetValue(clientId, out var storedHash))
            return false; // client_id tidak dikenal

        var tokenBytes = System.Text.Encoding.UTF8.GetBytes(token);
        var hashBytes = SHA256.HashData(tokenBytes);
        var hashHex = Convert.ToHexString(hashBytes).ToLowerInvariant();

        isValid = CryptographicOperations.FixedTimeEquals(
            System.Text.Encoding.UTF8.GetBytes(hashHex),
            System.Text.Encoding.UTF8.GetBytes(storedHash));
        return true;
    }

    /// <summary>
    /// Memeriksa apakah client_id dikenal (terdaftar dalam tokens.json).
    /// </summary>
    public bool IsKnownClient(string clientId) => _hashes.ContainsKey(clientId);

    private void Load()
    {
        if (!File.Exists(_tokensFilePath))
        {
            _hashes = new Dictionary<string, string>(StringComparer.Ordinal);
            return;
        }

        var json = File.ReadAllText(_tokensFilePath);
        var doc = JsonDocument.Parse(json);
        var hashes = new Dictionary<string, string>(StringComparer.Ordinal);

        foreach (var property in doc.RootElement.EnumerateObject())
        {
            hashes[property.Name] = property.Value.GetString() ?? string.Empty;
        }

        _hashes = hashes;
    }
}
