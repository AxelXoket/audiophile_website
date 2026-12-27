using System.Buffers.Binary;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Xunit;
using static Catalog.Tests.DatabaseFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private sealed class FixedTime : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class LocalAccess : HttpMessageHandler
    {
        internal readonly FixedTime Clock = new();
        private readonly System.Threading.Channels.Channel<string> codes =
            System.Threading.Channels.Channel.CreateUnbounded<string>();
        internal Task<string> ReadCode() => codes.Reader.ReadAsync(Cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(5), Cancel);
        internal readonly System.Collections.Concurrent.ConcurrentQueue<JsonNode> Mails = new();
        internal bool Edge;
        // A service that opens no new account.
        internal bool Closed;
        internal string IndexKey => Convert.ToBase64String(key);
        internal readonly TaskCompletionSource Attempt = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource? Hold;
        // Counts the messages that reached the provider, also the ones it still holds back.
        internal int Held;
        internal int Captchas;
        internal bool Offline;
        internal bool Risk;
        // A service that was given no mail key.
        internal bool Silent;
        internal DirectoryInfo? Ring;
        internal X509Certificate2? Certificate;
        private readonly byte[] key = RandomNumberGenerator.GetBytes(32);

        internal void Configure(IServiceCollection services)
        {
            if (Ring != null)
                services.AddSingleton(DataProtectionProvider.Create(Ring, builder =>
                    builder.SetApplicationName("Audiophile.Accounts").ProtectKeysWithCertificate(Certificate!)
                        .UnprotectKeysWithAnyCertificate(Certificate!)));
            services.AddSingleton<TimeProvider>(Clock);
            services.AddSingleton(new AccessOptions(key, Silent ? null : "test", "test@example.invalid", "test", "test",
                Risk ? [System.Net.IPNetwork.Parse("127.0.0.0/8")] : [], Edge ? IPAddress.Loopback : null, !Closed));
            services.AddHttpClient("access").ConfigurePrimaryHttpMessageHandler(() => this);
        }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (request.RequestUri?.AbsoluteUri == "https://api.resend.com/emails")
            {
                Attempt.TrySetResult();
                Interlocked.Increment(ref Held);
                if (Hold != null) await Hold.Task.WaitAsync(ct);
                if (Offline) return new(HttpStatusCode.ServiceUnavailable);
                var mail = await request.Content!.ReadFromJsonAsync<JsonNode>(ct);
                // The code is the only word of eight capitals or digits, in either language.
                string code = System.Text.RegularExpressions.Regex.Match((string)mail!["text"]!, @"\b[0-9A-Z]{8}\b").Value;
                Assert.Equal(8, code.Length);
                Mails.Enqueue(mail);
                Assert.True(codes.Writer.TryWrite(code));
                return new(HttpStatusCode.OK);
            }
            Assert.Equal("https://challenges.cloudflare.com/turnstile/v0/siteverify", request.RequestUri!.AbsoluteUri);
            Captchas++;
            var response = QueryHelpers.ParseQuery(await request.Content!.ReadAsStringAsync(ct))["response"].ToString();
            return new(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new
                {
                    success = response != "invalid", hostname = response == "host" ? "bad.invalid" : "127.0.0.1",
                    action = response switch { "action" or "action-factor" => "login", "google" or "google-factor" or "google-register" or "google-matrix" => "google",
                        _ => response.StartsWith("forgot") ? "forgot" : "register" },
                    challenge_ts = Clock.Now.AddSeconds(response == "old" ? -300 : 0)
                })
            };
        }
    }

    private const string Pass = "A synthetic test phrase 93!";
    private static object RegistrationBody(string? captcha = null, string confirmation = Pass) =>
        new { username = "Listener", email = "listener@example.invalid", password = Pass, confirmation, captcha, adult = true };

    private static async Task RefreshToken(HttpClient client)
    {
        var body = await client.GetFromJsonAsync<JsonNode>("/auth/session", Cancel);
        client.DefaultRequestHeaders.Remove("X-CSRF-Token");
        client.DefaultRequestHeaders.Add("X-CSRF-Token", (string)body!["csrfToken"]!);
    }

    private static async Task<HttpResponseMessage> Post(HttpClient client, string path, object body, int expected)
    {
        var response = await client.PostAsJsonAsync(path, body, Cancel);
        Assert.Equal(expected, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        return response;
    }

    private static async Task Signup(HttpClient client, LocalAccess provider)
    {
        await RefreshToken(client);
        using var start = await Post(client, "/auth/register", RegistrationBody(), 202);
        using var finish = await Post(client, "/auth/verify-email", new { code = await provider.ReadCode() }, 204);
    }

    [Fact]
    public void AuthenticatorMatchesPublishedTimeVectors()
    {
        var key = Encoding.ASCII.GetBytes("12345678901234567890");
        Assert.Equal("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", Authenticator.Base32(key));
        var now = DateTimeOffset.FromUnixTimeSeconds(59);
        Assert.Equal(1L, Authenticator.Match(key, "287082", now));
        Assert.Equal(1L, Authenticator.Match(key, "287082", now.AddSeconds(30)));
        Assert.Null(Authenticator.Match(key, "287082", now.AddSeconds(31)));
        Assert.Null(Authenticator.Match(key, "28708", now));
    }

    [Fact]
    public async Task ImmediateRetryPreservesTheFirstVerificationCode()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 1, provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        using var first = await Post(client, "/auth/register", RegistrationBody(), 202);
        var proof = new { code = await provider.ReadCode() };
        using var retry = await Post(client, "/auth/register", RegistrationBody(), 202);
        Assert.NotEqual(Receipt(first), Receipt(retry));
        await Post(client, "/auth/verify-email", proof, 204);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
    }

    [Theory]
    [InlineData("LISTENER", "other@example.invalid", "username_taken")]
    [InlineData("other", " Listener@Example.invalid", "email_taken")]
    [InlineData("listener", "listener@example.invalid", "email_taken")]
    public async Task ARegistrationSaysWhatAnotherAccountAlreadyHas(string username, string email, string said)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 1, provider.Configure);
        using var client = await host.Client();
        await Signup(client, provider);
        Later(provider);
        using var guest = await Guest(host);
        using var answer = await Post(guest, "/auth/register", new { username, email, password = Pass, confirmation = Pass, adult = true }, 409);
        Assert.Equal(said, await Said(answer));
        Assert.False(answer.Headers.Contains("Set-Cookie"));
        // Nobody is mailed and nothing is left waiting.
        Assert.Single(provider.Mails);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
    }

    [Fact]
    public async Task ANameThatIsTakenCostsTheAddressNoMessage()
    {
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(await Published(), "test_account"), 1, provider.Configure);
        using var client = await host.Client();
        await Signup(client, provider);
        Later(provider);
        object Named(string username, int asked) => new { username, email = "other@example.invalid", password = Pass,
            confirmation = Pass, captcha = "register-" + asked, adult = true };
        // An address gets four messages in a window. Five tries of a name that is taken leave all of them.
        for (int asked = 1; asked <= 5; asked++) await Post(client, "/auth/register", Named("listener", asked), 409);
        await Post(client, "/auth/register", Named("other", 6), 202);
        await provider.ReadCode();
    }

    [Theory]
    [InlineData("listener", "wrong", "password_wrong")]
    [InlineData("LISTENER@example.invalid", "wrong", "password_wrong")]
    [InlineData("stranger", Pass, "account_not_found")]
    [InlineData("stranger@example.invalid", Pass, "account_not_found")]
    public async Task ASignInSaysWhetherTheAccountOrThePasswordIsWrong(string identifier, string password, string said)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 1, provider.Configure);
        using var client = await host.Client();
        await Signup(client, provider);
        using var answer = await Post(client, "/auth/login", new { identifier, password }, 401);
        Assert.Equal(said, await Said(answer));
        Assert.False(answer.Headers.Contains("Set-Cookie"));
        Assert.Single(provider.Mails);
        // A name without an account counts like any other: sixty attempts of one network and not one more.
        await using var admin = await fixture.Connect(db);
        await using (var count = new NpgsqlCommand("UPDATE accounts.throttle SET hits=59 WHERE bucket=$1 AND hits=1", admin))
        {
            count.Parameters.AddWithValue(host.Access.Index("login/net", "127.0.0.1"));
            Assert.Equal(1, await count.ExecuteNonQueryAsync(Cancel));
        }
        await Post(client, "/auth/login", new { identifier, password, captcha = "action" }, 401);
        using var limited = await Post(client, "/auth/login", new { identifier, password, captcha = "action-factor" }, 429);
        Assert.Equal("600", Wait(limited));
    }

    [Theory]
    [InlineData(false, "tr", "")]
    [InlineData(true, "tr", "/tr/login#unregistered")]
    [InlineData(true, "en", "/en/login#unregistered")]
    [InlineData(true, null, "/en/login#unregistered")]
    public async Task ASignInWithAnUnknownGoogleIdentityOpensNoAccount(bool web, string? language, string page)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 1, provider.Configure,
            routes: app => WebGateway.Map(app, "http://127.0.0.1:1", "http://127.0.0.1:2"));
        using var browser = await host.Client();
        var csrf = (string)(await browser.GetFromJsonAsync<JsonNode>("/auth/session", Cancel))!["csrfToken"]!;
        FormUrlEncodedContent Form(params string?[] languages) => new(languages.OfType<string>()
            .Select(value => KeyValuePair.Create("language", value))
            .Append(new("__RequestVerificationToken", csrf)).Append(new("web", web ? "true" : "false")));
        foreach (var wrong in new[] { new[] { "de" }, ["tr", "en"] })
        {
            using var form = Form(wrong);
            using var refused = await browser.PostAsync("/auth/google", form, Cancel);
            Assert.Equal(422, (int)refused.StatusCode);
        }
        using (var form = Form(language))
        using (var answer = await browser.GetAsync(await host.GoogleRedirect(browser, "183", form: form), Cancel))
        {
            Assert.Equal(web ? 302 : 401, (int)answer.StatusCode);
            if (web) Assert.Equal(page, answer.Headers.Location?.OriginalString);
            else Assert.Equal("account_not_found", await Said(answer));
            Assert.DoesNotContain(answer.Headers.GetValues("Set-Cookie"), value =>
                value.StartsWith("__Host-session=") || value.StartsWith("__Host-factor="));
        }
        await using var admin = await fixture.Connect(db);
        foreach (var table in new[] { "member", "session", "challenge" })
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts." + table));
    }

    [Theory]
    [InlineData("language", "tr", "/tr/login")]
    [InlineData("language", "en", "/en/login")]
    [InlineData("registerLanguage", "tr", "/tr/register")]
    [InlineData("registerLanguage", "en", "/en/register")]
    [InlineData("remember", "true", "/account")]
    public async Task AGoogleFormThatNeedsAChallengeReturnsToItsOwnPage(string field, string value, string page)
    {
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(await Published(), "test_account"), 1, provider.Configure,
            routes: app => WebGateway.Map(app, "http://127.0.0.1:1", "http://127.0.0.1:2"));
        using var browser = await host.Client();
        var csrf = (string)(await browser.GetFromJsonAsync<JsonNode>("/auth/session", Cancel))!["csrfToken"]!;
        async Task<string> Sent(string web)
        {
            // An address that names a proxy has to solve a challenge.
            using var request = new HttpRequestMessage(HttpMethod.Post, "/auth/google") { Content = new FormUrlEncodedContent(new Dictionary<string, string>
                { ["__RequestVerificationToken"] = csrf, ["web"] = web, ["adult"] = "true", [field] = value }) };
            request.Headers.Via.ParseAdd("1.1 proxy");
            using var answer = await browser.SendAsync(request, Cancel);
            return (int)answer.StatusCode + " " + answer.Headers.Location?.OriginalString;
        }
        Assert.Equal("302 " + page + "?verify=google", await Sent("true"));
        Assert.Equal(field == "registerLanguage" ? "422 " : "403 ", await Sent("false"));
    }

    private static string Receipt(HttpResponseMessage response) =>
        Receipt(response, "__Host-registration");

    private static string Receipt(HttpResponseMessage response, string cookie) =>
        Assert.Single(response.Headers.GetValues("Set-Cookie"), value => value.StartsWith(cookie + "=")).Split(';')[0];

    [Fact]
    public async Task UnusedExpiredEmailProofCannotCreateAnAccount()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 1, provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        await Post(client, "/auth/register", RegistrationBody(), 202);
        var code = await provider.ReadCode();
        await using var admin = await fixture.Connect(db);
        Assert.Equal(0, await Scalar(admin, "SELECT attempts FROM accounts.registration"));
        await Execute(admin, "UPDATE accounts.registration SET expires_at=now() - interval '1 second'");
        await Post(client, "/auth/verify-email", new { code }, 401);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
    }

    [Fact]
    public async Task EmailProofIsPrivateSingleUseAndBounded()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 3, provider.Configure, false);
        using var a = await host.Client();
        using var b = await host.Client();
        await Request(a, HttpMethod.Get, "/auth/google", 503);
        await Post(a, "/auth/register", RegistrationBody(), 403);
        await RefreshToken(a);
        await RefreshToken(b);
        await Post(a, "/auth/register", RegistrationBody(confirmation: "different"), 422);
        await Post(a, "/auth/register", RegistrationBody(), 202);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        var proof = new { code = await provider.ReadCode() };
        await Post(b, "/auth/verify-email", proof, 401);
        var wrong = new { code = "abcdefgh" };
        for (int i = 0; i < 5; i++) await Post(a, "/auth/verify-email", wrong, 401);
        await Post(a, "/auth/verify-email", proof, 401);
        Assert.Equal(5, await Scalar(admin, "SELECT attempts FROM accounts.registration"));
        await Execute(admin, "UPDATE accounts.registration SET expires_at=now(),code_expires_at=now()");
        // A second message to the address leaves a minute after the first, and its code has a life of its own.
        Later(provider);
        using var sent = await Post(a, "/auth/register", RegistrationBody(), 202);
        var next = new { code = await provider.ReadCode() };
        // Each browser has a receipt of its own. The later one learns that the address has its account by now, and neither
        // receipt opens anything after that.
        using var twin = await Copy(host, Receipt(sent));
        var tasks = new[] { a, twin }.Select(browser => browser.PostAsJsonAsync("/auth/verify-email", next, Cancel)).ToArray();
        Assert.Equal(new[] { 204, 409 }, (await Task.WhenAll(tasks)).Select(r => (int)r.StatusCode).Order());
        await Post(a, "/auth/verify-email", next, 401);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
        Assert.Equal(0, provider.Captchas);
    }

    [Theory]
    [InlineData(14, "ascii", 422)]
    [InlineData(15, "ascii", 202)]
    [InlineData(256, "ascii", 202)]
    [InlineData(257, "ascii", 422)]
    [InlineData(14, "pair", 422)]
    [InlineData(15, "pair", 202)]
    [InlineData(64, "pair", 202)]
    [InlineData(128, "pair", 202)]
    [InlineData(129, "pair", 202)]
    [InlineData(255, "pair", 202)]
    [InlineData(256, "pair", 202)]
    [InlineData(257, "pair", 422)]
    [InlineData(15, "repeated", 422)]
    [InlineData(15, "different", 422)]
    [InlineData(15, "spaces", 202)]
    public async Task PasswordLimitsCountUnicodeCharacters(int count, string sample, int status)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        const string note = "\U0001F3B5";
        var password = sample switch
        {
            "ascii" => new string('a', count - 1) + "b",
            "repeated" => string.Concat(Enumerable.Repeat(note, count)),
            "spaces" => " " + new string('a', count - 2) + " ",
            _ => string.Concat(Enumerable.Repeat(note, count - 1)) + "\U0001F3B6"
        };
        var confirmation = sample == "different" ? password[..^2] + note : password;
        var body = new { username = "listener", email = "listener@example.invalid", password, confirmation, adult = true };
        using var signup = await Post(client, "/auth/register", body, status);
        if (status == 422)
        {
            Assert.False(provider.Attempt.Task.IsCompleted);
            await using var admin = await fixture.Connect(db);
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
            return;
        }

        using var verified = await Post(client, "/auth/verify-email", new { code = await provider.ReadCode() }, 204);
        var other = sample switch
        {
            "spaces" => password.Trim(),
            "pair" => password[..^2] + note,
            _ => "b" + password[1..]
        };
        using var wrong = await Post(client, "/auth/login", new { identifier = body.username, password = other }, 401);
        using var accepted = await Post(client, "/auth/login", new { identifier = body.email, password }, 204);
        Assert.Empty(await accepted.Content.ReadAsByteArrayAsync(Cancel));
    }

    [Theory]
    [InlineData(0, 422)]
    [InlineData(1, 401)]
    [InlineData(128, 401)]
    [InlineData(129, 401)]
    [InlineData(256, 401)]
    [InlineData(257, 422)]
    public async Task LoginLengthDoesNotApplyNewRegistrationRules(int count, int status)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        var password = string.Concat(Enumerable.Repeat("\U0001F3B5", count));
        using var reply = await Post(client, "/auth/login", new { identifier = "listener", password }, status);
        Assert.False(reply.Headers.Contains("Set-Cookie"));
    }

    [Fact]
    public async Task ExistingPasswordRemainsValidWhenRegistrationValidationChanges()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await Signup(client, provider);
        var password = string.Concat(Enumerable.Repeat("\U0001F3B5", 15));
        var stored = new Microsoft.AspNetCore.Identity.PasswordHasher<object>().HashPassword(new object(), password);
        await using var admin = await fixture.Connect(db);
        await using var seed = new NpgsqlCommand("UPDATE accounts.member SET password_hash=$1 WHERE password_hash IS NOT NULL", admin);
        seed.Parameters.AddWithValue(stored);
        Assert.Equal(1, await seed.ExecuteNonQueryAsync(Cancel));
        using var reply = await Post(client, "/auth/login", new { identifier = "listener", password }, 204);
        Assert.Equal(stored, await Scalar(admin, "SELECT password_hash FROM accounts.member"));
    }

    // The form asks for the statement of age. A client that leaves it out or denies it opens no account.
    [Theory]
    [InlineData("", 422)]
    [InlineData(",\"adult\":null", 422)]
    [InlineData(",\"adult\":false", 422)]
    [InlineData(",\"adult\":\"true\"", 400)]
    [InlineData(",\"adult\":true", 202)]
    public async Task ARegistrationStatesThatTheVisitorIsAnAdult(string said, int status)
    {
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(await Published(), "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        using var payload = new StringContent(
            $$"""{"username":"Listener","email":"listener@example.invalid","password":"{{Pass}}","confirmation":"{{Pass}}"{{said}}}""", Encoding.UTF8, "application/json");
        using var response = await client.PostAsync("/auth/register", payload, Cancel);
        Assert.Equal(status, (int)response.StatusCode);
        if (status == 202) await provider.ReadCode();
        else Assert.False(provider.Attempt.Task.IsCompleted);
    }

    [Theory]
    [InlineData(16384, 202)]
    [InlineData(16385, 413)]
    public async Task RegistrationBodyHasAnIndependentByteLimit(int bytes, int status)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        var json = System.Text.Json.JsonSerializer.Serialize(RegistrationBody());
        using var payload = new StringContent(json.PadRight(bytes), Encoding.UTF8, "application/json");
        Assert.Equal(bytes, payload.Headers.ContentLength);
        using var response = await client.PostAsync("/auth/register", payload, Cancel);
        TestContext.Current.TestOutputHelper!.WriteLine(
            $"registration bytes={bytes} status={(int)response.StatusCode} media={response.Content.Headers.ContentType?.MediaType} no-store={response.Headers.CacheControl?.NoStore}");
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        if (status == 202) await provider.ReadCode();
        else Assert.False(provider.Attempt.Task.IsCompleted);
    }

    [Fact]
    public async Task LocalLoginAndRememberedSessionSurviveRestart()
    {
        string db = await Published(), connection = fixture.Connection(db, "test_account");
        using var key = RSA.Create(2048);
        var request = new CertificateRequest("CN=local", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        using var cert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1), DateTimeOffset.UtcNow.AddHours(1));
        using var provider = new LocalAccess { Ring = Directory.CreateTempSubdirectory(), Certificate = cert };
        string cookie;
        await using var admin = await fixture.Connect(db);
        await using (var host = new AccountHost(connection, configure: provider.Configure, googleEnabled: false))
        {
            using var client = await host.Client();
            await Signup(client, provider);
            await Post(client, "/auth/login", new { identifier = "listener", password = "wrong" }, 401);
            await Post(client, "/auth/login", new { identifier = "other", password = Pass }, 401);
            using var login = await Post(client, "/auth/login",
                new { identifier = "LISTENER@example.invalid", password = Pass, remember = true }, 204);
            var header = Assert.Single(login.Headers.GetValues("Set-Cookie"), x => x.StartsWith("__Host-session="));
            var parsed = Microsoft.Net.Http.Headers.SetCookieHeaderValue.Parse(header);
            Assert.InRange(parsed.Expires!.Value - DateTimeOffset.UtcNow, TimeSpan.FromDays(30).Add(TimeSpan.FromSeconds(-10)), TimeSpan.FromDays(30));
            Assert.True(parsed.HttpOnly && parsed.Secure);
            cookie = header.Split(';')[0];
            Assert.Equal(true, await Scalar(admin,
                "SELECT expires_at - issued_at BETWEEN interval '719 hours 59 minutes' AND interval '720 hours' FROM accounts.session"));
            await RefreshToken(client);
            await Request(client, HttpMethod.Put, "collection/he1000se", 204);
            await Request(client, HttpMethod.Post, "research", 403);
            await Request(client, HttpMethod.Post, "assistant/messages", 403);
        }
        await using var next = new AccountHost(connection, configure: provider.Configure);
        using var again = await next.Client();
        again.DefaultRequestHeaders.Add("Cookie", cookie);
        Assert.Single((await Request(again, HttpMethod.Get, "collection", 200))!.AsArray());
        await Execute(admin, "UPDATE accounts.session SET expires_at=now()");
        await Request(again, HttpMethod.Get, "me", 401);
        using var other = await next.Client();
        await RefreshToken(other);
        using var ephemeral = await Post(other, "/auth/login", new { identifier = "Listener", password = Pass }, 204);
        Assert.DoesNotContain("expires=", ephemeral.Headers.GetValues("Set-Cookie").Single(), StringComparison.OrdinalIgnoreCase);
        await RefreshToken(other);
        await Request(other, HttpMethod.Delete, "me", 204);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
    }

    [Theory]
    [InlineData("host")]
    [InlineData("action")]
    [InlineData("old")]
    [InlineData("invalid")]
    [InlineData("good")]
    public async Task RiskRequiresServerVerifiedCaptcha(string token)
    {
        using var provider = new LocalAccess { Risk = true };
        await using var host = new AccountHost(fixture.Connection(await Published(), "test_account"), 1, provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        await Post(client, "/auth/register", RegistrationBody(), 403);
        Assert.Equal(0, provider.Captchas);
        await Post(client, "/auth/register", RegistrationBody(token), token == "good" ? 202 : 403);
        if (token == "good") Assert.Equal(8, (await provider.ReadCode()).Length);
        else Assert.False(provider.Attempt.Task.IsCompleted);
        Assert.Equal(1, provider.Captchas);
        await Post(client, "/auth/register", RegistrationBody(token), 403);
    }

    [Fact]
    public async Task AMessageThatFailedIsNamedAndCanBeAskedForAtOnce()
    {
        var db = await Published();
        using var provider = new LocalAccess { Offline = true };
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 3, provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        async Task Failed(Task<HttpResponseMessage> asked)
        {
            using var answer = await asked;
            Assert.Equal("mail_failed", await Said(answer));
            Assert.False(answer.Headers.Contains("Set-Cookie"));
        }
        // The clock stands still: a message that did not leave costs no minute, on any of the three routes.
        await using var admin = await fixture.Connect(db);
        await Failed(Post(client, "/auth/register", RegistrationBody(), 503));
        provider.Offline = false;
        await Post(client, "/auth/register", RegistrationBody(), 202);
        var first = await provider.ReadCode();
        await Quiet(admin);
        Later(provider);
        provider.Offline = true;
        await Failed(Resend(client, 503));
        provider.Offline = false;
        using (await Resend(client, 202)) { }
        var second = await provider.ReadCode();
        await Post(client, "/auth/verify-email", new { code = first }, 401);
        await Post(client, "/auth/verify-email", new { code = second }, 204);
        Later(provider);
        provider.Offline = true;
        await Failed(Forgot(client, 503));
        provider.Offline = false;
        await Forgot(client, 202);
        await ChangePassword(client, 204, await provider.ReadCode());
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        await using var account = await fixture.Connect(db, "test_account");
        foreach (string statement in new[] { "SELECT * FROM accounts.registration", "SELECT * FROM accounts.challenge",
            "SELECT * FROM accounts.reset", "SELECT accounts.mail_gap(sha256('a'),1)",
            "SELECT * FROM accounts.throttle", "SELECT accounts.sign_in(sha256('a'),sha256('b'))" })
            Assert.Equal("42501", (await Assert.ThrowsAsync<PostgresException>(() => Execute(account, statement))).SqlState);
    }

    private static string Code(string uri, DateTimeOffset now)
    {
        var secret = QueryHelpers.ParseQuery(new Uri(uri).Query)["secret"].ToString();
        var bits = string.Concat(secret.Select(c =>
            Convert.ToString("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".IndexOf(c), 2).PadLeft(5, '0')));
        var key = bits.Chunk(8).Select(chunk => Convert.ToByte(new string(chunk), 2)).ToArray();
        var input = BitConverter.GetBytes(IPAddress.HostToNetworkOrder(now.ToUnixTimeSeconds() / 30));
        var mac = HMACSHA1.HashData(key, input);
        return ((BinaryPrimitives.ReadUInt32BigEndian(mac.AsSpan(mac[^1] % 16)) & 0x7fffffff) % 1000000).ToString("D6");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BothLoginMethodsRequireFreshSecondFactor(bool google)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 3, provider.Configure);
        using var user = await host.Client();
        var credentials = new { identifier = "listener", password = Pass };
        async Task LoginAgain(HttpClient client, int status)
        {
            await RefreshToken(client);
            if (google) Assert.Equal(status, (int)(await host.Login(client, "181")).StatusCode);
            else await Post(client, "/auth/login", credentials, status);
        }
        if (!google) await Signup(user, provider);
        await LoginAgain(user, google ? 302 : 204);
        await RefreshToken(user);
        var setup = await (await Post(user, "authenticator/setup", new { }, 200)).Content.ReadFromJsonAsync<JsonNode>(Cancel);
        var uri = (string)setup!["uri"]!;
        var enrollment = (string)setup["enrollment"]!;
        var current = Code(uri, provider.Clock.Now);
        var confirmation = await Post(user, "authenticator/confirm", new { code = current, enrollment }, 200);
        var recovery = (await confirmation.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["recoveryCodes"]!.AsArray();
        Assert.Equal(8, recovery.Count);
        await Request(user, HttpMethod.Post, "logout", 204);
        using var a = await host.Client();
        using var b = await host.Client();
        await LoginAgain(a, 202);
        await LoginAgain(b, 202);
        await Request(a, HttpMethod.Get, "me", 401);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
        await Post(a, "/auth/factor", new { code = current }, 401);
        provider.Clock.Now = provider.Clock.Now.AddSeconds(30);
        var proof = new { code = Code(uri, provider.Clock.Now) };
        var results = await Task.WhenAll(a.PostAsJsonAsync("/auth/factor", proof, Cancel),
            b.PostAsJsonAsync("/auth/factor", proof, Cancel));
        Assert.Equal(new[] { 204, 401 }, results.Select(r => (int)r.StatusCode).Order());
        var loser = results[0].IsSuccessStatusCode ? b : a;
        var rescue = new { code = (string)recovery[0]! };
        await Execute(admin, "UPDATE accounts.member SET factor=decode('0000','hex')");
        await Post(loser, "/auth/factor", rescue, 204);
        using var last = await host.Client();
        if (!google) await Execute(admin, "UPDATE accounts.throttle SET expires_at=now()");
        await LoginAgain(last, 202);
        await Post(last, "/auth/factor", rescue, 401);
        Assert.Equal(7, await Scalar(admin, "SELECT cardinality(recovery) FROM accounts.member"));
        await Request(loser, HttpMethod.Get, "me", 200);
    }
    [Theory]
    [InlineData("tr")]
    [InlineData("en")]
    public async Task GoogleRegistrationReturnsWithoutIssuingASession(string language)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 1, provider.Configure,
            routes: app => WebGateway.Map(app, "http://127.0.0.1:1", "http://127.0.0.1:2"));
        using var browser = await host.Client();
        await using var admin = await fixture.Connect(db);
        var csrf = (string)(await browser.GetFromJsonAsync<JsonNode>("/auth/session", Cancel))!["csrfToken"]!;
        FormUrlEncodedContent Form(string lang, string web = "true", string adult = "true") => new(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = csrf, ["web"] = web, ["registerLanguage"] = lang, ["remember"] = "true", ["adult"] = adult
        });
        using var invalid = await browser.PostAsync("/auth/google", Form("../account"), Cancel);
        Assert.Equal(422, (int)invalid.StatusCode);
        using var missing = await browser.PostAsync("/auth/google", Form(language, "false"), Cancel);
        Assert.Equal(422, (int)missing.StatusCode);
        using var young = await browser.PostAsync("/auth/google", Form(language, adult: "false"), Cancel);
        Assert.Equal(422, (int)young.StatusCode);
        foreach (var bad in new[] { "registerLanguage", "captcha", "adult" })
        {
            using var malformed = new FormUrlEncodedContent(new List<KeyValuePair<string, string>>
            {
                new("__RequestVerificationToken", csrf), new("web", "true"), new("registerLanguage", language), new("adult", "true"),
                new(bad, bad == "captcha" ? new string('a', 2049) : bad == "adult" ? "true" : language)
            });
            using var response = await browser.PostAsync("/auth/google", malformed, Cancel);
            Assert.Equal(422, (int)response.StatusCode);
        }
        var before = (long)(await Scalar(admin, "SELECT count(*) FROM accounts.member"))!;
        for (var i = 0; i < 2; i++)
        {
            using var form = Form(language);
            var path = await host.GoogleRedirect(browser, "181", form: form);
            using var result = await browser.GetAsync(path, Cancel);
            Assert.Equal(HttpStatusCode.Redirect, result.StatusCode);
            Assert.Equal("/" + language + "/login#registered", result.Headers.Location?.OriginalString);
            Assert.DoesNotContain(result.Headers.GetValues("Set-Cookie"), value =>
                value.StartsWith("__Host-session=") || value.StartsWith("__Host-factor="));
            await Request(browser, HttpMethod.Get, "me", 401);
            using var replay = await browser.GetAsync(path, Cancel);
            Assert.Equal(HttpStatusCode.Unauthorized, replay.StatusCode);
            Assert.Equal(before + 1, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.challenge"));
        }
        using var signIn = await host.Login(browser, "181");
        Assert.Equal(HttpStatusCode.Redirect, signIn.StatusCode);
        await Request(browser, HttpMethod.Get, "me", 200);
        Assert.Equal(before + 1, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
    }

    [Fact]
    public async Task RegisteringAgainDoesNotReplaceAnExistingSessionOrFactor()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 2, provider.Configure,
            routes: app => WebGateway.Map(app, "http://127.0.0.1:1", "http://127.0.0.1:2"));
        using var first = await host.Client();
        await SignIn(host, first, "181");
        await RefreshToken(first);
        using var setup = await Post(first, "authenticator/setup", new { }, 200);
        var input = await setup.Content.ReadFromJsonAsync<JsonNode>(Cancel);
        var uri = (string)input!["uri"]!;
        using var confirm = await Post(first, "authenticator/confirm", new {
            code = Code(uri, provider.Clock.Now), enrollment = (string)input["enrollment"]!
        }, 200);
        using var pending = await host.Client();
        await RefreshToken(pending);
        using var challenge = await host.Login(pending, "181");
        Assert.Equal(HttpStatusCode.Accepted, challenge.StatusCode);
        using var other = await host.Client();
        var csrf = (string)(await other.GetFromJsonAsync<JsonNode>("/auth/session", Cancel))!["csrfToken"]!;
        using var form = new FormUrlEncodedContent(new Dictionary<string,string> {
            ["__RequestVerificationToken"] = csrf, ["web"] = "true", ["registerLanguage"] = "tr", ["adult"] = "true"
        });
        using var registration = await host.Login(other, "181", form: form);
        Assert.Equal("/tr/login#registered", registration.Headers.Location?.OriginalString);
        await Request(other, HttpMethod.Get, "me", 401);
        await Request(first, HttpMethod.Get, "me", 200);
        await using var admin = await fixture.Connect(db);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.challenge"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
        provider.Clock.Now = provider.Clock.Now.AddSeconds(30);
        await Post(pending, "/auth/factor", new { code = Code(uri, provider.Clock.Now) }, 204);
        await Request(pending, HttpMethod.Get, "me", 200);
    }

    [Fact]
    public async Task BrowserCanStartGoogleWithRememberAndChallenge()
    {
        var db = await Published();
        using var provider = new LocalAccess { Risk = true };
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 1, provider.Configure);
        using var client = await host.Client();
        var csrf = (string)(await client.GetFromJsonAsync<JsonNode>("/auth/session", Cancel))!["csrfToken"]!;
        await Request(client, HttpMethod.Get, "/auth/google", 403);
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = csrf, ["remember"] = "true", ["captcha"] = "google"
        });
        using var result = await host.Login(client, "181", form: form);
        Assert.Equal(302, (int)result.StatusCode);
        Assert.Contains(result.Headers.GetValues("Set-Cookie"), value =>
            value.StartsWith("__Host-session=") && value.Contains("expires=", StringComparison.OrdinalIgnoreCase));
        Assert.Equal(1, provider.Captchas);
    }

    [Theory]
    [InlineData(false, 4, 200)]
    [InlineData(false, 6, 409)]
    [InlineData(false, 0, 409)]
    [InlineData(true, 4, 200)]
    [InlineData(true, 6, 409)]
    [InlineData(true, 0, 409)]
    public async Task EnrollmentAffectsOnlyEarlierSessionsForTheSameAccount(bool google, int minutes, int status)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var first = await host.Client();
        using var second = await host.Client();
        using var other = await host.Client();
        if (!google) await Signup(first, provider);
        foreach (var browser in new[] { first, second })
        {
            if (google) await SignIn(host, browser, "181");
            else
            {
                await RefreshToken(browser);
                using var login = await Post(browser, "/auth/login",
                    new { identifier = "listener", password = Pass, remember = true }, 204);
            }
            await RefreshToken(browser);
        }
        Assert.Equal(2, (await SessionsPage(first))["items"]!.AsArray().Count);
        await using var admin = await fixture.Connect(db);
        // Keep the other account outside the synthetic age change. Zero represents a legacy session.
        await using (var age = new NpgsqlCommand("""
            UPDATE accounts.session SET issued_at=CASE WHEN $1>0 THEN clock_timestamp()-make_interval(mins=>$1) END
            """, admin))
        {
            age.Parameters.AddWithValue(minutes);
            Assert.Equal(2, await age.ExecuteNonQueryAsync(Cancel));
        }
        await SignIn(host, other, "182");
        using var setup = await Post(first, "authenticator/setup", new { }, 200);
        var details = await setup.Content.ReadFromJsonAsync<JsonNode>(Cancel);
        var proof = new
        {
            enrollment = (string)details!["enrollment"]!,
            code = Code((string)details["uri"]!, provider.Clock.Now)
        };
        using var rejected = await Post(second, "authenticator/confirm", proof, 422);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(factor) FROM accounts.member"));
        await Request(second, HttpMethod.Get, "me", 200);
        using var confirmed = await Post(first, "authenticator/confirm", proof, status);
        bool enabled = status == 200;
        await Request(first, HttpMethod.Get, "me", 200);
        await Request(second, HttpMethod.Get, "me", enabled ? 401 : 200);
        await Request(other, HttpMethod.Get, "me", 200);
        Assert.Equal(enabled ? 1L : 0L, await Scalar(admin, "SELECT count(factor) FROM accounts.member"));
        Assert.Equal(enabled ? 2L : 3L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
    }

    [Theory]
    [InlineData(false, 3, 204)]
    [InlineData(false, 4, 403)]
    [InlineData(true, 5, 204)]
    [InlineData(true, 6, 403)]
    [InlineData(false, 20, 204)]
    [InlineData(false, 21, 429)]
    [InlineData(true, 60, 204)]
    [InlineData(true, 61, 429)]
    [InlineData(false, 21, 204, true)]
    [InlineData(true, 61, 204, true)]
    public async Task SignInUsesSeparateIdentifierAndNetworkLimits(bool network, int attempt, int status,
        bool expired = false)
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var first = await host.Client();
        await Signup(first, provider);
        // Three accepted visits leave distinct counts for the network, username and email.
        foreach (var identifier in new[] { "listener", "listener@example.invalid", "listener" })
        {
            await RefreshToken(first);
            using var login = await Post(first, "/auth/login", new { identifier, password = Pass }, 204);
        }
        await using var admin = await fixture.Connect(db);
        await using (var counter = new NpgsqlCommand("""
            UPDATE accounts.throttle SET hits=$1,
                expires_at=clock_timestamp()+CASE WHEN $2 THEN interval '-1 minute' ELSE interval '10 minutes' END
            WHERE hits=$3
            """, admin))
        {
            counter.Parameters.AddWithValue(attempt - 1);
            counter.Parameters.AddWithValue(expired);
            counter.Parameters.AddWithValue(network ? 3 : 2);
            // A name has two counts: one asks for the challenge, the other ends the password checks.
            Assert.Equal(network ? 1 : 2, await counter.ExecuteNonQueryAsync(Cancel));
        }
        using var next = await host.Client();
        await RefreshToken(next);
        var request = new { identifier = "Listener", password = Pass, captcha = attempt >= 20 && !expired ? "action" : null };
        using var result = await Post(next, "/auth/login", request, status);
        Assert.Equal(status == 429 ? "600" : null, Wait(result));
        // Only the limit of the network is judged before the challenge.
        Assert.Equal(request.captcha != null && (status == 204 || !network) ? 1 : 0, provider.Captchas);
        await Request(first, HttpMethod.Get, "me", 200);
        await Request(next, HttpMethod.Get, "me", status == 204 ? 200 : 401);
        if (status != 204)
        {
            Assert.False(result.Headers.Contains("Set-Cookie"));
            Assert.Equal("application/problem+json", result.Content.Headers.ContentType?.MediaType);
            var problem = await result.Content.ReadFromJsonAsync<JsonNode>(Cancel);
            Assert.Equal(status, (int)problem!["status"]!);
            if (status == 403)
            {
                Assert.Equal("captcha_required", (string?)problem["code"]);
                Assert.Equal("login", (string?)problem["action"]);
                using var retry = await Post(next, "/auth/login", request with { captcha = "action" }, 204);
                Assert.Equal(1, provider.Captchas);
                await Request(next, HttpMethod.Get, "me", 200);
            }
        }
        Assert.Equal(status == 429 ? 3L : 4L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
    }

    [Fact]
    public async Task RequestsThatSolveNoChallengeCannotKeepAMemberOut()
    {
        await using var stage = await Opened(edge: true);
        var (_, provider, host, admin) = stage;
        using var member = await Guest(host, "198.51.100.1");
        await Signup(member, provider);
        await Execute(admin, "DELETE FROM accounts.throttle");
        using var stranger = await Guest(host, "198.51.100.2");
        for (int asked = 1; asked <= 30; asked++)
            await Post(stranger, "/auth/login", new { identifier = "listener", password = "wrong" }, asked <= 3 ? 401 : 403);
        // The member is asked for a challenge as well, and then signs in.
        using var device = await Guest(host, "198.51.100.3");
        await Post(device, "/auth/login", new { identifier = "listener", password = Pass }, 403);
        await Post(device, "/auth/login", new { identifier = "listener", password = Pass, captcha = "action" }, 204);
    }

    private static string? Wait(HttpResponseMessage response) =>
        response.Headers.TryGetValues("Retry-After", out var values) ? string.Join(",", values) : null;

    // The wait is the same whether an identifier has an account or not, and does not show how long its count has
    // been running.
    [Fact]
    public async Task ALimitedSignInAnswersTheSameForAnyIdentifier()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await Signup(client, provider);
        await using var admin = await fixture.Connect(db);
        // Only the two counts of each identifier stay at one.
        await Execute(admin, "UPDATE accounts.throttle SET hits=900");
        var identifiers = new[] { "listener", "stranger" };
        foreach (var identifier in identifiers)
        {
            await RefreshToken(client);
            using var refused = await Post(client, "/auth/login", new { identifier, password = "wrong" }, 401);
            Assert.Null(Wait(refused));
        }
        await using (var counts = new NpgsqlCommand("""
            UPDATE accounts.throttle t SET hits=20, expires_at=clock_timestamp()+
                CASE WHEN t.bucket=(SELECT min(bucket) FROM accounts.throttle WHERE hits=1)
                    THEN interval '1 minute' ELSE interval '9 minutes' END
            WHERE hits=1
            """, admin))
            Assert.Equal(4, await counts.ExecuteNonQueryAsync(Cancel));
        var answers = new List<string>();
        foreach (var identifier in identifiers)
        {
            await RefreshToken(client);
            var captcha = identifier == "listener" ? "action" : "action-factor";
            using var limited = await Post(client, "/auth/login", new { identifier, password = Pass, captcha }, 429);
            Assert.Equal("600", Wait(limited));
            Assert.False(limited.Headers.Contains("Set-Cookie"));
            var problem = (await limited.Content.ReadFromJsonAsync<JsonNode>(Cancel))!.AsObject();
            problem.Remove("traceId");
            answers.Add(string.Join(" ", limited.Headers.Select(header => header.Key).Order()) + " " + problem.ToJsonString());
        }
        Assert.Equal(answers[0], answers[1]);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));

        // Registration and both Google starts name the same wait at their limits.
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>());
        using (var start = await client.GetAsync("/auth/google", Cancel)) Assert.Equal(302, (int)start.StatusCode);
        await Execute(admin, "UPDATE accounts.throttle SET hits=900");
        await RefreshToken(client);
        using var register = await Post(client, "/auth/register", RegistrationBody(), 429);
        Assert.Equal("600", Wait(register));
        using var google = await client.GetAsync("/auth/google", Cancel);
        Assert.Equal((429, "600"), ((int)google.StatusCode, Wait(google)));
        using var posted = await client.PostAsJsonAsync("/auth/google", new { }, Cancel);
        Assert.Equal((429, "600"), ((int)posted.StatusCode, Wait(posted)));
    }

    [Fact]
    public async Task ABusyPasswordCheckAsksForOneSecond()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await Signup(client, provider);
        Later(provider);
        using var holder = await Guest(host);
        await Forgot(holder, 202);
        var code = await provider.ReadCode();
        await using var admin = await fixture.Connect(db);
        var places = host.Access.Hashing;
        int held = 0;
        while (places.Wait(0, Cancel)) held++;
        try
        {
            Assert.InRange(held, 2, 16);
            // A wrong code is refused before anything is hashed, however busy the service is. The right one waits
            // its second and stays usable.
            using (await ChangePassword(holder, 401, Wrong(code))) { }
            using var reset = await ChangePassword(holder, 429, code);
            Assert.Equal("1", Wait(reset));
            Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
            await RefreshToken(client);
            using var login = await Post(client, "/auth/login", new { identifier = "listener", password = Pass }, 429);
            Assert.Equal("1", Wait(login));
            using var register = await Post(client, "/auth/register", new {
                username = "Second", email = "second@example.invalid", password = Pass, confirmation = Pass, adult = true
            }, 429);
            Assert.Equal("1", Wait(register));
        }
        finally { places.Release(held); }
        await RefreshToken(client);
        using var open = await Post(client, "/auth/login", new { identifier = "listener", password = Pass }, 204);
        Assert.Null(Wait(open));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        await ChangePassword(holder, 204, code);
    }

    [Fact]
    public async Task AWrongSetupCodeIsRefusedInputAndTheSessionStaysOpen()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), configure: provider.Configure);
        using var user = await host.Client();
        await Signup(user, provider);
        await RefreshToken(user);
        using var login = await Post(user, "/auth/login", new { identifier = "listener", password = Pass }, 204);
        await RefreshToken(user);
        await using var admin = await fixture.Connect(db);
        async Task<(string Enrollment, string Right, string Wrong)> Start()
        {
            using var setup = await Post(user, "authenticator/setup", new { }, 200);
            var details = await setup.Content.ReadFromJsonAsync<JsonNode>(Cancel);
            var uri = (string)details!["uri"]!;
            // The server accepts the step before, the current one and the next.
            var accepted = new[] { -30, 0, 30 }.Select(shift => Code(uri, provider.Clock.Now.AddSeconds(shift))).ToArray();
            var wrong = Enumerable.Range(0, 4).Select(n => n.ToString("D6")).First(code => !accepted.Contains(code));
            return ((string)details["enrollment"]!, accepted[1], wrong);
        }
        async Task Open()
        {
            await Request(user, HttpMethod.Get, "me", 200);
            Assert.Equal(0L, await Scalar(admin, "SELECT count(factor) FROM accounts.member"));
        }

        var first = await Start();
        // Five wrong tries are refused one by one. The sixth ends this setup, also for the right code.
        for (int attempt = 1; attempt <= 5; attempt++)
        {
            using var wrong = await Post(user, "authenticator/confirm", new { code = first.Wrong, enrollment = first.Enrollment }, 422);
            Assert.Equal("application/problem+json", wrong.Content.Headers.ContentType?.MediaType);
            Assert.Null(Wait(wrong));
            await Open();
        }
        using var spent = await Post(user, "authenticator/confirm", new { code = first.Right, enrollment = first.Enrollment }, 429);
        Assert.Null(Wait(spent));
        await Open();

        // A value nobody issued, one that is no value at all, an empty and an oversized one are refused before the count.
        foreach (var enrollment in new[] { "unissued", "x", "", new string('A', 1024) })
        {
            using var invalid = await Post(user, "authenticator/confirm", new { code = first.Right, enrollment }, 422);
            await Open();
        }

        // The count belongs to the session. A new setup value does not start a new one.
        var stale = await Start();
        using var same = await Post(user, "authenticator/confirm", new { code = stale.Right, enrollment = stale.Enrollment }, 429);
        Assert.Null(Wait(same));
        await Open();

        // A new sign-in does. A malformed code and a wrong one are refused there and leave tries.
        await RefreshToken(user);
        using var fresh = await Post(user, "/auth/login", new { identifier = "listener", password = Pass }, 204);
        await RefreshToken(user);
        var second = await Start();
        // A setup value lives five minutes. One that ran out is refused input, also with the right code, and costs no try.
        var plain = host.Access.Setup.Unprotect(second.Enrollment, out var until);
        Assert.InRange(until - DateTimeOffset.UtcNow, TimeSpan.FromMinutes(4), TimeSpan.FromMinutes(5));
        var late = host.Access.Setup.Protect(plain, DateTimeOffset.UtcNow.AddSeconds(-1));
        using var expired = await Post(user, "authenticator/confirm", new { code = second.Right, enrollment = late }, 422);
        await Open();
        foreach (var code in new[] { "12345", second.Wrong })
        {
            using var again = await Post(user, "authenticator/confirm", new { code, enrollment = second.Enrollment }, 422);
            await Open();
        }
        using var confirmed = await Post(user, "authenticator/confirm", new { code = second.Right, enrollment = second.Enrollment }, 200);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(factor) FROM accounts.member"));
        await Request(user, HttpMethod.Get, "me", 200);

        // Only a request without a session is 401.
        using var guest = await host.Client();
        await RefreshToken(guest);
        using var closed = await Post(guest, "authenticator/confirm", new { code = second.Right, enrollment = second.Enrollment }, 401);
    }

    [Fact]
    public async Task TwoStepStateIsReadOnlyByItsOwnMember()
    {
        var db = await Published();
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 3, provider.Configure);
        using var user = await host.Client();
        using var other = await host.Client();
        using var guest = await host.Client();
        await Signup(user, provider);
        await RefreshToken(user);
        using var login = await Post(user, "/auth/login", new { identifier = "listener", password = Pass }, 204);
        await RefreshToken(user);
        await SignIn(host, other, "182");
        async Task State(HttpClient client, bool expected)
        {
            var body = (await Request(client, HttpMethod.Get, "authenticator", 200))!.AsObject();
            Assert.Equal(["enabled"], body.Select(pair => pair.Key));
            Assert.Equal(expected, (bool)body["enabled"]!);
        }
        await State(user, false);
        await State(other, false);
        await Request(guest, HttpMethod.Get, "authenticator", 401);
        await Request(user, HttpMethod.Get, "authenticator?member=other", 422);

        using var setup = await Post(user, "authenticator/setup", new { }, 200);
        var details = await setup.Content.ReadFromJsonAsync<JsonNode>(Cancel);
        using var confirmed = await Post(user, "authenticator/confirm", new {
            code = Code((string)details!["uri"]!, provider.Clock.Now), enrollment = (string)details["enrollment"]!
        }, 200);
        await State(user, true);
        await State(other, false);
        await Request(guest, HttpMethod.Get, "authenticator", 401);

        // The function answers only for the entered session of its own member.
        await using var admin = await fixture.Connect(db);
        await using var account = await fixture.Connect(db, "test_account");
        async Task<(Guid Member, byte[] Token)> Session(bool enabled)
        {
            await using var cmd = new NpgsqlCommand("SELECT s.account_id, s.digest FROM accounts.session s " +
                "JOIN accounts.member m ON m.id=s.account_id WHERE (m.factor IS NOT NULL)=$1", admin);
            cmd.Parameters.AddWithValue(enabled);
            await using var row = await cmd.ExecuteReaderAsync(Cancel);
            Assert.True(await row.ReadAsync(Cancel));
            var found = (row.GetGuid(0), (byte[])row[1]);
            Assert.False(await row.ReadAsync(Cancel));
            return found;
        }
        async Task<object?> Direct(Guid? entered, byte[] token)
        {
            await using var step = await account.BeginTransactionAsync(Cancel);
            await using var enter = new NpgsqlCommand("SELECT set_config('app.account_id',$1,true)", account, step);
            enter.Parameters.AddWithValue(entered?.ToString() ?? "");
            await enter.ExecuteScalarAsync(Cancel);
            await using var read = new NpgsqlCommand("SELECT accounts.factor_enabled($1)", account, step);
            read.Parameters.AddWithValue(token);
            return await read.ExecuteScalarAsync(Cancel);
        }
        var (on, off) = (await Session(true), await Session(false));
        Assert.Equal(true, await Direct(on.Member, on.Token));
        Assert.Equal(false, await Direct(off.Member, off.Token));
        foreach (var (entered, token) in new (Guid?, byte[])[] { (off.Member, on.Token), (on.Member, off.Token),
            (null, on.Token), (on.Member, new byte[32]) })
            Assert.Equal(DBNull.Value, await Direct(entered, token));

        // A session that ended reads nothing.
        await Request(user, HttpMethod.Post, "logout", 204);
        await Request(user, HttpMethod.Get, "authenticator", 401);
        await State(other, false);
        await Execute(admin, "UPDATE accounts.session SET expires_at=clock_timestamp()");
        Assert.Equal(DBNull.Value, await Direct(off.Member, off.Token));
        await Request(other, HttpMethod.Get, "authenticator", 401);
    }

    [Theory]
    [InlineData("case")]
    [InlineData("combining")]
    public async Task SignInPreservesTheExactPasswordText(string change)
    {
        using var provider = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(await Published(), "test_account"), configure: provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        var password = Pass + "e\u0301";
        var changed = change == "case" ? password.ToLowerInvariant() : password.Normalize();
        Assert.NotEqual(password, changed);
        var body = new { username = "listener", email = "listener@example.invalid", password, confirmation = password, adult = true };
        using var registration = await Post(client, "/auth/register", body, 202);
        using var verified = await Post(client, "/auth/verify-email", new { code = await provider.ReadCode() }, 204);
        using var different = await Post(client, "/auth/login", new { identifier = body.username, password = changed }, 401);
        using var same = await Post(client, "/auth/login", new { identifier = body.username, password }, 204);
    }
}
