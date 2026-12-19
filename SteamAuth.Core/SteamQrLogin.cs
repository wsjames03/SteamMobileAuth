using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace SteamAuth.Core;

public sealed class QrLoginRequest
{
    public int Version { get; init; }
    public ulong ClientId { get; init; }
}

public sealed class SteamQrSessionInfo
{
    public string Ip { get; set; } = "";
    public string Geoloc { get; set; } = "";
    public string City { get; set; } = "";
    public string State { get; set; } = "";
    public string Country { get; set; } = "";
    public int PlatformType { get; set; }
    public string DeviceFriendlyName { get; set; } = "";
    public int Version { get; set; }
    public int LoginHistory { get; set; }
    public bool LocationMismatch { get; set; }
    public bool HighUsageLogin { get; set; }
    public int RequestedPersistence { get; set; }

    public string PlatformName => PlatformType switch
    {
        1 => "Steam 客户端",
        2 => "网页浏览器",
        3 => "Steam 手机 App",
        _ => "未知平台",
    };

    public string LocationText => string.Join(" ", new[] { City, State, Country }
        .Where(s => !string.IsNullOrWhiteSpace(s)).Distinct());

    public string LoginHistoryText => LoginHistory switch
    {
        1 => "该 IP 之前在此账号成功登录过",
        2 => "该 IP 从未在此账号成功登录过（新设备/地点）",
        _ => "无法判断",
    };
}

/// <summary>
/// Approves or denies Steam QR login requests from this device (the "phone side" of Steam's QR sign-in),
/// mirroring the official mobile app: GetAuthSessionInfo + UpdateAuthSessionWithMobileConfirmation.
/// </summary>
public static class SteamQrLogin
{
    private const string ApiBase = "https://api.steampowered.com/IAuthenticationService";
    private const string UserAgent = "okhttp/3.12.12";
    private static readonly Regex QrPathRegex = new(@"^/q/(\d+)/(\d+)/?$", RegexOptions.Compiled);

    /// <summary>Parses "https://s.team/q/&lt;version&gt;/&lt;clientId&gt;" into a QR login request.</summary>
    public static QrLoginRequest? ParseQrUrl(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        if (!Uri.TryCreate(text.Trim(), UriKind.Absolute, out var uri)) return null;
        if (uri.Scheme != "https" && uri.Scheme != "http") return null;
        if (!string.Equals(uri.Host, "s.team", StringComparison.OrdinalIgnoreCase)) return null;

        var m = QrPathRegex.Match(uri.AbsolutePath);
        if (!m.Success) return null;
        if (!int.TryParse(m.Groups[1].Value, out int version) || version < 0 || version > ushort.MaxValue) return null;
        if (!ulong.TryParse(m.Groups[2].Value, out ulong clientId) || clientId == 0) return null;
        return new QrLoginRequest { Version = version, ClientId = clientId };
    }

    public static async Task<SteamQrSessionInfo> GetAuthSessionInfoAsync(HttpClient http, SteamAccount account, QrLoginRequest qr, CancellationToken ct = default)
    {
        RequireQrLoginData(account);
        await SteamConfirmationClient.RefreshAccessTokenAsync(http, account, ct);

        var protobuf = new List<byte>();
        WriteVarintField(protobuf, 1, qr.ClientId);
        string token = Uri.EscapeDataString(account.AccessToken ?? "");
        string url = $"{ApiBase}/GetAuthSessionInfo/v1/?format=json&access_token={token}";

        var relay = await Relay.SendAsync(http, new RelayRequest
        {
            Url = url,
            Method = "POST",
            Body = EncodeProtobufForm(protobuf),
            ContentType = "application/x-www-form-urlencoded",
            Headers = new Dictionary<string, string> { ["User-Agent"] = UserAgent, ["Accept"] = "application/json, text/plain, */*" },
        }, ct);

        if (relay.Status == 401 || relay.Eresult is int er && er is 15 or 5)
            throw new InvalidOperationException("Steam 拒绝读取登录请求（会话无效或无权限），请在 SDA 中重新登录并导出 maFile。");
        if (relay.Status != 200)
            throw new InvalidOperationException($"读取登录请求信息失败（HTTP {relay.Status}）。");
        if (string.IsNullOrWhiteSpace(relay.Body) || relay.Body.TrimStart().StartsWith("<"))
            throw new InvalidOperationException("Steam 返回了无效的响应，请稍后重试。");

        return ParseSessionInfo(relay.Body);
    }

    public static async Task RespondAsync(HttpClient http, SteamAccount account, QrLoginRequest qr, bool approve, CancellationToken ct = default)
    {
        RequireQrLoginData(account);
        await SteamConfirmationClient.RefreshAccessTokenAsync(http, account, ct);
        if (!ulong.TryParse(account.SteamId, out ulong steamId) || steamId == 0)
            throw new InvalidOperationException("账号缺少有效的 SteamID。");

        byte[] secret = DecodeSharedSecret(account.SharedSecret);
        byte[] signature = SignQrLogin(secret, qr.Version, qr.ClientId, steamId);

        var protobuf = new List<byte>();
        WriteVarintField(protobuf, 1, (ulong)(uint)qr.Version);
        WriteVarintField(protobuf, 2, qr.ClientId);
        WriteFixed64Field(protobuf, 3, steamId);
        WriteBytesField(protobuf, 4, signature);
        WriteVarintField(protobuf, 5, approve ? 1UL : 0UL);
        WriteVarintField(protobuf, 6, 1UL); // Persistent session

        string token = Uri.EscapeDataString(account.AccessToken ?? "");
        string url = $"{ApiBase}/UpdateAuthSessionWithMobileConfirmation/v1/?access_token={token}";

        var relay = await Relay.SendAsync(http, new RelayRequest
        {
            Url = url,
            Method = "POST",
            Body = EncodeProtobufForm(protobuf),
            ContentType = "application/x-www-form-urlencoded",
            Headers = new Dictionary<string, string> { ["User-Agent"] = UserAgent, ["Accept"] = "application/json, text/plain, */*" },
        }, ct);

        if (relay.Status == 401)
            throw new InvalidOperationException("Steam 拒绝了请求（会话无效或无权限），请在 SDA 中重新登录并导出 maFile。");
        if (relay.Status != 200)
            throw new InvalidOperationException($"Steam 未接受操作（HTTP {relay.Status}）。");
        if (relay.Eresult is int er && er is not (1 or 0))
            throw new InvalidOperationException($"Steam 未接受操作（EResult {er}）。");
    }

    public static byte[] SignQrLogin(byte[] sharedSecretRaw, int version, ulong clientId, ulong steamId)
    {
        byte[] data = new byte[18];
        BinaryPrimitives.WriteUInt16LittleEndian(data.AsSpan(0, 2), (ushort)version);
        BinaryPrimitives.WriteUInt64LittleEndian(data.AsSpan(2, 8), clientId);
        BinaryPrimitives.WriteUInt64LittleEndian(data.AsSpan(10, 8), steamId);
        using var hmac = new HMACSHA256(sharedSecretRaw);
        return hmac.ComputeHash(data);
    }

    private static void RequireQrLoginData(SteamAccount account)
    {
        if (account.IsTotp || string.IsNullOrEmpty(account.SharedSecret))
            throw new InvalidOperationException("该账号不是 Steam 令牌，无法用于扫码登录。");
        if (string.IsNullOrEmpty(account.SteamId))
            throw new InvalidOperationException("该 maFile 没有 SteamID，请在 SDA 中登录并导出含 Session 的 maFile。");
        if (string.IsNullOrEmpty(account.AccessToken) && string.IsNullOrEmpty(account.RefreshToken))
            throw new InvalidOperationException("maFile 中没有 Session，请在 SDA 中登录并刷新 session 后重新导出 maFile。");
    }

    private static byte[] DecodeSharedSecret(string sharedSecretBase64)
    {
        string normalized = sharedSecretBase64.Trim().Replace(" ", "").Replace("-", "+").Replace("_", "/");
        int pad = normalized.Length % 4;
        if (pad != 0) normalized = normalized.PadRight(normalized.Length + (4 - pad), '=');
        try { return Convert.FromBase64String(normalized); }
        catch { throw new InvalidOperationException("shared_secret 格式无效。"); }
    }

    private static SteamQrSessionInfo ParseSessionInfo(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var response = doc.RootElement.TryGetProperty("response", out var r) && r.ValueKind == JsonValueKind.Object
            ? r
            : doc.RootElement;
        var props = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
        if (response.ValueKind == JsonValueKind.Object)
        {
            foreach (var p in response.EnumerateObject())
                props[p.Name.Replace("_", "").ToLowerInvariant()] = p.Value;
        }

        var info = new SteamQrSessionInfo
        {
            Ip = GetString(props, "ip") ?? "",
            Geoloc = GetString(props, "geoloc") ?? "",
            City = GetString(props, "city") ?? "",
            State = GetString(props, "state") ?? "",
            Country = GetString(props, "country") ?? "",
            PlatformType = GetInt(props, "platformtype"),
            DeviceFriendlyName = GetString(props, "devicefriendlyname") ?? "",
            Version = GetInt(props, "version"),
            LoginHistory = GetInt(props, "loginhistory"),
            LocationMismatch = GetBool(props, "requestorlocationmismatch"),
            HighUsageLogin = GetBool(props, "highusagelogin"),
            RequestedPersistence = GetInt(props, "requestedpersistence"),
        };
        if (string.IsNullOrEmpty(info.Ip) && string.IsNullOrEmpty(info.DeviceFriendlyName) && info.PlatformType == 0)
            throw new InvalidOperationException("无法解析 Steam 返回的登录请求信息。");
        return info;
    }

    private static string? GetString(Dictionary<string, JsonElement> props, string key)
    {
        if (!props.TryGetValue(key, out var v)) return null;
        return v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.GetRawText(),
            _ => null,
        };
    }

    private static int GetInt(Dictionary<string, JsonElement> props, string key)
    {
        if (!props.TryGetValue(key, out var v)) return 0;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out int n)) return n;
        if (v.ValueKind == JsonValueKind.String && int.TryParse(v.GetString(), out int s)) return s;
        return 0;
    }

    private static bool GetBool(Dictionary<string, JsonElement> props, string key)
    {
        if (!props.TryGetValue(key, out var v)) return false;
        return v.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.Number => v.TryGetInt32(out int n) && n != 0,
            JsonValueKind.String => bool.TryParse(v.GetString(), out bool b) && b,
            _ => false,
        };
    }

    // ---- minimal protobuf wire encoding ----

    private static string EncodeProtobufForm(List<byte> protobuf) =>
        "input_protobuf_encoded=" + Uri.EscapeDataString(Convert.ToBase64String(protobuf.ToArray()));

    private static void WriteVarint(List<byte> buf, ulong value)
    {
        do
        {
            byte b = (byte)(value & 0x7F);
            value >>= 7;
            if (value != 0) b |= 0x80;
            buf.Add(b);
        } while (value != 0);
    }

    private static void WriteTag(List<byte> buf, int field, int wire) =>
        WriteVarint(buf, ((ulong)field << 3) | (uint)wire);

    private static void WriteVarintField(List<byte> buf, int field, ulong value)
    {
        WriteTag(buf, field, 0);
        WriteVarint(buf, value);
    }

    private static void WriteFixed64Field(List<byte> buf, int field, ulong value)
    {
        WriteTag(buf, field, 1);
        Span<byte> tmp = stackalloc byte[8];
        BinaryPrimitives.WriteUInt64LittleEndian(tmp, value);
        buf.AddRange(tmp.ToArray());
    }

    private static void WriteBytesField(List<byte> buf, int field, byte[] data)
    {
        WriteTag(buf, field, 2);
        WriteVarint(buf, (ulong)data.Length);
        buf.AddRange(data);
    }
}