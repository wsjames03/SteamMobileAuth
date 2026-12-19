using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SteamAuth.Core;

public sealed class RelayRequest
{
    [JsonPropertyName("url")] public string Url { get; set; } = "";
    [JsonPropertyName("method")] public string Method { get; set; } = "GET";
    [JsonPropertyName("body")] public string? Body { get; set; }
    [JsonPropertyName("contentType")] public string? ContentType { get; set; }
    [JsonPropertyName("headers")] public Dictionary<string, string>? Headers { get; set; }
    [JsonPropertyName("proxy")] public string? Proxy { get; set; }
}

public sealed class RelayResponse
{
    [JsonPropertyName("status")] public int Status { get; set; }
    [JsonPropertyName("body")] public string Body { get; set; } = "";
    [JsonPropertyName("eresult")] public int? Eresult { get; set; }
    [JsonPropertyName("errorMessage")] public string? ErrorMessage { get; set; }
}

/// <summary>Client for the same-origin relay endpoint that forwards allow-listed requests to Steam.</summary>
public static class Relay
{
    public const string Endpoint = "/api/relay";

    /// <summary>Proxy URL from the UI setting; empty means the server decides (env PROXY_URL or direct).</summary>
    public static string ProxyUrl { get; set; } = "";

    public static async Task<RelayResponse> SendAsync(HttpClient http, RelayRequest req, CancellationToken ct = default)
    {
        req.Proxy ??= ProxyUrl;
        using var resp = await http.PostAsJsonAsync(Endpoint, req, ct);
        string text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
        {
            string message = text;
            try
            {
                using var doc = JsonDocument.Parse(text);
                if (doc.RootElement.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.String)
                    message = err.GetString() ?? text;
            }
            catch { }
            throw new InvalidOperationException(string.IsNullOrEmpty(message) ? $"转发服务返回 {(int)resp.StatusCode}" : message);
        }
        return JsonSerializer.Deserialize<RelayResponse>(text) ?? new RelayResponse();
    }
}