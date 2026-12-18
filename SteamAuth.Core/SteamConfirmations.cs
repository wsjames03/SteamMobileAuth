using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace SteamAuth.Core;

public sealed class Confirmation
{
    public string Id { get; set; } = "";
    public string Key { get; set; } = "";
    public string Creator { get; set; } = "";
    public string Headline { get; set; } = "";
    public List<string> Summary { get; set; } = new();
    public string Type { get; set; } = "";
    public string? Icon { get; set; }
}

public sealed class ConfirmationsResult
{
    public bool Success { get; set; }
    public bool NeedAuth { get; set; }
    public string? Message { get; set; }
    public List<Confirmation> Confirmations { get; set; } = new();
}

public static class SteamConfirmations
{
    public static string GenerateHash(string identitySecretBase64, long unixTime, string? tag)
    {
        byte[] key = Convert.FromBase64String(identitySecretBase64.Trim());
        byte[] tagBytes = string.IsNullOrEmpty(tag) ? Array.Empty<byte>() : Encoding.UTF8.GetBytes(tag);
        if (tagBytes.Length > 32) tagBytes = tagBytes[..32];

        byte[] data = new byte[8 + tagBytes.Length];
        long t = unixTime;
        for (int i = 7; i >= 0; i--)
        {
            data[i] = (byte)t;
            t >>= 8;
        }
        Buffer.BlockCopy(tagBytes, 0, data, 8, tagBytes.Length);

        using var hmac = new HMACSHA1(key);
        string encoded = Convert.ToBase64String(hmac.ComputeHash(data));
        return Uri.EscapeDataString(encoded);
    }

    public static string BuildQueryParams(SteamAccount account, long unixTime, string tag)
    {
        if (string.IsNullOrEmpty(account.DeviceId))
            throw new InvalidOperationException("账号缺少 device_id。");
        if (string.IsNullOrEmpty(account.IdentitySecret))
            throw new InvalidOperationException("账号缺少 identity_secret。");
        if (string.IsNullOrEmpty(account.SteamId))
            throw new InvalidOperationException("账号缺少 steamid。");

        string k = GenerateHash(account.IdentitySecret, unixTime, tag);
        return $"p={Uri.EscapeDataString(account.DeviceId)}&a={Uri.EscapeDataString(account.SteamId)}" +
               $"&k={k}&t={unixTime}&m=react&tag={Uri.EscapeDataString(tag)}";
    }

    public static bool IsTokenExpired(string? jwt)
    {
        if (string.IsNullOrEmpty(jwt)) return true;
        try
        {
            string[] parts = jwt.Split('.');
            if (parts.Length < 2) return true;
            string b64 = parts[1].Replace('-', '+').Replace('_', '/');
            if (b64.Length % 4 != 0) b64 = b64.PadRight(b64.Length + (4 - b64.Length % 4), '=');
            using var doc = JsonDocument.Parse(Convert.FromBase64String(b64));
            if (!doc.RootElement.TryGetProperty("exp", out var exp)) return false;
            return DateTimeOffset.UtcNow.ToUnixTimeSeconds() >= exp.GetInt64();
        }
        catch
        {
            return true;
        }
    }

    public static ConfirmationsResult ParseList(string json)
    {
        var result = new ConfirmationsResult();
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        result.Success = TryGet(root, "success", out var s) && s.ValueKind == JsonValueKind.True;
        result.NeedAuth = TryGet(root, "needauth", out var n) && n.ValueKind == JsonValueKind.True;
        if (TryGet(root, "message", out var m) && m.ValueKind == JsonValueKind.String)
            result.Message = m.GetString();

        if (TryGet(root, "conf", out var conf) && conf.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in conf.EnumerateArray())
            {
                var c = new Confirmation
                {
                    Id = Field(item, "id"),
                    Key = Field(item, "nonce"),
                    Creator = Field(item, "creator_id"),
                    Headline = Field(item, "headline"),
                    Type = Field(item, "type"),
                    Icon = Field(item, "icon"),
                };
                if (TryGet(item, "summary", out var summary))
                {
                    if (summary.ValueKind == JsonValueKind.Array)
                        foreach (var line in summary.EnumerateArray())
                            c.Summary.Add(line.ValueKind == JsonValueKind.String ? line.GetString() ?? "" : line.GetRawText());
                    else if (summary.ValueKind == JsonValueKind.String)
                        c.Summary.Add(summary.GetString() ?? "");
                }
                result.Confirmations.Add(c);
            }
        }
        return result;
    }

    public static string? ParseAccessToken(string json)
    {
        using var doc = JsonDocument.Parse(json);
        if (doc.RootElement.TryGetProperty("response", out var r) &&
            r.TryGetProperty("access_token", out var t) && t.ValueKind == JsonValueKind.String)
            return t.GetString();
        return null;
    }

    private static bool TryGet(JsonElement obj, string name, out JsonElement value)
    {
        value = default;
        if (obj.ValueKind != JsonValueKind.Object) return false;
        if (obj.TryGetProperty(name, out value)) return true;
        foreach (var p in obj.EnumerateObject())
        {
            if (string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                value = p.Value;
                return true;
            }
        }
        return false;
    }

    private static string Field(JsonElement obj, string name)
    {
        if (!TryGet(obj, name, out var v)) return "";
        return v.ValueKind switch
        {
            JsonValueKind.String => v.GetString() ?? "",
            JsonValueKind.Number => v.GetRawText(),
            _ => "",
        };
    }
}