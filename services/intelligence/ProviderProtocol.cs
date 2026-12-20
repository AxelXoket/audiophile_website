using System.Text.Json;
using System.Text.Json.Serialization;
using Catalog.Contracts;

namespace Catalog.Intelligence;

internal static class ProviderProtocol
{
    internal const string Instructions = "Select up to five options. Prefer distinct forms and preserve the given order within a form. Return only slot numbers.";

    // This conservative size check supplements the reviewed token budget for each model.
    internal const int FramingAllowance = 256;

    internal static SocketsHttpHandler Transport() => new()
    {
        AllowAutoRedirect = false, UseCookies = false, UseProxy = false, ActivityHeadersPropagator = null,
        ConnectTimeout = TimeSpan.FromSeconds(5), PooledConnectionLifetime = TimeSpan.FromMinutes(5)
    };

    internal static HttpClient Client(HttpMessageHandler handler) =>
        new(handler) { Timeout = TimeSpan.FromSeconds(55), MaxResponseContentBufferSize = 65536 };

    internal static bool AllowedProducts(Variant[] products) => products.Length is > 0 and <= 40 &&
        products.All(p => p.Form is "wireless-in-ear" or "in-ear" or "over-ear" or "on-ear");

    internal static string Options(Variant[] products) =>
        JsonSerializer.Serialize(products.Select((p, i) => new { slot = i, form = p.Form }));

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record Selection(int[] Slots);

    internal static ResearchReport? Report(ResearchTask task, Variant[] variants, string? content)
    {
        if (content is not { Length: > 0 and <= 1024 }) return null;
        var slots = JsonSerializer.Deserialize<Selection>(content, ResearchJson.Options)?.Slots;
        if (slots is not { Length: > 0 and <= 5 } || slots.Any(i => i < 0 || i >= variants.Length) ||
            slots.Distinct().Count() != slots.Length) return null;
        return LocalResearch.Explain(task, slots.Select(i => variants[i]).ToArray());
    }

    // Only the selected worker reads its own settings. Never accept credentials or endpoints in a job.
    internal static IResearchProvider? Load(string route, Func<string, string?> read, TimeProvider? clock = null)
    {
        if (!ResearchRoutes.External(route)) return null;
        string prefix = "RESEARCH_" + route.ToUpperInvariant();
        if (read(prefix + "_REVIEW") is not { Length: > 0 and <= 32768 } json ||
            read(prefix + "_KEY") is not { Length: > 0 and <= 1024 } token) return null;
        var options = new JsonSerializerOptions(ResearchJson.Options)
        {
            UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow, RespectRequiredConstructorParameters = true
        };
        try
        {
            if (route == "openrouter")
            {
                var approval = JsonSerializer.Deserialize<RouterApproval>(json, options);
                if (approval == null) return null;
                var router = new OpenRouterProvider(approval, token);
                if (router.Approved(long.MaxValue)) return router;
                router.Dispose();
            }
            else
            {
                var approval = JsonSerializer.Deserialize<DirectApproval>(json, options);
                if (approval == null || approval.Provider != route) return null;
                if (route == "deepseek" && !DeepSeekPricing.Supports(approval.Model)) return null;
                var direct = new DirectProvider(approval, token, clock ?? TimeProvider.System, Transport());
                if (direct.Approved(long.MaxValue)) return direct;
                direct.Dispose();
            }
        }
        catch (JsonException) { return null; }
        return null;
    }
}
