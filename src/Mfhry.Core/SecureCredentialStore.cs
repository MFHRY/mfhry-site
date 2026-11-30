using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Mfhry.Core;

public sealed class StoredCredentials
{
    [JsonPropertyName("token")] public string Token { get; set; } = "";
    [JsonPropertyName("adminKey")] public string AdminKey { get; set; } = "";
    [JsonPropertyName("siteUrl")] public string SiteUrl { get; set; } = "https://mfhry.store";
    [JsonPropertyName("accountId")] public string AccountId { get; set; } = "";
    [JsonPropertyName("projectName")] public string ProjectName { get; set; } = "mfhry-site";
}

public static class SecureCredentialStore
{
    private static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MFHRY");
    private static readonly string FilePath = Path.Combine(Folder, "security.dat");
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = false };

    public static StoredCredentials Load()
    {
        try
        {
            if (!File.Exists(FilePath)) return new StoredCredentials();
            var encrypted = File.ReadAllBytes(FilePath);
            var plain = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
            return JsonSerializer.Deserialize<StoredCredentials>(Encoding.UTF8.GetString(plain)) ?? new StoredCredentials();
        }
        catch
        {
            return new StoredCredentials();
        }
    }

    public static void Save(StoredCredentials credentials)
    {
        Directory.CreateDirectory(Folder);
        var plain = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(credentials, JsonOptions));
        var encrypted = ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser);
        var temporary = FilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(temporary, encrypted);
            File.Move(temporary, FilePath, true);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    public static void Clear()
    {
        if (File.Exists(FilePath)) File.Delete(FilePath);
    }
}
