using System.Text;

namespace SteamAuth.Core;

public static class TokenImport
{
    /// <summary>
    /// Creates a Steam Guard account (Base64 shared_secret) or a generic TOTP account (Base32 secret).
    /// </summary>
    public static SteamAccount CreateManual(string? tokenType, string secret, string? name, string? note, int digits, int period, string? algorithm)
    {
        var account = string.Equals(tokenType, "totp", StringComparison.OrdinalIgnoreCase)
            ? BuildTotpAccount(secret, name, digits, period, algorithm)
            : BuildSteamAccount(secret, name);
        if (!string.IsNullOrWhiteSpace(note))
            account.Note = note.Trim();
        return account;
    }

    /// <summary>
    /// Parses QR code content: otpauth:// URI, maFile JSON, steam:// link, or a raw secret.
    /// </summary>
    public static bool TryParseQrContent(string? content, out SteamAccount account, out string error)
    {
        account = null!;
        error = "";
        string text = (content ?? "").Trim();
        if (text.Length == 0) { error = "二维码内容为空。"; return false; }

        if (text.StartsWith("{", StringComparison.Ordinal))
        {
            try { account = MaFile.Parse(text); return true; }
            catch (Exception ex) { error = "无法识别的 maFile 内容：" + ex.Message; return false; }
        }

        if (text.StartsWith("otpauth://", StringComparison.OrdinalIgnoreCase))
            return TryParseOtpAuthUri(text, out account, out error);

        if (text.StartsWith("steam://", StringComparison.OrdinalIgnoreCase))
        {
            var query = Uri.TryCreate(text, UriKind.Absolute, out var steamUri) ? ParseQuery(steamUri.Query) : new Dictionary<string, string>();
            if (query.TryGetValue("secret", out var s) && TrySteamSecretFromOtp(s, out var shared, out _))
            {
                account = BuildSteamAccount(shared, query.GetValueOrDefault("account"));
                return true;
            }
            error = "无法从 steam:// 二维码中识别令牌密钥。";
            return false;
        }

        string compact = new string(text.Where(c => !char.IsWhiteSpace(c)).ToArray());
        bool looksBase64 = compact.Any(c => char.IsLower(c) || c == '+' || c == '/' || c == '=');
        if (looksBase64)
        {
            try { account = BuildSteamAccount(compact, null); return true; } catch { }
            try { account = BuildTotpAccount(compact, null, Totp.DefaultDigits, Totp.DefaultPeriod, "SHA1"); return true; } catch { }
        }
        else
        {
            try { account = BuildTotpAccount(compact, null, Totp.DefaultDigits, Totp.DefaultPeriod, "SHA1"); return true; } catch { }
            try { account = BuildSteamAccount(compact, null); return true; } catch { }
        }
        error = "无法识别二维码内容（支持 otpauth:// 链接、maFile JSON，或 Base32 / Base64 密钥）。";
        return false;
    }

    public static bool TryParseOtpAuthUri(string uriText, out SteamAccount account, out string error)
    {
        account = null!;
        error = "";
        if (!Uri.TryCreate(uriText.Trim(), UriKind.Absolute, out var uri) ||
            !uri.Scheme.Equals("otpauth", StringComparison.OrdinalIgnoreCase))
        {
            error = "不是有效的 otpauth 链接。";
            return false;
        }

        string type = uri.Host.ToLowerInvariant();
        var query = ParseQuery(uri.Query);
        query.TryGetValue("secret", out var secret);
        if (string.IsNullOrWhiteSpace(secret))
        {
            error = "otpauth 链接缺少 secret 参数。";
            return false;
        }

        string label = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')).Trim();
        string? issuer = query.TryGetValue("issuer", out var iss) && !string.IsNullOrWhiteSpace(iss) ? iss.Trim() : null;

        string? labelIssuer = null;
        string labelAccount = label;
        int colon = label.IndexOf(':');
        if (colon >= 0)
        {
            labelIssuer = label[..colon].Trim();
            labelAccount = label[(colon + 1)..].Trim();
        }
        issuer ??= labelIssuer;

        int digits = ParseIntOrDefault(query.GetValueOrDefault("digits"), Totp.DefaultDigits);
        int period = ParseIntOrDefault(query.GetValueOrDefault("period"), Totp.DefaultPeriod);
        string algorithm = (query.GetValueOrDefault("algorithm") ?? "SHA1").Trim().ToUpperInvariant();

        bool isSteam = type == "steam"
            || string.Equals(issuer, "Steam", StringComparison.OrdinalIgnoreCase)
            || string.Equals(labelIssuer, "Steam", StringComparison.OrdinalIgnoreCase)
            || (type == "totp" && digits == SteamTotp.CodeLength && algorithm == "SHA1");

        if (isSteam)
        {
            if (!TrySteamSecretFromOtp(secret, out var shared, out var steamErr))
            {
                error = steamErr;
                return false;
            }
            string steamName = !string.IsNullOrWhiteSpace(labelAccount) ? labelAccount : "";
            try { account = BuildSteamAccount(shared, steamName); }
            catch (FormatException ex) { error = ex.Message; return false; }
            return true;
        }

        if (type != "totp")
        {
            error = $"不支持的令牌类型：{type}（仅支持 TOTP / Steam）。";
            return false;
        }
        if (digits < 6 || digits > 8)
        {
            error = "仅支持 6-8 位的 TOTP 令牌。";
            return false;
        }
        if (period < 1 || period > 300)
        {
            error = "TOTP 周期无效（应为 1-300 秒）。";
            return false;
        }
        string alg;
        try { alg = Totp.NormalizeAlgorithm(algorithm); }
        catch (FormatException ex) { error = ex.Message; return false; }

        string? displayName = !string.IsNullOrWhiteSpace(labelAccount) ? labelAccount : issuer;
        if (!string.IsNullOrWhiteSpace(issuer) && !string.IsNullOrWhiteSpace(labelAccount) &&
            !issuer.Equals(labelAccount, StringComparison.OrdinalIgnoreCase))
            displayName = $"{issuer} - {labelAccount}";
        else if (string.IsNullOrWhiteSpace(displayName))
            displayName = issuer;

        try { account = BuildTotpAccount(secret, displayName, digits, period, alg); }
        catch (FormatException ex) { error = ex.Message; return false; }
        return true;
    }

    private static SteamAccount BuildSteamAccount(string secret, string? name)
    {
        string normalized = secret.Trim().Replace(" ", "").Replace("-", "+").Replace("_", "/");
        int pad = normalized.Length % 4;
        if (pad != 0) normalized = normalized.PadRight(normalized.Length + (4 - pad), '=');
        byte[] key;
        try { key = Convert.FromBase64String(normalized); }
        catch { throw new FormatException("Steam 令牌需要 Base64 格式的 shared_secret。"); }
        if (key.Length < 4) throw new FormatException("Steam 令牌的 shared_secret 长度无效。");

        return new SteamAccount
        {
            AccountName = (name ?? "").Trim(),
            SharedSecret = normalized,
            TokenType = "steam",
        };
    }

    private static SteamAccount BuildTotpAccount(string secret, string? name, int digits, int period, string? algorithm)
    {
        if (digits < 6 || digits > 8) throw new FormatException("TOTP 位数仅支持 6-8 位。");
        int p = period > 0 ? period : Totp.DefaultPeriod;
        if (p < 1 || p > 300) throw new FormatException("TOTP 周期无效（应为 1-300 秒）。");

        string normalized;
        try
        {
            byte[] key = Totp.Base32Decode(secret);
            if (key.Length < 4) throw new FormatException("TOTP 密钥长度无效。");
            normalized = new string(secret.Where(c => !char.IsWhiteSpace(c) && c != '-' && c != '=').ToArray()).ToUpperInvariant();
        }
        catch (FormatException ex)
        {
            throw new FormatException(ex.Message == "TOTP 密钥不是有效的 Base32。" ? "TOTP 密钥需要 Base32 格式（字母 A-Z 和数字 2-7）。" : ex.Message);
        }

        return new SteamAccount
        {
            AccountName = (name ?? "").Trim(),
            SharedSecret = normalized,
            TokenType = "totp",
            Digits = digits,
            Period = p,
            Algorithm = Totp.NormalizeAlgorithm(algorithm),
        };
    }

    // Steam otpauth QR codes usually encode the 20-byte shared_secret as Base32; accept raw Base64 too.
    private static bool TrySteamSecretFromOtp(string secret, out string sharedSecretBase64, out string error)
    {
        sharedSecretBase64 = "";
        error = "";
        string s = secret.Trim();
        try
        {
            bool looksBase32 = s.Replace(" ", "").Replace("-", "").Replace("=", "").All(c => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '2' && c <= '7'));
            if (looksBase32)
            {
                byte[] raw = Totp.Base32Decode(s);
                if (raw.Length >= 10)
                {
                    sharedSecretBase64 = Convert.ToBase64String(raw);
                    return true;
                }
            }
        }
        catch { }
        try
        {
            var acc = BuildSteamAccount(s, null);
            sharedSecretBase64 = acc.SharedSecret;
            return true;
        }
        catch (FormatException ex)
        {
            error = "Steam 二维码中的密钥无效：" + ex.Message;
            return false;
        }
    }

    private static Dictionary<string, string> ParseQuery(string query)
    {
        var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        string q = query.TrimStart('?');
        if (q.Length == 0) return dict;
        foreach (var part in q.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = part.IndexOf('=');
            string k = eq >= 0 ? part[..eq] : part;
            string v = eq >= 0 ? part[(eq + 1)..] : "";
            dict[Uri.UnescapeDataString(k.Replace('+', ' '))] = Uri.UnescapeDataString(v.Replace('+', ' '));
        }
        return dict;
    }

    private static int ParseIntOrDefault(string? s, int fallback) =>
        int.TryParse(s, out var v) ? v : fallback;
}