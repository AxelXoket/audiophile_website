using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Catalog.Contracts;
using Catalog.Intelligence;
using Npgsql;
using Xunit;
using static Catalog.Tests.DatabaseFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private const string EnableProviders = """
        UPDATE billing.policy SET daily=10000, monthly=20000,
            research_providers=ARRAY['openrouter','claude','openai','gemini','deepseek'];
        """;

    private static async Task<Guid?> Choose(HttpClient client, string csrf, string key, string? route,
        int status = 202, bool chat = false, bool rules = false)
    {
        using var message = new HttpRequestMessage(HttpMethod.Post, chat ? "assistant/messages" : "research")
        {
            Content = JsonContent.Create(new { question = JobQuestion, provider = route, variantIds = new[] { FeedFixture.Id },
                preferences = rules ? new[] { new { field = "form", importance = "prefer", value = "over-ear" } } : null })
        };
        message.Headers.Add("X-CSRF-Token", csrf);
        message.Headers.Add("Idempotency-Key", key);
        using var response = await client.SendAsync(message, Cancel);
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        if (status >= 400)
        {
            Assert.Null(response.Headers.Location);
            Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
            return null;
        }
        return (Guid)(await response.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["id"]!;
    }

    private async Task<string> ProviderCatalog(bool allowTransfer = true)
    {
        var db = await Published();
        await using var feeds = new RefreshDb(fixture, db);
        var mask = FeedRights | Usage.Summarize | Usage.Transfer;
        await feeds.Register("maker", true, rights: allowTransfer ? mask : mask & ~Usage.Transfer);
        await feeds.Register("shop", false, rights: mask);
        await feeds.Import("maker", FeedFixture.List(FeedTime, null));
        await feeds.Import("shop", FeedFixture.List(FeedTime));
        return db;
    }

    [Fact]
    public async Task SelectedResearchTravelsThroughOneWorkerAndOneReservation()
    {
        var db = await ProviderCatalog();
        await using var admin = await fixture.Connect(db);
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        string csrf = (await SignIn(host, client, "601")).Token;
        await Choose(client, csrf, JobKey, "gemini", 403);
        await Execute(admin, ActivateResearch);
        await Choose(client, csrf, JobKey, "gemini", 409);
        Assert.Null((await Request(client, HttpMethod.Get, "research", 200))!["allowance"]!["providers"]);
        await Execute(admin, EnableProviders);
        await Choose(client, csrf, JobKey, "invalid", 422);
        await Choose(client, csrf, JobKey, null, 422);
        await Choose(client, csrf, JobKey, "openai", 422, chat:true);
        await Choose(client, csrf, JobKey, "openai", 422, rules:true);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        var options = (await Request(client, HttpMethod.Get, "research", 200))!["allowance"]!["providers"]!.AsArray();
        Assert.Equal(new[] { "claude", "deepseek", "gemini", "openai", "openrouter" }, options.Select(v => (string)v!));
        await using var data = NpgsqlDataSource.Create(fixture.Connection(db, "test_intelligence"));
        var local = new ResearchWorker(data, new LocalResearch());
        long count = 0;
        foreach (string name in options.Select(n => (string)n!))
        {
            string key = JobKey + name;
            var id = (await Choose(client, csrf, key, name))!.Value;
            Assert.Equal(id, await Choose(client, csrf, key, name, 200));
            await Choose(client, csrf, key, name == "openai" ? "gemini" : "openai", 409);
            Assert.Equal(++count, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
            Assert.Equal("idle", await local.RunOnce(Cancel));
            var wire = new ProviderTests.Wire(name, "ok");
            var stub = new RouterStub("valid", null);
            IResearchProvider provider = name == "openrouter"
                ? TestRouter(stub)
                : new DirectProvider(ProviderTests.Review(name), ProviderTests.Token, TimeProvider.System, wire);
            using var active = (IDisposable)provider;
            var worker = new ResearchWorker(data, provider);
            Assert.Equal("processed", await worker.RunOnce(Cancel));
            Assert.Equal("idle", await worker.RunOnce(Cancel));
            var result = await State(client, id, "Completed", "Settled");
            Assert.Equal(name == "openrouter" ? 12L : 11L, (long)result["cost"]!["spentMicros"]!);
            Assert.Equal(FeedFixture.Id, (string?)Assert.Single(result["report"]!["choices"]!.AsArray())!["variantId"]);
            string refreshKey = JobKey + "-refresh-" + name;
            var next = await RefreshReport(client, csrf, id, refreshKey);
            Assert.Equal(202, next.Status);
            Assert.Equal((200, next.Id), await RefreshReport(client, csrf, id, refreshKey));
            Assert.Equal("processed", await worker.RunOnce(Cancel));
            await State(client, next.Id!.Value, "Completed", "Settled");
            Assert.Equal(++count, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
            Assert.Equal(2, stub.Calls + wire.Calls);
            await Execute(admin, "UPDATE billing.policy SET research_providers='{}'");
            Assert.Equal(409, (await RefreshReport(client, csrf, id, refreshKey + "-retired")).Status);
            Assert.Equal((200, next.Id), await RefreshReport(client, csrf, id, refreshKey));
            Assert.Equal(id, await Choose(client, csrf, key, name, 200));
            Assert.Equal(count, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
            await Execute(admin, EnableProviders);
            TestContext.Current.TestOutputHelper!.WriteLine($"provider={name} created=202 replay=200 conflict=409 refresh=202 calls=2");
        }
        Assert.Equal(0L, await Scalar(admin, """
            SELECT count(*) FROM research.job
            WHERE provider IS DISTINCT FROM intent->>'provider' OR intent::text LIKE '%private%'
            """));
    }

    [Fact]
    public async Task RevocationAndLostReceiptsCannotSwitchProviders()
    {
        var db = await ProviderCatalog();
        await using var admin = await fixture.Connect(db);
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        string csrf = (await SignIn(host, client, "602")).Token;
        await Execute(admin, ActivateResearch + EnableProviders);
        await using var data = NpgsqlDataSource.Create(fixture.Connection(db, "test_intelligence"));
        var wire = new ProviderTests.Wire("openai", "ok");
        using var first = new DirectProvider(ProviderTests.Review("openai"), ProviderTests.Token, TimeProvider.System, wire);
        var chosen = new ResearchWorker(data, first);
        var id = (await Choose(client, csrf, JobKey, "openai"))!.Value;
        var job = await chosen.Claim(Cancel);
        Assert.NotNull(job);
        var other = (await Choose(client, csrf, JobKey + "other", "claude"))!.Value;
        await Execute(admin, "UPDATE billing.policy SET research_providers=ARRAY['claude']");
        Assert.Equal("stale", await chosen.Execute(job, Cancel));
        Assert.Equal(0, wire.Calls);
        await State(client, id, "Cancelled", "Released");
        await State(client, other, "Queued", "Reserved");
        Assert.Equal(id, await Choose(client, csrf, JobKey, "openai", 200));
        await Choose(client, csrf, JobKey + "disabled", "openai", 409);
        await Execute(admin, EnableProviders);
        await Request(client, HttpMethod.Delete, $"research/{other}", 204, csrf);
        foreach (string route in ProviderTests.Routes)
        {
            var lost = new ProviderTests.Wire(route, "disconnect");
            using var provider = new DirectProvider(ProviderTests.Review(route), ProviderTests.Token, TimeProvider.System, lost);
            var worker = new ResearchWorker(data, provider);
            var pending = (await Choose(client, csrf, JobKey + route, route))!.Value;
            Assert.Equal("processed", await worker.RunOnce(Cancel));
            Assert.Equal(pending, await Choose(client, csrf, JobKey + route, route, 200));
            Assert.Equal("idle", await worker.RunOnce(Cancel));
            var state = await State(client, pending, "Interrupted", "ReconciliationRequired");
            Assert.Null(state["report"]);
            Assert.Equal(1, lost.Calls);
        }
        await Execute(admin, "DELETE FROM billing.policy");
        await Choose(client, csrf, JobKey + "deleted", "openai", 409);
        Assert.Equal(4L, await Scalar(admin, "SELECT count(*) FROM billing.unresolved"));
        Assert.Equal(6L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
    }

    [Fact]
    public async Task RemovingTheOnlyPolicyRejectsAnExplicitFirstSelection()
    {
        var db = await ProviderCatalog();
        await using var admin = await fixture.Connect(db);
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        string csrf = (await SignIn(host, client, "604")).Token;
        await Execute(admin, ActivateResearch + EnableProviders);
        var library = await Request(client, HttpMethod.Get, "research", 200);
        Assert.Contains("claude", library!["allowance"]!["providers"]!.AsArray().Select(p => (string)p!));
        await Execute(admin, "DELETE FROM billing.policy");
        using var fallback = await SubmitJob(client, csrf);
        Assert.Equal(503, (int)fallback.StatusCode);
        await Choose(client, csrf, JobKey, "claude", 409);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM research.job"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        await Execute(admin, ActivateResearch + EnableProviders);
        await Choose(client, csrf, JobKey, "gemini");
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
    }

    [Fact]
    public async Task EveryDirectProviderNeedsTransferPermission()
    {
        var db = await ProviderCatalog(false);
        await using var admin = await fixture.Connect(db);
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        string csrf = (await SignIn(host, client, "603")).Token;
        await Execute(admin, ActivateResearch + EnableProviders);
        await using var data = NpgsqlDataSource.Create(fixture.Connection(db, "test_intelligence"));
        foreach (string route in ProviderTests.Routes)
        {
            var wire = new ProviderTests.Wire(route, "ok");
            using var provider = new DirectProvider(ProviderTests.Review(route), ProviderTests.Token, TimeProvider.System, wire);
            var id = (await Choose(client, csrf, JobKey + route, route))!.Value;
            Assert.Equal("processed", await new ResearchWorker(data, provider).RunOnce(Cancel));
            await State(client, id, "Failed", "Released");
            Assert.Equal(0, wire.Calls);
        }
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM billing.reservation WHERE dispatched_at IS NOT NULL"));
    }

    private OpenRouterProvider TestRouter(RouterStub stub) =>
        new OpenRouterProvider(new("eu", "sample/model", "fixture/region", "Fixture", true, true, true,
            100, Now.AddHours(1), new("sample/model", ["fixture/region"], "europe", true,
                Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData("fixture-token"u8)),
                100, 4200, .02m, .125m)), "fixture-token", TimeProvider.System, stub);

    [Theory]
    [InlineData("local", "openrouter")]
    [InlineData("openrouter", "local")]
    public async Task DefaultChangesRequireANewResearchChoice(string original, string changed)
    {
        var db = await ProviderCatalog();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        var auth = await SignIn(host, client, "981");
        await using var admin = await fixture.Connect(db);
        await Execute(admin, ActivateResearch);
        await Execute(admin, $"UPDATE billing.policy SET provider='{original}'");
        using var started = await SubmitJob(client, auth.Token, ids: [FeedFixture.Id]);
        Assert.Equal(202, (int)started.StatusCode);
        var source = (Guid)(await started.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["id"]!;
        await using var data = NpgsqlDataSource.Create(fixture.Connection(db, "test_intelligence"));
        var stub = new RouterStub("valid", null);
        using var router = TestRouter(stub);
        var worker = new ResearchWorker(data, original == "openrouter" ? router : new LocalResearch());
        Assert.Equal("processed", await worker.RunOnce(Cancel));
        Assert.Equal(original == "local" ? 0 : 1, stub.Calls);
        await State(client, source, "Completed", "Settled");
        Assert.Equal(original, await Scalar(admin, $"SELECT provider FROM research.job WHERE id='{source}'"));
        Assert.Equal(false, await Scalar(admin, $"SELECT intent ? 'provider' FROM research.job WHERE id='{source}'"));
        const string key = JobKey + "-implicit";
        await Execute(admin, $"UPDATE billing.policy SET provider='{changed}'");
        for (int i = 0; i < 2; i++)
            Assert.Equal(409, (await RefreshReport(client, auth.Token, source, key)).Status);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM research.job"));
        await Execute(admin, $"UPDATE billing.policy SET provider='{original}'");
        var next = await RefreshReport(client, auth.Token, source, key);
        Assert.Equal(202, next.Status);
        Assert.Equal(original, await Scalar(admin, $"SELECT provider FROM research.job WHERE id='{next.Id}'"));
        await Execute(admin, $"UPDATE billing.policy SET provider='{changed}'");
        Assert.Equal((200, next.Id), await RefreshReport(client, auth.Token, source, key));
        Assert.Equal(2L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
    }

    [Theory]
    [InlineData("assistant-price")]
    [InlineData("research-price")]
    [InlineData("default-route")]
    [InlineData("private-route")]
    [InlineData("named-price")]
    [InlineData("policy-gone")]
    [InlineData("assistant-gone")]
    public async Task ConfirmedReservationsCheckTheCurrentTermsBeforeCharging(string change)
    {
        var db = await Published();
        await using var admin = await fixture.Connect(db);
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        var auth = await SignIn(host, client, "983");
        await Execute(admin, ActivateResearch + EnableProviders);
        var terms = (await Request(client, HttpMethod.Get, "research", 200))!["allowance"]!;
        Assert.Equal("local", (string?)terms["defaultProvider"]);
        Assert.Equal(20L, (long)terms["assistantCeilingMicros"]!);
        Assert.Equal(100L, (long)terms["researchCeilingMicros"]!);

        bool chat = change is "assistant-price" or "assistant-gone";
        bool named = change == "named-price";
        string route = named ? "gemini" : (string)terms["defaultProvider"]!;
        long price = (long)terms[chat ? "assistantCeilingMicros" : "researchCeilingMicros"]!;
        async Task<Guid?> Send(string processor, long limit, int expected)
        {
            var body = new JsonObject
            {
                ["question"] = JobQuestion,
                ["variantIds"] = new JsonArray("s12-pro"),
                ["confirmation"] = new JsonObject { ["route"] = processor, ["ceilingMicros"] = limit }
            };
            if (named) body["provider"] = route;
            if (change == "private-route")
                body["preferences"] = new JsonArray(new JsonObject {
                    ["field"] = "form", ["importance"] = "must", ["value"] = "over-ear" });
            using var message = new HttpRequestMessage(HttpMethod.Post, chat ? "assistant/messages" : "research")
                { Content = JsonContent.Create(body) };
            message.Headers.Add("X-CSRF-Token", auth.Token);
            message.Headers.Add("Idempotency-Key", JobKey);
            using var response = await client.SendAsync(message, Cancel);
            Assert.Equal(expected, (int)response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            if (expected >= 400)
            {
                Assert.Null(response.Headers.Location);
                Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
                return null;
            }
            return (Guid)(await response.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["id"]!;
        }

        await Send(route, 0, 422);
        await Send(route, 9007199254740992, 422);
        await Send("arbitrary", price, 422);
        await Send(route, 9007199254740991, 409);
        string update = change switch
        {
            "assistant-price" => "UPDATE billing.policy SET assistant=21",
            "default-route" or "private-route" => "UPDATE billing.policy SET provider='openrouter'",
            "policy-gone" or "assistant-gone" => "DELETE FROM billing.policy",
            _ => "UPDATE billing.policy SET research=101"
        };
        await Execute(admin, update);
        await Send(route, price, 409);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM research.job"));
        if (change is "policy-gone" or "assistant-gone") await Execute(admin, ActivateResearch + EnableProviders);
        else await Execute(admin, "UPDATE billing.policy SET provider='local', research=100, assistant=20");
        var id = await Send(route, price, 202);
        Assert.NotNull(id);
        Assert.Equal(false, await Scalar(admin, $"SELECT intent ? 'confirmation' FROM research.job WHERE id='{id}'"));
        await Execute(admin, update);
        Assert.Equal(id, await Send(route, price, 200));
        await Send(route, price + 1, 409);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        Assert.Equal(price, await Scalar(admin, $"SELECT ceiling FROM billing.reservation WHERE job_id='{id}'"));
        Assert.Equal(route, await Scalar(admin, $"SELECT provider FROM research.job WHERE id='{id}'"));
        TestContext.Current.TestOutputHelper!.WriteLine($"terms={change} conflict=409 before=0 accepted=202 replay=200 count=1");
    }

    [Fact]
    public async Task RejectedPrivateRefreshIsDistinctFromAnUncertainReceipt()
    {
        var db = await Published();
        await using var admin = await fixture.Connect(db);
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        var auth = await SignIn(host, client, "980");
        await Execute(admin, ActivateResearch);
        var source = await Advice(client, auth.Token, new("Compare", Preferences:[new("form","prefer","in-ear")]));
        Assert.NotNull(await AdviceResult(db, client, source));
        await Execute(admin, "UPDATE billing.policy SET provider='openrouter'");
        using var message = new HttpRequestMessage(HttpMethod.Post, $"research/{source}/refresh")
        {
            Content = JsonContent.Create(new { ceilingMicros = 100 })
        };
        message.Headers.Add("Idempotency-Key", JobKey + "-denied");
        message.Headers.Add("X-CSRF-Token", auth.Token);
        using var response = await client.SendAsync(message, Cancel);
        Assert.Equal(503, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Null(response.Headers.Location);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<JsonObject>(Cancel);
        Assert.Equal(503, (int)problem!["status"]!);
        Assert.Equal("/problems/reservation-declined", (string?)problem["type"]);
        Assert.True(response.Headers.CacheControl?.Private);
        Assert.False(response.Headers.CacheControl?.Public);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM research.job"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM research.job WHERE provider='openrouter'"));
        await Execute(admin, "UPDATE billing.policy SET provider='local'");
        var next = await RefreshReport(client, auth.Token, source, JobKey + "-fresh");
        Assert.Equal(202, next.Status);
        Assert.NotNull(next.Id);
        var replay = await RefreshReport(client, auth.Token, source, JobKey + "-fresh");
        Assert.Equal(200, replay.Status);
        Assert.Equal(next.Id, replay.Id);
        Assert.Equal(2L, await Scalar(admin, "SELECT count(*) FROM billing.reservation"));
    }
}
