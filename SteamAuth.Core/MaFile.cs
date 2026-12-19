using System.Text.Json.Serialization;

namespace SteamAuth.Core;

public sealed class SteamAccount
{
    public string AccountName { get; set; } = "";
    public string SharedSecret { get; set; } = "";
    public string? Note { get; set; }

    // "steam" = Steam Guard 5-char code (SharedSecret is Base64 shared_secret);
    // "totp" = generic TOTP (SharedSecret is Base32 secret, Digits 6-8).
    public string TokenType { get; set; } = "steam";
    public int Digits { get; set; } = 6;
    public int Period { get; set; } = 30;
    public string Algorithm { get; set; } = "SHA1";

    [JsonIgnore]
    public bool IsTotp => string.Equals(TokenType, "totp", StringComparison.OrdinalIgnoreCase);
    public string? IdentitySecret { get; set; }
    public string? SteamId { get; set; }
    public string? DeviceId { get; set; }

    // From maFile "Session" (written by SDA after a successful login/refresh)
    public string? AccessToken { get; set; }
    public string? RefreshToken { get; set; }
    public string? SessionId { get; set; }
    public bool Hidden { get; set; }

    public bool CanConfirm =>
        !string.IsNullOrEmpty(IdentitySecret) &&
        !string.IsNullOrEmpty(DeviceId) &&
        !string.IsNullOrEmpty(SteamId) &&
        (!string.IsNullOrEmpty(AccessToken) || !string.IsNullOrEmpty(RefreshToken));

    [JsonIgnore]
    public bool CanQrLogin =>
        !IsTotp &&
        !string.IsNullOrEmpty(SharedSecret) &&
        !string.IsNullOrEmpty(SteamId) &&
        (!string.IsNullOrEmpty(AccessToken) || !string.IsNullOrEmpty(RefreshToken));
}

public sealed class MaFileManifestEntry
{
    public string Filename { get; set; } = "";
    public string Salt { get; set; } = "";
    public string Iv { get; set; } = "";
    public string? SteamId { get; set; }
}

public static class MaFile
{
    public static SteamAccount Parse(string json)
    {
        using var doc = System.Text.Json.JsonDocument.Parse(json);
        var root = doc.RootElement;

        if (root.TryGetProperty("encrypted", out var enc) && enc.ValueKind == System.Text.Json.JsonValueKind.True)
            throw new InvalidOperationException("该 maFile 已加密，请先在原程序中解密后再导入。");

        string accountName = GetString(root, "account_name") ?? "";
        string sharedSecret = GetString(root, "shared_secret") ?? "";
        if (string.IsNullOrEmpty(sharedSecret))
            throw new InvalidOperationException("maFile 中缺少 shared_secret。");

        var account = new SteamAccount
        {
            AccountName = accountName,
            SharedSecret = sharedSecret,
            IdentitySecret = GetString(root, "identity_secret"),
            SteamId = GetString(root, "steamid"),
            DeviceId = GetString(root, "device_id"),
        };

        if (root.TryGetProperty("Session", out var session) && session.ValueKind == System.Text.Json.JsonValueKind.Object)
        {
            account.SteamId ??= GetString(session, "SteamID");
            account.AccessToken = GetString(session, "AccessToken");
            account.RefreshToken = GetString(session, "RefreshToken");
            account.SessionId = GetString(session, "SessionID");
        }

        return account;
    }

    public static bool LooksEncrypted(string content) => !content.TrimStart().StartsWith("{");

    /// <summary>Decrypts an SDA-encrypted maFile (base64 AES-CBC ciphertext) and parses it.</summary>
    public static SteamAccount DecryptAndParse(string encryptedContent, string password, string salt, string iv)
    {
        string? plain = FileEncryptor.DecryptData(password, salt, iv, encryptedContent.Trim());
        if (plain is null)
            throw new InvalidOperationException("密码错误，无法解密该 maFile。");
        return Parse(plain);
    }

    public static List<MaFileManifestEntry> ParseManifest(string json)
    {
        using var doc = System.Text.Json.JsonDocument.Parse(json);
        var root = doc.RootElement;
        var list = new List<MaFileManifestEntry>();
        if (!root.TryGetProperty("entries", out var entries) || entries.ValueKind != System.Text.Json.JsonValueKind.Array)
            return list;

        foreach (var e in entries.EnumerateArray())
        {
            list.Add(new MaFileManifestEntry
            {
                Filename = GetString(e, "filename") ?? "",
                Salt = GetString(e, "encryption_salt") ?? "",
                Iv = GetString(e, "encryption_iv") ?? "",
                SteamId = GetString(e, "steamid"),
            });
        }
        return list;
    }

    private static string? GetString(System.Text.Json.JsonElement root, string name)
    {
        foreach (var prop in root.EnumerateObject())
        {
            if (!string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase)) continue;
            var v = prop.Value;
            return v.ValueKind switch
            {
                System.Text.Json.JsonValueKind.String => v.GetString(),
                System.Text.Json.JsonValueKind.Number => v.GetRawText(),
                _ => null,
            };
        }
        return null;
    }
}