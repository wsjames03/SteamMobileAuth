using System.Net.Http.Headers;
using System.Text.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using SteamAuth.Core;

string webRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "wwwroot"));
if (!Directory.Exists(webRoot))
    webRoot = Path.GetFullPath(Path.Combine(Directory.GetCurrentDirectory(), "wwwroot"));

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    WebRootPath = Directory.Exists(webRoot) ? webRoot : null,
});
builder.WebHost.UseUrls(builder.Configuration["urls"] ?? Environment.GetEnvironmentVariable("URLS") ?? "http://localhost:5203");

static HttpClient CreateHttpClient(string? proxyUrl)
{
    var handler = new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        AutomaticDecompression = System.Net.DecompressionMethods.All,
        ConnectTimeout = TimeSpan.FromSeconds(20),
    };
    if (!string.IsNullOrWhiteSpace(proxyUrl))
        handler.Proxy = new System.Net.WebProxy(proxyUrl.Trim());
    else
        handler.UseProxy = false; // empty = direct connect, do not fall back to the Windows system proxy
    return new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(40) };
}

string? envProxyUrl = Environment.GetEnvironmentVariable("PROXY_URL") ?? builder.Configuration["PROXY_URL"];
var steamHttp = CreateHttpClient(envProxyUrl);

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = 429;
    options.AddPolicy("relay", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 60,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
        }));
    options.OnRejected = async (context, token) =>
    {
        context.HttpContext.Response.StatusCode = 429;
        await context.HttpContext.Response.WriteAsJsonAsync(new { error = "请求过于频繁，请稍后再试" }, token);
    };
});

var app = builder.Build();

// Trust X-Forwarded-For from the loopback reverse proxy (Caddy) so the rate limit partitions per real client IP.
app.UseForwardedHeaders(new ForwardedHeadersOptions { ForwardedHeaders = ForwardedHeaders.XForwardedFor });
app.UseRateLimiter();

var contentTypeProvider = new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider();
contentTypeProvider.Mappings[".webmanifest"] = "application/manifest+json";
contentTypeProvider.Mappings[".dat"] = "application/octet-stream";
contentTypeProvider.Mappings[".blat"] = "application/octet-stream";

if (Directory.Exists(webRoot))
{
    app.UseDefaultFiles();
    app.UseStaticFiles(new StaticFileOptions
    {
        ServeUnknownFileTypes = true,
        DefaultContentType = "application/octet-stream",
        ContentTypeProvider = contentTypeProvider,
    });
}

app.MapGet("/api/health", () => Results.Json(new { ok = true }));

app.MapPost("/api/relay", async (RelayRequest req, HttpContext ctx, ILoggerFactory logFactory) =>
{
    if (!IsAllowed(req.Url, out string reason))
        return Results.Json(new { error = reason }, statusCode: 400);

    using var request = new HttpRequestMessage(new HttpMethod(string.IsNullOrEmpty(req.Method) ? "GET" : req.Method.ToUpperInvariant()), req.Url);

    if (!string.IsNullOrEmpty(req.Body))
    {
        request.Content = new StringContent(req.Body, System.Text.Encoding.UTF8);
        request.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(string.IsNullOrEmpty(req.ContentType) ? "application/x-www-form-urlencoded" : req.ContentType);
    }

    if (req.Headers is not null)
    {
        foreach (var (key, value) in req.Headers)
        {
            if (!AllowedHeaders.Contains(key)) continue;
            if (key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) continue;
            if (key.Equals("User-Agent", StringComparison.OrdinalIgnoreCase))
                request.Headers.TryAddWithoutValidation("User-Agent", value);
            else if (key.Equals("Cookie", StringComparison.OrdinalIgnoreCase) || key.Equals("Accept", StringComparison.OrdinalIgnoreCase))
                request.Headers.TryAddWithoutValidation(key, value);
        }
    }

    try
    {
        using var resp = await steamHttp.SendAsync(request, ctx.RequestAborted);
        string body = await resp.Content.ReadAsStringAsync(ctx.RequestAborted);
        string? eresultHeader = resp.Headers.TryGetValues("x-eresult", out var erv) ? erv.FirstOrDefault() : null;
        string? errorHeader = resp.Headers.TryGetValues("x-error_message", out var emv) ? emv.FirstOrDefault() : null;
        return Results.Json(new RelayResponse
        {
            Status = (int)resp.StatusCode,
            Body = body,
            Eresult = int.TryParse(eresultHeader, out int er) ? er : null,
            ErrorMessage = errorHeader,
        });
    }
    catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
    {
        // Log host+path only: query strings carry access_token and must never be logged.
        var target = Uri.TryCreate(req.Url, UriKind.Absolute, out var failUri) ? failUri.Host + failUri.AbsolutePath : "?";
        logFactory.CreateLogger("Relay").LogWarning(ex, "Relay to {Target} failed", target);
        return Results.Json(new { error = "无法连接 Steam，请稍后重试（服务器网络无法直连 Steam 时，可在服务端配置 PROXY_URL 环境变量）" }, statusCode: 502);
    }
}).RequireRateLimiting("relay");

if (Directory.Exists(webRoot))
    app.MapFallbackToFile("index.html");

app.Run();

static bool IsAllowed(string url, out string reason)
{
    reason = "";
    if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != "https")
    {
        reason = "无效的 URL";
        return false;
    }

    string host = uri.Host.ToLowerInvariant();
    string path = uri.AbsolutePath;

    if (host == "steamcommunity.com" && path.StartsWith("/mobileconf/", StringComparison.Ordinal))
        return true;

    if (host == "api.steampowered.com" && path.StartsWith("/IAuthenticationService/GenerateAccessTokenForApp/", StringComparison.Ordinal))
        return true;

    if (host == "api.steampowered.com" && path.StartsWith("/IAuthenticationService/GetAuthSessionInfo/", StringComparison.Ordinal))
        return true;

    if (host == "api.steampowered.com" && path.StartsWith("/IAuthenticationService/UpdateAuthSessionWithMobileConfirmation/", StringComparison.Ordinal))
        return true;

    if (host == "api.steampowered.com" && path.StartsWith("/ITwoFactorService/QueryTime/", StringComparison.Ordinal))
        return true;

    reason = "该目标地址不在允许转发的范围内";
    return false;
}

partial class Program
{
    private static readonly HashSet<string> AllowedHeaders = new(StringComparer.OrdinalIgnoreCase)
    {
        "User-Agent", "Cookie", "Accept", "Content-Type",
    };
}