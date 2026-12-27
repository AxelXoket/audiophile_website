using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;
using Xunit;
using static Catalog.Tests.DatabaseFixture;
using static Catalog.Publication.PostgresPublisher;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private static readonly (HttpMethod Verb, string Path)[] PaidRoutes =
    [
        (HttpMethod.Post, "assistant/messages"), (HttpMethod.Post, "research"),
        (HttpMethod.Get, "research"), (HttpMethod.Post, "research/1/refresh"),
        (HttpMethod.Get, "research/1"), (HttpMethod.Get, "research/1/events"),
        (HttpMethod.Delete, "research/1"), (HttpMethod.Post, "watchlist")
    ];

    private static async Task<JsonNode?> Request(HttpClient client, HttpMethod method, string path, int status,
        string? csrf = null)
    {
        using var request = new HttpRequestMessage(method, path);
        if (csrf != null) request.Headers.Add("X-CSRF-Token", csrf);
        using var response = await client.SendAsync(request, Cancel);
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        if (status >= 400)
        {
            Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
            return null;
        }
        return status == 204 ? null : await response.Content.ReadFromJsonAsync<JsonNode>(Cancel);
    }

    private static async Task<(string Token, string Cookie)> SignIn(AccountHost host, HttpClient client, string subject)
    {
        using var response = await host.Login(client, subject);
        Assert.Equal(302, (int)response.StatusCode);
        ResponseTests.Headers(response);
        Assert.Equal("/api/v1/me", response.Headers.Location?.OriginalString);
        var cookie = Assert.Single(response.Headers.GetValues("Set-Cookie"),
            v => v.StartsWith("__Host-session=", StringComparison.Ordinal));
        foreach (var flag in new[] { "secure", "httponly", "samesite=lax", "path=/" })
            Assert.Contains(flag, cookie, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("domain=", cookie, StringComparison.OrdinalIgnoreCase);
        var me = await Request(client, HttpMethod.Get, "me", 200);
        Assert.Equal("free", (string?)me!["plan"]);
        return ((string)me["csrfToken"]!, cookie.Split(';')[0]);
    }

    [Theory]
    [InlineData("state")]
    [InlineData("nonce")]
    [InlineData("audience")]
    [InlineData("expired")]
    [InlineData("issuer")]
    [InlineData("signature")]
    public async Task RejectsInvalidLogin(string fault)
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        using var result = await host.Login(client, "101", fault);
        Assert.Equal(401, (int)result.StatusCode);
        await Request(client, HttpMethod.Get, "me", 401);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        client.DefaultRequestHeaders.Host = "invalid.example";
        await Request(client, HttpMethod.Get, "/auth/google", 400);
    }

    [Fact]
    public async Task PrivateCatalogSurvivesRestart()
    {
        var db = await Published();
        var connection = fixture.Connection(db, "test_account");
        await using (var host = new AccountHost(connection))
        {
            using var a = await host.Client();
            using var b = await host.Client();
            await Request(a, HttpMethod.Get, "collection", 401);
            await Request(a, HttpMethod.Put, "collection/he1000se", 401);
            var first = await SignIn(host, a, "101");
            var second = await SignIn(host, b, "102");
            await Request(a, HttpMethod.Put, "collection/he1000se", 403);
            await Request(a, HttpMethod.Put, "collection/he1000se", 403, second.Token);
            await Request(a, HttpMethod.Put, "collection/missing", 404, first.Token);
            await Request(a, HttpMethod.Put, "collection/he1000se?accountId=102", 204, first.Token);
            await Request(b, HttpMethod.Delete, "collection/he1000se", 204, second.Token);
            Assert.Empty((await Request(b, HttpMethod.Get, "collection", 200))!.AsArray());
            await Request(b, HttpMethod.Put, "collection/s12-pro", 204, second.Token);
            var row = Assert.Single((await Request(a, HttpMethod.Get, "collection", 200))!.AsArray());
            Assert.Equal("he1000se", (string?)row!["variantId"]);
            Assert.True((bool)row["available"]!);
            await Request(a, HttpMethod.Post, "logout", 204, first.Token);
            using var replay = await host.Client();
            replay.DefaultRequestHeaders.Add("Cookie", first.Cookie);
            await Request(replay, HttpMethod.Get, "me", 401);
        }
        await using var next = new AccountHost(connection);
        using var again = await next.Client();
        var auth = await SignIn(next, again, "101");
        await using var writer = await fixture.Connect(db, "test_projection");
        Assert.True(await PublishAsync(writer, Seed with
        {
            PublicationVersion = Seed.PublicationVersion + 1,
            Variants = [.. Seed.Variants.Where(v => v.Id != "he1000se")], Listings = [], History = []
        }, Cancel));
        var item = Assert.Single((await Request(again, HttpMethod.Get, "collection", 200))!.AsArray());
        Assert.Equal("he1000se", (string?)item!["variantId"]);
        Assert.False((bool)item["available"]!);
        await Request(again, HttpMethod.Delete, "collection/he1000se", 204, auth.Token);
        Assert.Empty((await Request(again, HttpMethod.Get, "collection", 200))!.AsArray());
    }

    [Fact]
    public async Task PremiumComesFromDatabase()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        foreach (var (verb, path) in PaidRoutes) await Request(client, verb, path, 401);
        var auth = await SignIn(host, client, "103");
        client.DefaultRequestHeaders.Add("X-Plan", "premium");
        foreach (var (verb, path) in PaidRoutes) await Request(client, verb, path, 403, auth.Token);
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "UPDATE accounts.member SET premium_until = now() + interval '1 hour'");
        Assert.Equal("premium", (string?)(await Request(client, HttpMethod.Get, "me", 200))!["plan"]);
        await Request(client, HttpMethod.Put, "collection/s12-pro", 204, auth.Token);
        foreach (var (verb, path) in PaidRoutes)
            await Request(client, verb, path, path == "watchlist" ? 415 : 503, auth.Token);
        await Execute(admin, "UPDATE accounts.member SET premium_until = now()");
        foreach (var (verb, path) in PaidRoutes) await Request(client, verb, path, 403, auth.Token);
        Assert.Single((await Request(client, HttpMethod.Get, "collection", 200))!.AsArray());
        await Execute(admin, "UPDATE accounts.session SET expires_at = now()");
        await Request(client, HttpMethod.Get, "collection", 401);
        await Request(client, HttpMethod.Delete, "me", 401, auth.Token);
    }

    [Fact]
    public async Task LocalIdentityProviderOnlySharesPublicKey()
    {
        var db = await fixture.CreateDatabase();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        var key = Assert.IsType<RsaSecurityKey>(host.VerificationKey);
        Assert.Equal(PrivateKeyStatus.DoesNotExist, key.PrivateKeyStatus);
        Assert.True(key.KeySize >= 2048);
    }

    [Fact]
    public async Task ConcurrentSignInAndErasure()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 2);
        using var a = await host.Client();
        using var b = await host.Client();
        var logins = await Task.WhenAll(SignIn(host, a, "104"), SignIn(host, b, "104"));
        await Task.WhenAll(Request(a, HttpMethod.Put, "collection/he1000se", 204, logins[0].Token),
            Request(b, HttpMethod.Put, "collection/he1000se", 204, logins[1].Token));
        await using var admin = await fixture.Connect(db);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.collection"));
        await Request(a, HttpMethod.Delete, "me", 403);
        await Request(a, HttpMethod.Delete, "me", 204, logins[0].Token);
        foreach (var table in new[] { "member", "collection", "session" })
            Assert.Equal(0L, await Scalar(admin, $"SELECT count(*) FROM accounts.{table}"));
        await SignIn(host, a, "104");
        Assert.Empty((await Request(a, HttpMethod.Get, "collection", 200))!.AsArray());
        await Request(b, HttpMethod.Get, "collection", 401);
    }

    [Fact]
    public async Task SessionStopsWhenRowSecurityIsDisabled()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        var login = await SignIn(host, client, "106");
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "ALTER TABLE accounts.collection DISABLE ROW LEVEL SECURITY");
        await Request(client, HttpMethod.Get, "collection", 401);
        await Request(client, HttpMethod.Put, "collection/he1000se", 401, login.Token);
    }

    [Fact]
    public async Task CallbackIsBoundToOneBrowserAndOneLogin()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var browser = await host.Client();
        using var other = await host.Client();
        using var result = await host.Login(browser, "107");
        Assert.Equal(302, (int)result.StatusCode);
        var callback = result.RequestMessage!.RequestUri!.PathAndQuery;
        await Request(other, HttpMethod.Get, callback, 401);
        await Request(browser, HttpMethod.Get, callback, 401);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
    }

    [Fact]
    public async Task ClosingExpiredSessionDoesNotEraseAccount()
    {
        var db = await Published();
        await using var admin = await fixture.Connect(db);
        await using var transaction = await admin.BeginTransactionAsync(Cancel);
        await Execute(admin, "SELECT accounts.sign_in(sha256('s'), sha256('t'))");
        Assert.Equal(false, await Scalar(admin, "SELECT accounts.enter_session(sha256('t'))"));
        await Execute(admin, "UPDATE accounts.session SET expires_at = now()");
        Assert.Equal(false, await Scalar(admin, "SELECT accounts.erase_member(sha256('t'))"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConcurrentCloseHasOneWinner(bool erase)
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 2);
        using var client = await host.Client();
        var login = await SignIn(host, client, "111");
        client.DefaultRequestHeaders.Add("X-CSRF-Token", login.Token);
        async Task<int> Close()
        {
            using var response = erase
                ? await client.DeleteAsync("me", Cancel)
                : await client.PostAsync("logout", null, Cancel);
            return (int)response.StatusCode;
        }
        var results = await Task.WhenAll(Close(), Close());
        Assert.Equal(new[] { 204, 401 }, results.Order());
    }

    [Fact]
    public async Task SecondCloseWaitsForCommittedRevocation()
    {
        var db = await Published();
        await using var monitor = await fixture.Connect(db);
        await using var first = await fixture.Connect(db, "test_account");
        await using var second = await fixture.Connect(db, "test_account");
        await Execute(monitor, "SELECT accounts.sign_in(sha256('s'), sha256('t'))");
        const string enter = "SELECT accounts.enter_session(sha256('t'), true)";
        await using var transaction = await first.BeginTransactionAsync(Cancel);
        Assert.Equal(false, await Scalar(first, enter));
        var waiting = Scalar(second, enter);
        await WaitForBlock(monitor, first, second);
        Assert.Equal(true, await Scalar(first, "SELECT accounts.sign_out(sha256('t'))"));
        await transaction.CommitAsync(Cancel);
        Assert.Equal(DBNull.Value, await waiting);
    }

    [Fact]
    public async Task NoLoginWhenRowSecurityIsBypassed()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db));
        using var client = await host.Client();
        using var result = await host.Login(client, "105");
        Assert.Equal(503, (int)result.StatusCode);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
    }

    // Gives every request the address of a visitor that no test can really have.
    private sealed class Visitor(IPAddress address) : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use(async (http, following) => { http.Connection.RemoteIpAddress = address; await following(); });
            next(app);
        };
    }

    // An account service with the challenge keys, the trusted edge and the risk networks of a case. The account of
    // the listener is there already.
    private async Task<(LocalAccess Provider, AccountHost Host, string Db)> Unchallenged(string? site = null,
        string? secret = null, IPAddress? edge = null, string? risk = null, IPAddress? visitor = null)
    {
        var db = await Published();
        var provider = new LocalAccess();
        await using (var open = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure))
        {
            using var client = await open.Client();
            await Signup(client, provider);
        }
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "DELETE FROM accounts.throttle");
        return (provider, new AccountHost(fixture.Connection(db, "test_account"), configure: services =>
        {
            provider.Configure(services);
            services.AddSingleton(new AccessOptions(Convert.FromBase64String(provider.IndexKey), "test", "test@example.invalid",
                site, secret, risk == null ? [] : [System.Net.IPNetwork.Parse(risk)], edge, true));
            if (visitor != null) services.AddTransient<IStartupFilter>(_ => new Visitor(visitor));
        }), db);
    }

    private static async Task<int> SignInStatus(HttpClient client)
    {
        await RefreshToken(client);
        using var answer = await client.PostAsJsonAsync("/auth/login", new { identifier = "listener", password = Pass }, Cancel);
        if ((int)answer.StatusCode == 429) Assert.Equal("600", Wait(answer));
        return (int)answer.StatusCode;
    }

    [Fact]
    public async Task WithoutAChallengeTheOwnComputerSignsInUpToTheCounts()
    {
        var (provider, host, db) = await Unchallenged();
        using var mail = provider;
        await using var service = host;
        using var client = await host.Client();
        for (int entered = 1; entered <= 20; entered++) Assert.Equal(204, await SignInStatus(client));
        Assert.Equal(429, await SignInStatus(client));
        // The count of the network holds as well, whatever name is given: sixty attempts and not one more.
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "DELETE FROM accounts.throttle");
        await Execute(admin, $"INSERT INTO accounts.throttle VALUES ('\\x{Convert.ToHexString(host.Access.Index("login/net", "127.0.0.1"))}',59," +
            "now()+interval '10 minutes')");
        foreach (int status in new[] { 204, 429 }) Assert.Equal(status, await SignInStatus(client));
        Assert.Equal(0, provider.Captchas);
    }

    // Everything else keeps failing closed: the first number is the attempt that needs a challenge.
    [Theory]
    [InlineData("forwarded", 1)]
    [InlineData("edge", 4)]
    [InlineData("edge without an address", 1)]
    [InlineData("risk", 1)]
    [InlineData("remote", 4)]
    [InlineData("site key", 4)]
    [InlineData("secret", 4)]
    public async Task AMissingChallengeStaysClosedForEverythingElse(string scenario, int attempt)
    {
        var (provider, host, _) = await Unchallenged(scenario == "site key" ? "test" : null, scenario == "secret" ? "test" : null,
            scenario.StartsWith("edge") ? IPAddress.Loopback : null, scenario == "risk" ? "127.0.0.0/8" : scenario == "remote" ? "10.0.0.0/8" : null,
            scenario == "remote" ? IPAddress.Parse("203.0.113.9") : null);
        using var mail = provider;
        await using var service = host;
        using var client = await host.Client();
        if (scenario == "forwarded") client.DefaultRequestHeaders.Add("X-Forwarded-For", "127.0.0.1");
        if (scenario.StartsWith("edge"))
        {
            if (scenario == "edge") client.DefaultRequestHeaders.Add(WebGateway.AddressHeader, "127.0.0.1");
            client.DefaultRequestHeaders.Add("X-Network-Risk", "clear");
        }
        for (int entered = 1; entered <= attempt; entered++)
            Assert.Equal(entered < attempt ? 204 : 503, await SignInStatus(client));
    }

    [Fact]
    public async Task AMissingChallengeStaysClosedForMessages()
    {
        var (provider, host, _) = await Unchallenged();
        using var mail = provider;
        await using var service = host;
        using var client = await host.Client();
        await RefreshToken(client);
        for (int asked = 1; asked <= 3; asked++)
            using (await Post(client, "/auth/register", Other, asked <= 2 ? 202 : 503)) { }
    }

    [Fact]
    public async Task AccountRolesCannotElevate()
    {
        var db = await Published();
        await using var reader = await fixture.Connect(db, "test_reader");
        await using var account = await fixture.Connect(db, "test_account");
        foreach (var connection in new[] { reader, account })
            foreach (var sql in new[] { "SELECT * FROM accounts.member", "SELECT * FROM accounts.session",
                "UPDATE accounts.member SET premium_until = 'infinity'", "SELECT * FROM projection.variant" })
                await Denied("42501", () => Execute(connection, sql));
        await Denied("42501", () => Execute(reader, "SELECT accounts.enter_session(sha256('x'))"));
        await Denied("42501", () => Execute(account, "SELECT * FROM read_model.catalog"));
    }
}
