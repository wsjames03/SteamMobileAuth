using System.Security.Cryptography;
using System.Text;

namespace SteamAuth.Core;

/// <summary>Port of SDA's FileEncryptor: PBKDF2(SHA1, 50000 rounds) + AES-256-CBC/PKCS7, Base64 in/out.</summary>
public static class FileEncryptor
{
    private const int Pbkdf2Iterations = 50000;
    private const int SaltLength = 8;
    private const int KeySizeBytes = 32;
    private const int IvLength = 16;

    public static string GetRandomSalt()
    {
        byte[] salt = RandomNumberGenerator.GetBytes(SaltLength);
        return Convert.ToBase64String(salt);
    }

    public static string GetInitializationVector()
    {
        byte[] iv = RandomNumberGenerator.GetBytes(IvLength);
        return Convert.ToBase64String(iv);
    }

    private static byte[] GetEncryptionKey(string password, string salt)
    {
        if (string.IsNullOrEmpty(password)) throw new ArgumentException("密码为空");
        if (string.IsNullOrEmpty(salt)) throw new ArgumentException("盐为空");
        using var pbkdf2 = new Rfc2898DeriveBytes(password, Convert.FromBase64String(salt), Pbkdf2Iterations, HashAlgorithmName.SHA1);
        return pbkdf2.GetBytes(KeySizeBytes);
    }

    public static string? DecryptData(string password, string passwordSalt, string iv, string encryptedData)
    {
        if (string.IsNullOrEmpty(password)) throw new ArgumentException("密码为空");
        if (string.IsNullOrEmpty(passwordSalt)) throw new ArgumentException("盐为空");
        if (string.IsNullOrEmpty(iv)) throw new ArgumentException("IV 为空");
        if (string.IsNullOrEmpty(encryptedData)) throw new ArgumentException("密文为空");

        byte[] cipherText = Convert.FromBase64String(encryptedData.Trim());
        byte[] key = GetEncryptionKey(password, passwordSalt);

        try
        {
            using var aes = Aes.Create();
            aes.Key = key;
            aes.IV = Convert.FromBase64String(iv);
            aes.Mode = CipherMode.CBC;
            aes.Padding = PaddingMode.PKCS7;
            using var decryptor = aes.CreateDecryptor();
            using var ms = new MemoryStream(cipherText);
            using var cs = new CryptoStream(ms, decryptor, CryptoStreamMode.Read);
            using var reader = new StreamReader(cs, Encoding.UTF8);
            return reader.ReadToEnd();
        }
        catch (CryptographicException)
        {
            return null;
        }
    }

    public static string EncryptData(string password, string passwordSalt, string iv, string plaintext)
    {
        if (string.IsNullOrEmpty(password)) throw new ArgumentException("密码为空");
        if (string.IsNullOrEmpty(passwordSalt)) throw new ArgumentException("盐为空");
        if (string.IsNullOrEmpty(iv)) throw new ArgumentException("IV 为空");
        if (string.IsNullOrEmpty(plaintext)) throw new ArgumentException("明文为空");

        byte[] key = GetEncryptionKey(password, passwordSalt);
        byte[] plainBytes = Encoding.UTF8.GetBytes(plaintext);

        using var aes = Aes.Create();
        aes.Key = key;
        aes.IV = Convert.FromBase64String(iv);
        aes.Mode = CipherMode.CBC;
        aes.Padding = PaddingMode.PKCS7;
        using var encryptor = aes.CreateEncryptor();
        using var ms = new MemoryStream();
        using (var cs = new CryptoStream(ms, encryptor, CryptoStreamMode.Write))
        {
            cs.Write(plainBytes, 0, plainBytes.Length);
            cs.FlushFinalBlock();
        }
        return Convert.ToBase64String(ms.ToArray());
    }
}