using System.Text.Json;

namespace Catalog.Intelligence;

internal readonly record struct TokenUsage(int Input, int Cached, int Output, int Visible)
{
    private static int Count(JsonElement element, string field, bool optional = false)
    {
        if (optional && !element.TryGetProperty(field, out _)) return 0;
        int count = element.GetProperty(field).GetInt32();
        return count is >= 0 and <= 10000000 ? count : throw new JsonException();
    }

    internal static TokenUsage Read(DirectApproval review, JsonElement root)
    {
        string route = review.Provider;
        var usage = root.GetProperty(route == "gemini" ? "usageMetadata" : "usage");
        int input, output, cached;
        int hidden = 0;
        switch (route)
        {
            case "openai":
                if (root.GetProperty("service_tier").GetString() != "default") throw new JsonException();
                input = Count(usage, "input_tokens");
                output = Count(usage, "output_tokens");
                cached = Count(usage.GetProperty("input_tokens_details"), "cached_tokens");
                if (usage.TryGetProperty("output_tokens_details", out var completion))
                    hidden = Count(completion, "reasoning_tokens", true);
                if (Count(usage, "total_tokens") != input + output) throw new JsonException();
                break;
            case "claude":
                if (usage.GetProperty("service_tier").GetString() != "standard" ||
                    usage.GetProperty("inference_geo").GetString() != review.Region ||
                    usage.GetProperty("speed").GetString() != "standard") throw new JsonException();
                // Cache writes have a separate tariff. No cache controls or server tools were requested.
                if (Count(usage, "cache_creation_input_tokens", true) != 0 ||
                    usage.TryGetProperty("server_tool_use", out var tools) && tools.ValueKind != JsonValueKind.Null)
                    throw new JsonException();
                cached = Count(usage, "cache_read_input_tokens", true);
                input = Count(usage, "input_tokens") + cached;
                output = Count(usage, "output_tokens");
                break;
            case "gemini":
                if (usage.GetProperty("serviceTier").GetString() != "standard") throw new JsonException();
                input = Count(usage, "promptTokenCount");
                cached = Count(usage, "cachedContentTokenCount", true);
                hidden = Count(usage, "thoughtsTokenCount", true);
                output = Count(usage, "candidatesTokenCount") + hidden;
                if (Count(usage, "toolUsePromptTokenCount", true) != 0 ||
                    Count(usage, "totalTokenCount") != input + output) throw new JsonException();
                break;
            case "deepseek":
                if (usage.TryGetProperty("server_tool_use", out var charges) && charges.ValueKind != JsonValueKind.Null)
                    throw new JsonException();
                input = Count(usage, "prompt_tokens");
                output = Count(usage, "completion_tokens");
                if (usage.TryGetProperty("completion_tokens_details", out var breakdown))
                    hidden = Count(breakdown, "reasoning_tokens", true);
                cached = usage.TryGetProperty("prompt_tokens_details", out var details)
                    ? Count(details, "cached_tokens") : Count(usage, "prompt_cache_hit_tokens");
                if (usage.TryGetProperty("prompt_cache_hit_tokens", out _) && Count(usage, "prompt_cache_hit_tokens") != cached ||
                    usage.TryGetProperty("prompt_cache_miss_tokens", out _) && Count(usage, "prompt_cache_miss_tokens") != input - cached ||
                    Count(usage, "total_tokens") != input + output) throw new JsonException();
                break;
            default:
                throw new JsonException();
        }
        if (input == 0 || cached > input || hidden > output) throw new JsonException();
        return new(input, cached, output, output - hidden);
    }
}

// A review covers just one continuous pricing window. Never infer a price after a window closes.
internal static class DeepSeekPricing
{
    internal static bool Supports(string? model) =>
        model is "deepseek-flash" or "deepseek-v4-flash" or "deepseek-v4-flash-vision-exp" or "deepseek-v4-pro";

    internal static bool Accepts(DirectApproval review, DateTimeOffset now)
    {
        // Deployment loading only accepts published models. In-process transports can use a flat test tariff.
        if (!Supports(review.Model)) return !review.Model.StartsWith("deepseek-", StringComparison.OrdinalIgnoreCase);
        var utc = now.UtcDateTime;
        int day = utc.Month * 100 + utc.Day;
        // Weekend rates apply even on a scheduled make-up workday.
        bool holiday;
        switch (utc.Year)
        {
            case 2026:
                holiday = day is <= 103 or >= 215 and <= 223 or >= 404 and <= 406 or >= 501 and <= 505
                    or >= 619 and <= 621 or >= 925 and <= 927 or >= 1001 and <= 1007;
                break;
            case 2027:
                holiday = day is <= 103 or >= 205 and <= 213 or >= 403 and <= 405 or >= 501 and <= 505
                    or 609 or 915 or >= 1001 and <= 1007;
                break;
            default:
                return false;
        }
        bool weekday = utc.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && !holiday;
        int boundary = weekday ? utc.Hour switch { < 1 => 1, < 4 => 4, < 6 => 6, < 10 => 10, _ => 24 } : 24;
        if (review.ValidUntil.UtcDateTime > utc.Date.AddHours(boundary)) return false;
        decimal factor = boundary is 4 or 10 ? 2 : 1;
        var (input, cached, output) = review.Model == "deepseek-v4-pro"
            ? (.66m, .022m, 1.98m) : (.15m, .003m, .6m);
        return review.PromptPerMillion == input * factor && review.CachedPerMillion == cached * factor &&
            review.CompletionPerMillion == output * factor;
    }
}
