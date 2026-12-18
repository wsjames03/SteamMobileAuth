using System.Security.Cryptography;

namespace SteamAuth.Core;

public static class SteamTotp
{
    private const string Alphabet = "23456789BCDFGHJKMNPQRTVWXY";
    public const int TimeStepSeconds = 30;
    public const int CodeLength = 5;

    public static string GenerateCode(string sharedSecretBase64, long unixTime)
    {
        if (string.IsNullOrWhiteSpace(sharedSecretBase64))
            return "";

        string normalized = sharedSecretBase64.Trim().Replace(" ", "").Replace("-", "+").Replace("_", "/");
        int pad = normalized.Length % 4;
        if (pad != 0) normalized = normalized.PadRight(normalized.Length + (4 - pad), '=');
        byte[] key = Convert.FromBase64String(normalized);

        byte[] counter = new byte[8];
        long step = unixTime / TimeStepSeconds;
        for (int i = 7; i >= 0; i--)
        {
            counter[i] = (byte)step;
            step >>= 8;
        }

        byte[] hash;
        using (var hmac = new HMACSHA1(key))
            hash = hmac.ComputeHash(counter);

        int offset = hash[19] & 0x0F;
        int codePoint = (hash[offset] & 0x7F) << 24
                      | (hash[offset + 1] & 0xFF) << 16
                      | (hash[offset + 2] & 0xFF) << 8
                      | (hash[offset + 3] & 0xFF);

        char[] code = new char[CodeLength];
        for (int i = 0; i < CodeLength; i++)
        {
            code[i] = Alphabet[codePoint % Alphabet.Length];
            codePoint /= Alphabet.Length;
        }
        return new string(code);
    }

    public static int SecondsRemaining(long unixTime) =>
        (int)(TimeStepSeconds - (unixTime % TimeStepSeconds));
}