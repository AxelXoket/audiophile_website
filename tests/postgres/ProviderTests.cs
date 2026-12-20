using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Catalog.Contracts;
using Catalog.Intelligence;
using Xunit;

namespace Catalog.Tests;

public sealed class ProviderTests
{
    internal const string Token = "fixture-key";
    internal static readonly string[] Routes = ["claude", "deepseek", "gemini", "openai"];
    internal static readonly string Fingerprint = Convert.ToHexStringLower(SHA256.HashData("fixture-key"u8));

    internal static DirectApproval Review(string name) => new(name, name switch
    {
        "openai" => "https://us.api.openai.com/v1/responses",
        "claude" => "https://api.anthropic.com/v1/messages",
        "gemini" => "https://generativelanguage.googleapis.com/v1beta/models/model-1:generateContent",
        "deepseek" => "https://api.deepseek.com/chat/completions",
        _ => throw new ArgumentException()
    }, "us", "model-1", "version-1", "us", Fingerprint, DateTimeOffset.UtcNow.AddHours(1),
        true, true, true, true, 100, 100, 4200, 0.02m, 0.01m, 0.125m);

    internal sealed class Wire(string name, string scenario, string modelName = "model-1", Action? onSend = null) : HttpMessageHandler
    {
        public int Calls { get; private set; }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            if (name == "openrouter") return new HttpResponseMessage(HttpStatusCode.BadRequest);
            Assert.Equal(HttpMethod.Post, request.Method);
            Assert.Equal(Review(name).Endpoint, request.RequestUri!.AbsoluteUri);
            Assert.Equal("application/json", request.Content!.Headers.ContentType!.MediaType);
            var payload = await request.Content.ReadAsStringAsync(ct);
            var body = JsonNode.Parse(payload)!.AsObject();
            foreach (string hidden in new[] { "private", Token, "secret", "EUR", "variantIds", "destination", "budget" })
                Assert.DoesNotContain(hidden, payload);
            if (name != "gemini") Assert.Equal(modelName, (string?)body["model"]);
            if (name is "openai" or "deepseek") Assert.Equal("Bearer " + Token, request.Headers.Authorization?.ToString());
            else
            {
                Assert.Null(request.Headers.Authorization);
                Assert.Equal(Token, Assert.Single(request.Headers.GetValues(name == "claude" ? "x-api-key" : "x-goog-api-key")));
            }
            string? input;
            JsonNode? format;
            switch (name)
            {
                case "openai":
                    Assert.Equal("default", (string?)body["service_tier"]);
                    Assert.False((bool)body["store"]!);
                    Assert.Equal(128, (int)body["max_output_tokens"]!);
                    Assert.True((bool)body["text"]!["format"]!["strict"]!);
                    format = body["text"]!["format"]!["schema"];
                    input = (string?)body["input"];
                    break;
                case "claude":
                    Assert.Equal("2023-06-01", Assert.Single(request.Headers.GetValues("anthropic-version")));
                    Assert.Equal("standard_only", (string?)body["service_tier"]);
                    Assert.Equal("us", (string?)body["inference_geo"]);
                    Assert.Equal(128, (int)body["max_tokens"]!);
                    format = body["output_config"]!["format"]!["schema"];
                    input = (string?)body["messages"]![0]!["content"];
                    break;
                case "gemini":
                    var config = body["generationConfig"]!;
                    Assert.Equal(128, (int)config["maxOutputTokens"]!);
                    Assert.Equal("application/json", (string?)config["responseMimeType"]);
                    format = config["responseJsonSchema"];
                    input = (string?)body["contents"]![0]!["parts"]![0]!["text"];
                    break;
                default:
                    Assert.Equal(128, (int)body["max_tokens"]!);
                    Assert.Equal("disabled", (string?)body["thinking"]!["type"]);
                    Assert.Equal("json_object", (string?)body["response_format"]!["type"]);
                    Assert.Contains("JSON", (string)body["messages"]![0]!["content"]!);
                    format = null;
                    input = (string?)body["messages"]![1]!["content"];
                    break;
            }
            if (name != "deepseek")
            {
                Assert.False((bool)format!["additionalProperties"]!);
                Assert.Equal("integer", (string?)format["properties"]!["slots"]!["items"]!["type"]);
            }
            Assert.Equal("""[{"slot":0,"form":"over-ear"}]""", input);
            Assert.False(body.ContainsKey("tools"));
            if (scenario == "disconnect") throw new HttpRequestException();
            var text = scenario switch
            {
                "duplicate" => """{"slots":[0,0]}""",
                "extra" => """{"slots":[0],"note":"secret"}""",
                "missing" => """{"slots":[1]}""",
                "blank" or "empty-zero" => "   ",
                "repeat" => """{"slots":[1],"slots":[0]}""",
                _ => """{"slots":[0]}"""
            };
            string model = scenario == "model" ? "version-2" : "version-1";
            int cache = scenario == "cache" ? 900 : 200;
            int generated = scenario is "zero" or "empty-zero" or "cut-zero" ? 0 : 20;
            int total = scenario == "total" ? 521 : 500 + generated;
            bool cut = scenario is "cut" or "cut-zero";
            object value = name switch
            {
                "openai" => new
                {
                    model, service_tier = "default", status = cut ? "incomplete" : "completed", error = (string?)null,
                    output = new[] { new { type = "message", role = "assistant", status = "completed",
                        content = new[] { new { type = "output_text", text } } } },
                    usage = new { input_tokens = 500, input_tokens_details = new { cached_tokens = cache },
                        output_tokens = generated, total_tokens = total }
                },
                "claude" => new
                {
                    model, type = "message", role = "assistant", stop_reason = cut ? "max_tokens" : "end_turn",
                    content = new[] { new { type = "text", text } },
                    usage = new { service_tier = "standard", inference_geo = "us", speed = "standard",
                        input_tokens = 300, cache_read_input_tokens = cache, output_tokens = generated,
                        cache_creation_input_tokens = scenario is "cache" or "total" ? 1 : 0 }
                },
                "gemini" => new
                {
                    modelVersion = model, candidates = new[] { new { finishReason = cut ? "SAFETY" : "STOP",
                        content = new { role = "model", parts = new[] { new { text } } } } },
                    usageMetadata = new { serviceTier = "standard", promptTokenCount = 500, cachedContentTokenCount = cache,
                        candidatesTokenCount = scenario == "thinking" ? 0 : generated / 2,
                        thoughtsTokenCount = scenario == "thinking" ? generated : generated / 2, totalTokenCount = total }
                },
                _ => new
                {
                    model, choices = new[] { new { finish_reason = cut ? "length" : "stop",
                        message = new { role = "assistant", content = text } } },
                    usage = new { prompt_tokens = 500, prompt_tokens_details = new { cached_tokens = cache },
                        prompt_cache_hit_tokens = 200, prompt_cache_miss_tokens = 300, completion_tokens = generated, total_tokens = total }
                }
            };
            var response = JsonSerializer.SerializeToNode(value)!.AsObject();
            onSend?.Invoke();
            if (scenario is "priority" or "missing-tier")
            {
                var billing = name == "openai" ? response : response[name == "gemini" ? "usageMetadata" : "usage"]!.AsObject();
                string field = name == "gemini" ? "serviceTier" : "service_tier";
                if (scenario == "priority") billing[field] = "priority";
                else billing.Remove(field);
            }
            if (scenario == "global") response["usage"]!["inference_geo"] = "global";
            if (scenario == "fast") response["usage"]!["speed"] = "fast";
            if (scenario == "tools") response["usage"]!["server_tool_use"] = new JsonObject { ["tool_search"] = 1 };
            if (scenario == "unpriced") response.Remove(name == "gemini" ? "usageMetadata" : "usage");
            if (scenario == "large") response["padding"] = new string('x', 66000);
            return new HttpResponseMessage(scenario == "redirect" ? HttpStatusCode.Redirect : HttpStatusCode.OK)
                { Content = JsonContent.Create(response) };
        }
    }

    private static ResearchTask TaskFor(string route) => new(Guid.NewGuid(), 1, "research",
        new(["secret"], ["comfort"], "en", new("DE","TR","EUR"), null, Deep:true, Provider:route), 100);
    private static readonly Variant[] Products = [new("secret", "private", "private", "over-ear")];

    public static TheoryData<string,string> Replies
    {
        get
        {
            var cases = new TheoryData<string,string>();
            foreach (var route in Routes)
                foreach (var scenario in new[] { "ok", "model", "cut", "extra", "missing", "duplicate", "repeat",
                    "blank", "zero", "cut-zero", "empty-zero", "total", "cache", "unpriced", "redirect", "large" })
                    cases.Add(route, scenario);
            foreach (string provider in new[] { "openai", "gemini", "claude" })
            {
                cases.Add(provider, "priority");
                cases.Add(provider, "missing-tier");
            }
            cases.Add("claude", "fast");
            cases.Add("claude", "global");
            cases.Add("deepseek", "tools");
            cases.Add("gemini", "thinking");
            return cases;
        }
    }

    [Theory, MemberData(nameof(Replies))]
    public async Task UsesNativeProtocolAndAccountsForOneResponse(string name, string scenario)
    {
        var wire = new Wire(name, scenario);
        using var client = new DirectProvider(Review(name), Token, TimeProvider.System, wire);
        var ct = TestContext.Current.CancellationToken;
        if (scenario == "large")
            await Assert.ThrowsAsync<HttpRequestException>(() => client.Run(TaskFor(name), Products, ct));
        else
        {
            var result = await client.Run(TaskFor(name), Products, ct);
            bool unknown = scenario is "model" or "unpriced" or "cache" or "total" or "zero" or "cut-zero" or "thinking"
                or "priority" or "missing-tier" or "fast" or "global" or "tools";
            Assert.Equal(unknown ? "Interrupted" : scenario == "ok" ? "Completed" : "Failed", result.Outcome);
            Assert.Equal(unknown ? null : scenario == "empty-zero" ? 8L : 11L, result.SpentMicros);
            if (scenario == "ok") Assert.Equal("secret", Assert.Single(result.Report!.Choices).VariantId);
            else Assert.Null(result.Report);
        }
        Assert.Equal(1, wire.Calls);
    }

    [Theory]
    [InlineData("openai")]
    [InlineData("gemini")]
    [InlineData("deepseek")]
    [InlineData("claude")]
    public async Task ReviewAndIntentAreRequiredBeforeTransport(string route)
    {
        var valid = Review(route);
        var task = TaskFor(route);
        var ct = TestContext.Current.CancellationToken;
        foreach (var approval in new[] {
            valid with { Model = "x/y" }, valid with { ResponseModel = "" }, valid with { KeySha256 = "" },
            valid with { Endpoint = "https://example.invalid" }, valid with { Region = "global" },
            valid with { ZdrOnly = false }, valid with { JsonOutput = false }, valid with { TokenBillingOnly = false },
            valid with { RegionalProcessing = false }, valid with { PromptTokenBound = 4201 }, valid with { PromptTokenBound = 300 },
            valid with { ValidUntil = DateTimeOffset.UtcNow.AddSeconds(30) },
            valid with { CachedPerMillion = 1m }, valid with { CompletionPerMillion = 0m }, valid with { AccountLimitMicros = 99 } })
        {
            var wire = new Wire(route, "ok");
            using var blocked = new DirectProvider(approval, Token, TimeProvider.System, wire);
            Assert.Equal(new ProviderReply("Failed", 0, null), await blocked.Run(task, Products, ct));
            Assert.Equal(0, wire.Calls);
        }
        var unused = new Wire(route, "ok");
        using var client = new DirectProvider(valid, Token, TimeProvider.System, unused);
        foreach (var wrong in new[] { task with { Operation = "assistant" }, task with { CeilingMicros = 99 },
            task with { Intent = task.Intent with { Provider = "local" } },
            task with { Intent = task.Intent with { Preferences = [new("weight", "prefer", null, 200)] } } })
            Assert.Equal(new ProviderReply("Failed", 0, null), await client.Run(wrong, Products, ct));
        Assert.Equal(0, unused.Calls);
    }

    [Theory]
    [InlineData("deepseek", "region")]
    [InlineData("gemini", "region")]
    [InlineData("openai", "small")]
    [InlineData("claude", "small")]
    [InlineData("gemini", "small")]
    [InlineData("deepseek", "small")]
    public async Task CannotReplaceTheAccountRegionOrUnderstateThePrompt(string route, string scenario)
    {
        var wire = new Wire(route, "ok");
        var changed = scenario == "small" ? Review(route) with { PromptTokenBound = 1 } :
            Review(route) with { Region = "eu" };
        using var client = new DirectProvider(changed, Token, TimeProvider.System, wire);
        var response = await client.Run(TaskFor(route), Products, TestContext.Current.CancellationToken);
        Assert.Equal(0, wire.Calls);
        Assert.Equal(new ProviderReply("Failed", 0, null), response);
    }

    private sealed class Clock(DateTimeOffset start) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = start;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private static DirectApproval Flash(DateTimeOffset until, bool peak) => Review("deepseek") with
    {
        Model = "deepseek-flash", ValidUntil = until, MaximumMicros = 2000, AccountLimitMicros = 2000,
        PromptPerMillion = peak ? .30m : .15m, CachedPerMillion = peak ? .006m : .003m,
        CompletionPerMillion = peak ? 1.2m : .6m
    };

    [Theory]
    [InlineData(12, 21, 0, false)]
    [InlineData(12, 21, 1, true)]
    [InlineData(12, 21, 4, false)]
    [InlineData(12, 21, 6, true)]
    [InlineData(12, 21, 10, false)]
    [InlineData(12, 20, 6, false)]
    [InlineData(10, 1, 6, false)]
    public async Task DeepSeekRatesMatchTheUtcWindow(int month, int day, int hour, bool peak)
    {
        var now = new DateTimeOffset(2026, month, day, hour, 0, 0, TimeSpan.Zero);
        var review = Flash(now.AddHours(1), peak);
        var clock = new Clock(now);
        var wire = new Wire("deepseek", "ok", review.Model);
        var task = TaskFor("deepseek") with { CeilingMicros = 2000 };
        using var valid = new DirectProvider(review, Token, clock, wire);
        var result = await valid.Run(task, Products, TestContext.Current.CancellationToken);
        Assert.Equal("Completed", result.Outcome);
        Assert.Equal(peak ? 116L : 58L, result.SpentMicros);
        using var stale = new DirectProvider(Flash(review.ValidUntil, !peak), Token, clock, wire);
        Assert.Equal(new ProviderReply("Failed", 0, null), await stale.Run(task, Products, TestContext.Current.CancellationToken));
        Assert.Equal(1, wire.Calls);
    }

    [Theory]
    [InlineData(1, 1, false)]
    [InlineData(1, 4, true)]
    [InlineData(2, 8, false)]
    [InlineData(2, 15, true)]
    [InlineData(4, 5, false)]
    [InlineData(5, 8, false)]
    [InlineData(6, 9, false)]
    [InlineData(9, 15, false)]
    [InlineData(10, 7, false)]
    [InlineData(10, 8, true)]
    public async Task WeekendAndHolidayPricesFollowTheReviewedCalendar(int month, int day, bool peak)
    {
        var now = new DateTimeOffset(2027, month, day, 1, 0, 0, TimeSpan.Zero);
        var review = Flash(now.AddHours(1), peak);
        var clock = new Clock(now);
        var wire = new Wire("deepseek", "ok", review.Model);
        using var client = new DirectProvider(review, Token, clock, wire);
        var reply = await client.Run(TaskFor("deepseek") with { CeilingMicros = 2000 },
            Products, TestContext.Current.CancellationToken);
        Assert.Equal("Completed", reply.Outcome);
        Assert.Equal(peak ? 116L : 58L, reply.SpentMicros);
        Assert.Equal(1, wire.Calls);
    }

    [Fact]
    public async Task UnreviewedCalendarYearStopsBeforeSending()
    {
        var now = new DateTimeOffset(2028, 2, 1, 1, 0, 0, TimeSpan.Zero);
        var wire = new Wire("deepseek", "ok", "deepseek-flash");
        foreach (bool peak in new[] { false, true })
        {
            var review = Flash(now.AddHours(1), peak);
            using var client = new DirectProvider(review, Token, new Clock(now), wire);
            var reply = await client.Run(TaskFor("deepseek") with { CeilingMicros = 2000 },
                Products, TestContext.Current.CancellationToken);
            Assert.Equal(new ProviderReply("Failed", 0, null), reply);
        }
        Assert.Equal(0, wire.Calls);
    }

    [Fact]
    public async Task DeepSeekCannotPriceAcrossAWindowBoundary()
    {
        var boundary = new DateTimeOffset(2026, 12, 21, 1, 0, 0, TimeSpan.Zero);
        var clock = new Clock(boundary.AddMinutes(-2));
        var review = Flash(boundary, false);
        var wire = new Wire("deepseek", "ok", review.Model, () => clock.Now = boundary);
        var task = TaskFor("deepseek") with { CeilingMicros = 2000 };
        using var over = new DirectProvider(review with { ValidUntil = boundary.AddTicks(1) }, Token, clock, wire);
        Assert.Equal(new ProviderReply("Failed", 0, null), await over.Run(task, Products, TestContext.Current.CancellationToken));
        Assert.Equal(0, wire.Calls);
        using var valid = new DirectProvider(review, Token, clock, wire);
        Assert.Equal(new ProviderReply("Interrupted", null, null), await valid.Run(task, Products, TestContext.Current.CancellationToken));
        Assert.Equal(1, wire.Calls);
    }

    [Fact]
    public async Task ApprovalExpiresAtReplyEvenWhenRatesAreUnchanged()
    {
        var expiry = new DateTimeOffset(2026, 12, 21, 2, 0, 0, TimeSpan.Zero);
        var clock = new Clock(expiry.AddMinutes(-2));
        var review = Flash(expiry, true);
        var wire = new Wire("deepseek", "ok", review.Model, () => clock.Now = expiry);
        var task = TaskFor("deepseek") with { CeilingMicros = 2000 };
        using var client = new DirectProvider(review, Token, clock, wire);
        Assert.Equal(new ProviderReply("Interrupted", null, null), await client.Run(task, Products, TestContext.Current.CancellationToken));
        Assert.Equal(1, wire.Calls);
    }

    [Fact]
    public async Task RouterRequiresRoomForTheActualRequest()
    {
        var wire = new Wire("openrouter", "ok");
        var approval = new RouterApproval("eu", "sample/model", "fixture/region", "Fixture",
            true, true, true, 100, DateTimeOffset.UtcNow.AddHours(1),
            new("sample/model", ["fixture/region"], "europe", true, Fingerprint, 100, 300, .02m, .125m));
        using var router = new OpenRouterProvider(approval, Token, TimeProvider.System, wire);
        Assert.True(router.Approved(100));
        var reply = await router.Run(TaskFor("openrouter"), Products, TestContext.Current.CancellationToken);
        Assert.Equal(0, wire.Calls);
        Assert.Equal(new ProviderReply("Failed", 0, null), reply);
    }

    [Theory]
    [InlineData("openrouter")]
    [InlineData("openai")]
    [InlineData("gemini")]
    [InlineData("deepseek")]
    [InlineData("claude")]
    public void OnlyTheSelectedWorkersSettingsCanEnableItsRoute(string name)
    {
        var clock = new Clock(new DateTimeOffset(2026, 12, 21, 1, 0, 0, TimeSpan.Zero));
        string prefix = "RESEARCH_" + name.ToUpperInvariant();
        string review = name == "openrouter" ? JsonSerializer.Serialize(new RouterApproval("eu", "sample/model",
            "fixture/region", "Fixture", true, true, true, 100, DateTimeOffset.UtcNow.AddHours(1),
            new("sample/model", ["fixture/region"], "europe", true, Fingerprint, 100, 4200, .02m, .125m)),
            ResearchJson.Options) : JsonSerializer.Serialize(name == "deepseek" ? Flash(clock.Now.AddHours(1), true) : Review(name), ResearchJson.Options);
        var config = new Dictionary<string,string> { [prefix + "_KEY"] = Token, [prefix + "_REVIEW"] = review };
        string? Read(string key) => config.GetValueOrDefault(key);
        Assert.Null(ProviderProtocol.Load("unknown", Read));
        Assert.Null(ProviderProtocol.Load(name == "openai" ? "gemini" : "openai", Read));
        using var provider = (IDisposable?)ProviderProtocol.Load(name, Read, name == "deepseek" ? clock : null);
        Assert.Equal(name, Assert.IsAssignableFrom<IResearchProvider>(provider).Route);
        config[prefix + "_KEY"] = "wrong";
        Assert.Null(ProviderProtocol.Load(name, Read, name == "deepseek" ? clock : null));
        config[prefix + "_KEY"] = Token;
        config[prefix + "_REVIEW"] = review.Replace("{", "{\"unexpected\":true,");
        Assert.Null(ProviderProtocol.Load(name, Read, name == "deepseek" ? clock : null));
        config[prefix + "_REVIEW"] = "{}";
        Assert.Null(ProviderProtocol.Load(name, Read, name == "deepseek" ? clock : null));
    }
}
