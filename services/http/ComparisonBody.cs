using System.Text.Json;
using Microsoft.AspNetCore.Http;

namespace Catalog.Http;

internal static class ComparisonBody
{
    internal static async Task<string[]> ReadIds(HttpRequest request)
    {
        if (!request.HasJsonContentType())
            throw new BadHttpRequestException("JSON required.", 415);
        try
        {
            using var body = await JsonDocument.ParseAsync(request.Body,
                new() { AllowDuplicateProperties = false, MaxDepth = 3 }, request.HttpContext.RequestAborted);
            var root = body.RootElement;
            if (root.ValueKind == JsonValueKind.Object && root.EnumerateObject().Count() == 1 &&
                root.TryGetProperty("ids", out var ids) && ids.ValueKind == JsonValueKind.Array &&
                ids.GetArrayLength() is >= 2 and <= 5 &&
                ids.EnumerateArray().All(v => v.ValueKind == JsonValueKind.String &&
                    v.GetString() is { Length: > 0 and <= 80 }))
            {
                var values = ids.EnumerateArray().Select(v => v.GetString()!).ToArray();
                if (values.Distinct().Count() == values.Length)
                    return values;
            }
            throw new BadHttpRequestException("Invalid selection.", 422);
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException)
        {
            throw new BadHttpRequestException("Malformed JSON.");
        }
    }
}
