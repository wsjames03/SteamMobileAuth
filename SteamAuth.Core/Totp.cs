using System.Security.Cryptography;
using System.Text;

namespace SteamAuth.Core;

public static class Totp
{
    public const int DefaultPeriod = 30;
    public const int DefaultDigits = 6;

    private const string Base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    public static string GenerateCode(string base32Secret, long unixTime, int digits = DefaultDigits, int period = DefaultPeriod, string? algorithm = "SHA1")
    {
        if (string.IsNullOrWhiteSpace(base32Secret))
            return "";

        byte[] key = Base32Decode(base32Secret);
        if (key.Length == 0)
            throw new FormatException("TOTP 密钥不是有效的 Base32。");

        int d = Math.Clamp(digits, 1, 9);
        int p = period > 0 ? period : DefaultPeriod;

        byte[] counter = new byte[8];
        long step = unixTime / p;
        for (int i = 7; i >= 0; i--)
        {
            counter[i] = (byte)step;
            step >>= 8;
        }

        byte[] hash;
        using (HMAC hmac = CreateHmac(algorithm, key))
            hash = hmac.ComputeHash(counter);

        int offset = hash[^1] & 0x0F;
        long binCode = ((long)(hash[offset] & 0x7F) << 24)
                     | ((long)(hash[offset + 1] & 0xFF) << 16)
                     | ((long)(hash[offset + 2] & 0xFF) << 8)
                     | (long)(hash[offset + 3] & 0xFF);

        long mod = 1;
        for (int i = 0; i < d; i++) mod *= 10;
        return (binCode % mod).ToString().PadLeft(d, '0');
    }

    public static int SecondsRemaining(long unixTime, int period)
    {
        int p = period > 0 ? period : DefaultPeriod;
        return (int)(p - (unixTime % p));
    }

    public static byte[] Base32Decode(string input)
    {
        var clean = new StringBuilder(input.Length);
        foreach (char c in input)
        {
            if (char.IsWhiteSpace(c) || c == '-' || c == '=') continue;
            clean.Append(char.ToUpperInvariant(c));
        }

        var output = new List<byte>(clean.Length * 5 / 8);
        int buffer = 0, bitsLeft = 0;
        foreach (char c in clean.ToString())
        {
            int val = Base32Alphabet.IndexOf(c);
            if (val < 0) throw new FormatException("TOTP 密钥不是有效的 Base32。");
            buffer = ((buffer << 5) | val) & 0x1FFF;
            bitsLeft += 5;
            if (bitsLeft >= 8)
            {
                bitsLeft -= 8;
                output.Add((byte)((buffer >> bitsLeft) & 0xFF));
            }
        }
        return output.ToArray();
    }

    public static string Base32Encode(byte[] data)
    {
        var sb = new StringBuilder((data.Length * 8 + 4) / 5);
        int buffer = 0, bitsLeft = 0;
        foreach (byte b in data)
        {
            buffer = (buffer << 8) | b;
            bitsLeft += 8;
            while (bitsLeft >= 5)
            {
                bitsLeft -= 5;
                sb.Append(Base32Alphabet[(buffer >> bitsLeft) & 0x1F]);
            }
        }
        if (bitsLeft > 0)
            sb.Append(Base32Alphabet[(buffer << (5 - bitsLeft)) & 0x1F]);
        return sb.ToString();
    }

    public static string NormalizeAlgorithm(string? algorithm)
    {
        string a = (algorithm ?? "SHA1").Trim().Replace("-", "").ToUpperInvariant();
        return a switch
        {
            "SHA1" or "HMACSHA1" => "SHA1",
            "SHA256" or "HMACSHA256" => "SHA256",
            "SHA512" or "HMACSHA512" => "SHA512",
            _ => throw new FormatException("不支持的 TOTP 算法（仅支持 SHA1 / SHA256 / SHA512）。"),
        };
    }

    private static HMAC CreateHmac(string? algorithm, byte[] key) => NormalizeAlgorithm(algorithm) switch
    {
        "SHA256" => new HMACSHA256(key),
        "SHA512" => new HMACSHA512(key),
        _ => new HMACSHA1(key),
    };
}