using System.Net.Http.Headers;
using System.Text.Json;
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
var defaultHttp = CreateHttpClient(envProxyUrl);
var directHttp = CreateHttpClient(null);
var proxyHttpClients = new System.Collections.Concurrent.ConcurrentDictionary<string, HttpClient>(StringComparer.OrdinalIgnoreCase);

HttpClient GetHttpClient(string? requestProxy)
{
    if (requestProxy is null)
        return defaultHttp; // no proxy field in request: fall back to startup PROXY_URL / direct
    if (requestProxy.Length == 0)
        return directHttp;  // explicit empty from UI: direct connect
    return proxyHttpClients.GetOrAdd(requestProxy, CreateHttpClient);
}

var app = builder.Build();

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

app.MapPost("/api/relay", async (RelayRequest req, HttpContext ctx) =>
{
    if (!IsAllowed(req.Url, out string reason))
        return Results.Json(new { error = reason }, statusCode: 400);

    string? requestProxy = req.Proxy is null ? null : req.Proxy.Trim();
    if (!string.IsNullOrEmpty(requestProxy) &&
        (!Uri.TryCreate(requestProxy, UriKind.Absolute, out var proxyUri) ||
         (proxyUri.Scheme != "http" && proxyUri.Scheme != "https")))
        return Results.Json(new { error = "代理地址格式无效，应为 http://主机:端口" }, statusCode: 400);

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
        using var resp = await GetHttpClient(requestProxy).SendAsync(request, ctx.RequestAborted);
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
        return Results.Json(new { error = "无法连接 Steam（可能是网络被墙，请在首页填写可用的代理地址，或给转发服务配置 PROXY_URL）：" + ex.Message }, statusCode: 502);
    }
});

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