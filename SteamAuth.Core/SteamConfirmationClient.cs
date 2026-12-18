using System.Security.Cryptography;
using System.Text;

namespace SteamAuth.Core;

public static class SteamConfirmationClient
{
    private const string CommunityBase = "https://steamcommunity.com";
    private const string RefreshTokenUrl = "https://api.steampowered.com/IAuthenticationService/GenerateAccessTokenForApp/v1/";
    private const string MobileUserAgent = "okhttp/3.12.12";

    public static async Task<ConfirmationsResult> FetchAsync(HttpClient http, SteamAccount account, long unixTime, CancellationToken ct = default)
    {
        RequireConfirmData(account);
        await RefreshAccessTokenAsync(http, account, ct);

        string query = SteamConfirmations.BuildQueryParams(account, unixTime, "conf");
        var relay = await Relay.SendAsync(http, new RelayRequest
        {
            Url = $"{CommunityBase}/mobileconf/getlist?{query}",
            Method = "GET",
            Headers = BuildHeaders(account),
        }, ct);

        if (relay.Status != 200)
            throw new InvalidOperationException($"Steam 确认列表请求失败（HTTP {relay.Status}）。");
        if (string.IsNullOrWhiteSpace(relay.Body) || relay.Body.TrimStart().StartsWith("<"))
            throw new InvalidOperationException("Steam 会话无效，请在 SDA 中重新登录刷新 session 后重新导出 maFile。");

        var result = SteamConfirmations.ParseList(relay.Body);
        if (!result.Success)
        {
            if (result.NeedAuth)
                throw new InvalidOperationException("Steam 会话已过期，请在 SDA 中重新登录刷新 session 后重新导出 maFile。");
            throw new InvalidOperationException(result.Message ?? "获取确认列表失败。");
        }
        return result;
    }

    public static async Task<bool> RespondAsync(HttpClient http, SteamAccount account, long unixTime, Confirmation confirmation, bool accept, CancellationToken ct = default)
    {
        RequireConfirmData(account);
        await RefreshAccessTokenAsync(http, account, ct);

        string op = accept ? "allow" : "cancel";
        string tag = accept ? "accept" : "reject";
        string query = SteamConfirmations.BuildQueryParams(account, unixTime, tag);
        string url = $"{CommunityBase}/mobileconf/ajaxop?op={op}&{query}" +
                     $"&cid={Uri.EscapeDataString(confirmation.Id)}&ck={Uri.EscapeDataString(confirmation.Key)}";

        var relay = await Relay.SendAsync(http, new RelayRequest
        {
            Url = url,
            Method = "GET",
            Headers = BuildHeaders(account),
        }, ct);

        if (relay.Status != 200)
            throw new InvalidOperationException($"Steam 确认操作失败（HTTP {relay.Status}）。");
        if (string.IsNullOrWhiteSpace(relay.Body) || relay.Body.TrimStart().StartsWith("<"))
            throw new InvalidOperationException("Steam 会话无效，请在 SDA 中重新登录刷新 session 后重新导出 maFile。");

        return SteamConfirmations.ParseList(relay.Body).Success;
    }

    /// <summary>Refreshes AccessToken in-place from RefreshToken when expired. Returns true if it changed.</summary>
    public static async Task<bool> RefreshAccessTokenAsync(HttpClient http, SteamAccount account, CancellationToken ct = default)
    {
        if (!SteamConfirmations.IsTokenExpired(account.AccessToken))
            return false;

        if (string.IsNullOrEmpty(account.RefreshToken))
            throw new InvalidOperationException("maFile 中没有 Session，请在 SDA 中登录并刷新 session 后重新导出 maFile。");
        if (SteamConfirmations.IsTokenExpired(account.RefreshToken))
            throw new InvalidOperationException("Steam 刷新令牌已过期，请在 SDA 中登录并刷新 session 后重新导出 maFile。");
        if (string.IsNullOrEmpty(account.SteamId))
            throw new InvalidOperationException("账号缺少 SteamID。");

        string form = $"refresh_token={Uri.EscapeDataString(account.RefreshToken)}&steamid={Uri.EscapeDataString(account.SteamId)}";
        var relay = await Relay.SendAsync(http, new RelayRequest
        {
            Url = RefreshTokenUrl,
            Method = "POST",
            Body = form,
            ContentType = "application/x-www-form-urlencoded",
            Headers = new Dictionary<string, string> { ["User-Agent"] = MobileUserAgent },
        }, ct);

        if (relay.Status != 200)
            throw new InvalidOperationException($"刷新 Steam 会话失败（HTTP {relay.Status}），请在 SDA 中重新登录。");

        string? token = SteamConfirmations.ParseAccessToken(relay.Body);
        if (string.IsNullOrEmpty(token))
            throw new InvalidOperationException("刷新 Steam 会话失败，请在 SDA 中重新登录并导出 maFile。");

        account.AccessToken = token;
        return true;
    }

    private static void RequireConfirmData(SteamAccount account)
    {
        if (string.IsNullOrEmpty(account.IdentitySecret))
            throw new InvalidOperationException("该 maFile 没有 identity_secret，无法进行交易确认。");
        if (string.IsNullOrEmpty(account.DeviceId))
            throw new InvalidOperationException("该 maFile 没有 device_id，无法进行交易确认。");
        if (string.IsNullOrEmpty(account.SteamId))
            throw new InvalidOperationException("该 maFile 没有 steamid，无法进行交易确认。");
        if (string.IsNullOrEmpty(account.AccessToken) && string.IsNullOrEmpty(account.RefreshToken))
            throw new InvalidOperationException("maFile 中没有 Session，请在 SDA 中登录并刷新 session 后重新导出 maFile。");
    }

    private static Dictionary<string, string> BuildHeaders(SteamAccount account)
    {
        if (string.IsNullOrEmpty(account.SessionId))
            account.SessionId = RandomNumberGenerator.GetBytes(16).Aggregate(new StringBuilder(32), (sb, b) => sb.Append(b.ToString("X2"))).ToString();

        string cookie = $"steamLoginSecure={account.SteamId}%7C%7C{account.AccessToken}; " +
                        $"sessionid={account.SessionId}; " +
                        "mobileClient=android; " +
                        "mobileClientVersion=777777 3.6.1";

        return new Dictionary<string, string>
        {
            ["User-Agent"] = MobileUserAgent,
            ["Cookie"] = cookie,
            ["Accept"] = "application/json, text/plain, */*",
        };
    }
}