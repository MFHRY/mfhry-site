using System.Net;
using System.Security.Cryptography;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace Mfhry.Core;

public sealed class CloudflareException(string message, HttpStatusCode? status = null) : Exception(message)
{
    public HttpStatusCode? Status { get; } = status;
}

public sealed class CloudflareKeyRotator(HttpClient http)
{
    private const string ApiBase = "https://api.cloudflare.com/client/v4";

    public async Task EnsureProjectAccessAsync(string token, string accountId, string projectName, CancellationToken cancellationToken)
    {
        using var request = CreateRequest(HttpMethod.Get, $"/accounts/{Uri.EscapeDataString(accountId)}/pages/projects/{Uri.EscapeDataString(projectName)}", token);
        using var response = await http.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
            throw new CloudflareException(DescribeFailure(response, "无法访问 Pages 项目，请检查账户 ID、项目名和 Pages Write 权限"), response.StatusCode);
    }

    public async Task PublishKeyAsync(string token, string accountId, string projectName, string adminKey, CancellationToken cancellationToken)
    {
        if (adminKey.Length < 32) throw new CloudflareException("新管理员密钥至少需要 32 位");
        var payload = new
        {
            deployment_configs = new
            {
                production = new
                {
                    env_vars = new Dictionary<string, object?>
                    {
                        ["ADMIN_KEY"] = new { type = "secret_text", value = adminKey }
                    }
                }
            }
        };
        using var request = CreateRequest(HttpMethod.Patch, $"/accounts/{Uri.EscapeDataString(accountId)}/pages/projects/{Uri.EscapeDataString(projectName)}", token);
        request.Content = JsonContent.Create(payload);
        using var response = await http.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
            throw new CloudflareException(DescribeFailure(response, "密钥写入失败；现有密钥未被本工具覆盖"), response.StatusCode);
    }

    public async Task<bool> SiteAcceptsKeyAsync(string siteUrl, string adminKey, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(new Uri(NormalizeSiteUrl(siteUrl)), "/api/auth"));
        request.Content = JsonContent.Create(new { key = adminKey });
        using var response = await http.SendAsync(request, cancellationToken);
        return response.IsSuccessStatusCode;
    }

    public static string GenerateKey()
    {
        var bytes = RandomNumberGenerator.GetBytes(32);
        return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    public static string NormalizeSiteUrl(string siteUrl)
    {
        var normalized = siteUrl.Trim().TrimEnd('/');
        if (!normalized.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            normalized = "https://" + normalized;
        var uri = new Uri(normalized);
        if (uri.Scheme != Uri.UriSchemeHttps || !string.Equals(uri.Host, "mfhry.store", StringComparison.OrdinalIgnoreCase) || !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
            throw new CloudflareException("网站地址必须是 https://mfhry.store");
        return uri.AbsoluteUri.TrimEnd('/');
    }

    private static HttpRequestMessage CreateRequest(HttpMethod method, string path, string token)
    {
        var request = new HttpRequestMessage(method, ApiBase + path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        return request;
    }

    private static string DescribeFailure(HttpResponseMessage response, string fallback)
    {
        if ((int)response.StatusCode is 401 or 403)
            return fallback + "（Cloudflare 拒绝了此令牌）";
        if ((int)response.StatusCode == 404)
            return fallback + "（项目不存在或令牌不可见）";
        if ((int)response.StatusCode == 429)
            return fallback + "（请求过于频繁，请稍后重试）";
        return fallback + $"（HTTP {(int)response.StatusCode}）";
    }
}
