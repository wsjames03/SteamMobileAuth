using System.Text.Json;

namespace SteamAuth.Core;

public static class SteamTime
{
    public const string TimeQueryUrl = "https://api.steampowered.com/ITwoFactorService/QueryTime/v0001/";
    private static readonly TimeSpan AttemptTimeout = TimeSpan.FromSeconds(4);

    /// <summary>Returns the Steam time offset in seconds, or null if the time could not be fetched.</summary>
    public static async Task<long?> GetOffsetSecondsAsync(HttpClient http, CancellationToken ct = default)
    {
        long local = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        string? body = await TryViaRelay(http, ct) ?? await TryDirect(http, ct);
        if (body is null) return null;

        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("response", out var r) &&
                r.TryGetProperty("server_time", out var st))
            {
                long serverTime = st.ValueKind == JsonValueKind.Number ? st.GetInt64() : long.Parse(st.GetString() ?? "0");
                if (serverTime > 0) return serverTime - local;
            }
        }
        catch { }
        return null;
    }

    private static async Task<string?> TryViaRelay(HttpClient http, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(AttemptTimeout);
        try
        {
            var relay = await Relay.SendAsync(http, new RelayRequest
            {
                Url = TimeQueryUrl,
                Method = "POST",
                Body = "steamid=0",
                ContentType = "application/x-www-form-urlencoded",
            }, cts.Token);
            return relay.Status == 200 ? relay.Body : null;
        }
        catch
        {
            return null;
        }
    }

    private static async Task<string?> TryDirect(HttpClient http, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(AttemptTimeout);
        try
        {
            using var content = new FormUrlEncodedContent(new Dictionary<string, string> { ["steamid"] = "0" });
            using var resp = await http.PostAsync(TimeQueryUrl, content, cts.Token);
            return resp.IsSuccessStatusCode ? await resp.Content.ReadAsStringAsync(cts.Token) : null;
        }
        catch
        {
            return null;
        }
    }
}