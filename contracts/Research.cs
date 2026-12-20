using System.Text.Json;
using System.Text.Json.Serialization;

namespace Catalog.Contracts;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ResearchRequest(string Question, string[]? VariantIds = null,
    string Lang = "en", Destination? Destination = null, decimal? Maximum = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ListeningPreference[]? Preferences = null)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Provider { get; init => field = value ?? throw new JsonException(); }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ReservationConfirmation? Confirmation { get; init => field = value ?? throw new JsonException(); }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReservationConfirmation(string Route, long CeilingMicros);

public static class ResearchRoutes
{
    public static bool Direct(string? name) => name is "openai" or "claude" or "gemini" or "deepseek";
    public static bool External(string? name) => name == "openrouter" || Direct(name);
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ListeningPreference(string Field, string Importance, string? Value = null,
    decimal? MaximumGrams = null);

public sealed record ResearchIntent(string[] VariantIds, string[] Topics, string Lang,
    Destination? Destination, decimal? Maximum,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReviewTopic = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool Deep = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ListeningPreference[]? Preferences = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Provider = null);

public sealed record ResearchTask(Guid Id, long Generation, string Operation, ResearchIntent Intent, long CeilingMicros);
public sealed record CatalogChoice(string VariantId, string Reason);
public sealed record ResearchReport(string Lang, CatalogChoice[] Choices, string[] Gaps);

public static class ResearchJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        AllowDuplicateProperties = false, PropertyNameCaseInsensitive = false,
        NumberHandling = JsonNumberHandling.Strict, MaxDepth = 12
    };
}
