using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Catalog.Contracts;

namespace Catalog.Intelligence;

// A deployment review covers one endpoint, key, region, model and flat token tariff.
// Rates are USD per million tokens, including any regional premium.
internal sealed record DirectApproval(string Provider, string Endpoint, string Region, string Model,
    string ResponseModel, string AccountRegion, string KeySha256, DateTimeOffset ValidUntil, bool RegionalProcessing, bool ZdrOnly,
    bool JsonOutput, bool TokenBillingOnly, long AccountLimitMicros, long MaximumMicros, int PromptTokenBound,
    decimal PromptPerMillion, decimal CachedPerMillion, decimal CompletionPerMillion);

internal sealed class DirectProvider(DirectApproval review, string token, TimeProvider time, HttpMessageHandler handler)
    : IResearchProvider, IDisposable
{
    private const int OutputLimit = 128;
    private readonly HttpClient http = ProviderProtocol.Client(handler);
    public string Route => review.Provider;

    private string? Endpoint => Route switch
    {
        "openai" => $"https://{review.Region}.api.openai.com/v1/responses",
        "claude" when review.Region == "us" => "https://api.anthropic.com/v1/messages",
        "gemini" => $"https://generativelanguage.googleapis.com/v1beta/models/{review.Model}:generateContent",
        "deepseek" => "https://api.deepseek.com/chat/completions",
        _ => null
    };

    private static bool Identifier(string? s) => s is { Length: > 0 and <= 128 } &&
        char.IsAsciiLetterOrDigit(s[0]) && s.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.');

    internal bool Approved(long ceiling) =>
        review.Region is "eu" or "us" && review.AccountRegion == review.Region &&
        review.RegionalProcessing && review.ZdrOnly &&
        review.JsonOutput && review.TokenBillingOnly && TariffCurrent(60) &&
        Identifier(review.Model) && Identifier(review.ResponseModel) && Endpoint != null && review.Endpoint == Endpoint &&
        token.Length is > 0 and <= 1024 && token.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.') &&
        review.KeySha256 == Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token))) &&
        review.MaximumMicros > 0 && review.MaximumMicros <= ceiling && review.AccountLimitMicros >= review.MaximumMicros &&
        review.PromptTokenBound is > ProviderProtocol.FramingAllowance and <= 1000000 &&
        review.PromptPerMillion is > 0 and <= 1000000 && review.CompletionPerMillion is > 0 and <= 1000000 &&
        review.CachedPerMillion >= 0 && review.CachedPerMillion <= review.PromptPerMillion &&
        decimal.Ceiling(review.PromptTokenBound * review.PromptPerMillion +
            OutputLimit * review.CompletionPerMillion) <= review.MaximumMicros;

    private bool TariffCurrent(int margin)
    {
        var now = time.GetUtcNow();
        return review.ValidUntil > now.AddSeconds(margin) &&
            (Route != "deepseek" || DeepSeekPricing.Accepts(review, now));
    }

    internal bool Allows(ResearchTask task, Variant[] products) => Prepare(task, products) != null;

    private byte[]? Prepare(ResearchTask task, Variant[] products)
    {
        if (task.Operation != "research" || task.Intent.Provider != Route || task.Intent.Preferences != null ||
            !ProviderProtocol.AllowedProducts(products) || !Approved(task.CeilingMicros)) return null;
        var body = Payload(products);
        return body.Length + ProviderProtocol.FramingAllowance <= review.PromptTokenBound ? body : null;
    }

    private byte[] Payload(Variant[] products)
    {
        const string instruction = ProviderProtocol.Instructions + " Return JSON like {\"slots\":[0]}.";
        string input = ProviderProtocol.Options(products);
        var schema = new
        {
            type = "object", additionalProperties = false, required = new[] { "slots" },
            properties = new { slots = new { type = "array", items = new { type = "integer" } } }
        };
        object payload = Route switch
        {
            "openai" => new
            {
                model = review.Model, store = false, service_tier = "default", instructions = instruction, input, max_output_tokens = OutputLimit,
                text = new { format = new { type = "json_schema", name = "shortlist", strict = true, schema } }
            },
            "claude" => new
            {
                model = review.Model, inference_geo = review.Region, service_tier = "standard_only", max_tokens = OutputLimit, system = instruction,
                messages = new[] { new { role = "user", content = input } },
                output_config = new { format = new { type = "json_schema", schema } }
            },
            "gemini" => new
            {
                systemInstruction = new { parts = new[] { new { text = instruction } } },
                contents = new[] { new { role = "user", parts = new[] { new { text = input } } } },
                generationConfig = new { maxOutputTokens = OutputLimit, responseMimeType = "application/json",
                    responseJsonSchema = schema }
            },
            "deepseek" => new
            {
                model = review.Model, max_tokens = OutputLimit, thinking = new { type = "disabled" },
                messages = new[] { new { role = "system", content = instruction }, new { role = "user", content = input } },
                response_format = new { type = "json_object" }
            },
            _ => throw new InvalidOperationException()
        };
        return JsonSerializer.SerializeToUtf8Bytes(payload);
    }

    private HttpRequestMessage Request(byte[] payload)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, Endpoint)
        {
            Content = new ByteArrayContent(payload)
        };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        if (Route == "claude")
        {
            request.Headers.Add("x-api-key", token);
            request.Headers.Add("anthropic-version", "2023-06-01");
        }
        else if (Route == "gemini") request.Headers.Add("x-goog-api-key", token);
        else request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return request;
    }

    private static JsonElement Only(JsonElement array) => array.GetArrayLength() == 1
        ? array[0] : throw new JsonException();

    private (string? Text, bool Complete) Content(JsonElement root)
    {
        switch (Route)
        {
            case "openai":
                var output = Only(root.GetProperty("output"));
                var text = Only(output.GetProperty("content"));
                return (text.GetProperty("text").GetString(),
                    root.GetProperty("status").GetString() == "completed" &&
                    output.GetProperty("type").GetString() == "message" &&
                    output.GetProperty("role").GetString() == "assistant" &&
                    output.GetProperty("status").GetString() == "completed" &&
                    text.GetProperty("type").GetString() == "output_text");
            case "claude":
                var block = Only(root.GetProperty("content"));
                return (block.GetProperty("text").GetString(),
                    root.GetProperty("type").GetString() == "message" &&
                    root.GetProperty("role").GetString() == "assistant" &&
                    root.GetProperty("stop_reason").GetString() == "end_turn" &&
                    block.GetProperty("type").GetString() == "text");
            case "gemini":
                var candidate = Only(root.GetProperty("candidates"));
                var message = candidate.GetProperty("content");
                var part = Only(message.GetProperty("parts"));
                return (part.GetProperty("text").GetString(),
                    candidate.GetProperty("finishReason").GetString() == "STOP" &&
                    message.GetProperty("role").GetString() == "model" &&
                    !part.TryGetProperty("functionCall", out _) &&
                    (!part.TryGetProperty("thought", out var thought) || !thought.GetBoolean()));
            default:
                var choice = Only(root.GetProperty("choices"));
                var answer = choice.GetProperty("message");
                return (answer.GetProperty("content").GetString(),
                    choice.GetProperty("finish_reason").GetString() == "stop" &&
                    answer.GetProperty("role").GetString() == "assistant" &&
                    !answer.TryGetProperty("tool_calls", out _) && !answer.TryGetProperty("function_call", out _) &&
                    (!answer.TryGetProperty("refusal", out var refusal) || refusal.ValueKind == JsonValueKind.Null));
        }
    }

    private ProviderReply Decode(JsonElement root, HttpStatusCode status, ResearchTask task, Variant[] variants)
    {
        long? charge = null;
        try
        {
            if (root.GetProperty(Route == "gemini" ? "modelVersion" : "model").GetString() != review.ResponseModel)
                return new("Interrupted", null, null);
            if (!TariffCurrent(0)) return new("Interrupted", null, null);
            var usage = TokenUsage.Read(review, root);
            var calculated = (long)decimal.Ceiling((usage.Input - usage.Cached) * review.PromptPerMillion +
                usage.Cached * review.CachedPerMillion + usage.Output * review.CompletionPerMillion);
            // An incomplete reply may contain billable text. Check its receipt before trusting the finish flag.
            if (usage.Visible == 0)
            {
                if (!string.IsNullOrWhiteSpace(Content(root).Text)) return new("Interrupted", null, null);
                return new("Failed", calculated, null);
            }
            charge = calculated;
            if (status != HttpStatusCode.OK || charge > review.MaximumMicros || usage.Input > review.PromptTokenBound ||
                usage.Output > OutputLimit || root.TryGetProperty("error", out var error) && error.ValueKind != JsonValueKind.Null)
                return new("Failed", charge, null);
            var output = Content(root);
            var report = output.Complete ? ProviderProtocol.Report(task, variants, output.Text) : null;
            return new(report == null ? "Failed" : "Completed", charge, report);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or KeyNotFoundException or FormatException or OverflowException)
        {
            return new(charge == null ? "Interrupted" : "Failed", charge, null);
        }
    }

    public async Task<ProviderReply> Run(ResearchTask task, Variant[] variants, CancellationToken ct)
    {
        if (Prepare(task, variants) is not { } body) return new("Failed", 0, null);
        using var request = Request(body);
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseContentRead, ct);
        if (response.Content.Headers.ContentType?.MediaType != "application/json") return new("Interrupted", null, null);
        using var json = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct),
            new JsonDocumentOptions { AllowDuplicateProperties = false, MaxDepth = 16 });
        return Decode(json.RootElement, response.StatusCode, task, variants);
    }

    public void Dispose() => http.Dispose();
}
