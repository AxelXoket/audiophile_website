using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Catalog.Intelligence;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Npgsql;
using Xunit;

namespace Catalog.Tests;

// Added to the test assembly only with -p:WebIntegration=true.
public sealed partial class CatalogTests
{
    // A free loopback port, held until its server is about to start.
    private static TcpListener Reserved(out int port)
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        port = ((IPEndPoint)listener.LocalEndpoint).Port;
        return listener;
    }

    // The one limit of a browser script. Only the run that takes pictures of every screen has a longer one.
    private const int ScriptSeconds = 180;

    // Runs one browser script of the web tests against the HTTPS origin and returns its PASS lines.
    // The script asks for what only this side knows, one word a line. `answer` gives the reply, or null for none.
    // Each line carries the second it came in, so a slow walk and a hanging one can be told apart. The limit is for the hanging one:
    // the longest walk takes about 70 seconds alone and more than 90 beside other suites.
    private static async Task<string> RunBrowserScript(string script, AccountHost host, int port, TcpListener renderer,
        int renderPort, object input, Func<string, Task<string?>> answer, int seconds = ScriptSeconds)
    {
        var web = Path.GetFullPath("../../../../../services/web", AppContext.BaseDirectory);
        Assert.True(File.Exists(Path.Combine(web, "build/server/index.js")));
        var node = Environment.GetEnvironmentVariable("WEB_TEST_NODE") ?? Path.Combine(web, ".runtime/node.exe");
        Assert.True(Path.IsPathFullyQualified(node) && File.Exists(node));
        var directory = Directory.CreateTempSubdirectory("catalog-web-");
        var pem = Path.Combine(directory.FullName, "test-ca.pem");
        try
        {
            await File.WriteAllTextAsync(pem, host.PublicCertificate, Cancel);
            var start = new ProcessStartInfo(node)
            {
                WorkingDirectory = web, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            start.ArgumentList.Add(script);
            start.Environment["NODE_EXTRA_CA_CERTS"] = pem;
            start.Environment["NODE_OPTIONS"] = "--require ./tests/loopback.cjs";
            start.Environment["NODE_ENV"] = "production";
            start.Environment["HOST"] = "127.0.0.1";
            start.Environment["PORT"] = renderPort.ToString();
            start.Environment["BFF_ORIGIN"] = $"https://127.0.0.1:{port}";
            start.Environment["BFF_PIN"] = host.PublicKeyPin;
            renderer.Stop();
            using var run = Process.Start(start)!;
            try
            {
                var passed = new List<string>();
                var clock = Stopwatch.StartNew();
                async Task ReadOutput()
                {
                    while (await run.StandardOutput.ReadLineAsync(Cancel) is { } line)
                    {
                        if (line.StartsWith("PASS ", StringComparison.Ordinal)) passed.Add($"{clock.Elapsed.TotalSeconds:0.0} s {line.Trim()}");
                        else if (await answer(line) is { } reply) await run.StandardInput.WriteLineAsync(reply);
                    }
                }
                try
                {
                    var stdout = ReadOutput();
                    var stderr = run.StandardError.ReadToEndAsync(Cancel);
                    await run.StandardInput.WriteLineAsync(JsonSerializer.Serialize(input));
                    var exit = run.WaitForExitAsync(Cancel).WaitAsync(TimeSpan.FromSeconds(seconds), Cancel);
                    // A reply that fails ends the run here. The script would wait for it until the time limit.
                    await await Task.WhenAny(stdout, exit);
                    await exit;
                    await stdout;
                    Assert.True(run.ExitCode == 0, $"Browser check failed. {await stderr}");
                    return string.Join("\n", passed);
                }
                finally
                {
                    // How far the script came is printed whatever ended the run.
                    foreach (var line in passed) TestContext.Current.TestOutputHelper!.WriteLine(line);
                }
            }
            finally
            {
                if (!run.HasExited) run.Kill(entireProcessTree: true);
            }
        }
        finally
        {
            File.Delete(pem);
            directory.Delete();
        }
    }

    [Fact]
    public async Task ProductionWebUsesTheSameHttpsOrigin()
    {
        var db = await Published();
        await ConfigureReview(db);
        await AddConnections(db);
        await using var data = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        var photos = DemoServer.LoadPhotos();
        Assert.True(photos.ContainsKey("airpods-pro-3"), "Prepare the reviewed JPEG fixture before running the web test.");
        var photo = photos["airpods-pro-3"];
        await using var catalog = DemoServer.Create(0, TimeProvider.System, database: data, photos: photos);
        await catalog.StartAsync(Cancel);

        using var reservation = Reserved(out int port);
        using var renderer = Reserved(out int renderPort);
        using var local = new LocalAccess();
        var observed = new ConcurrentDictionary<string, byte>();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 6, local.Configure, port: port,
            routes: app =>
            {
                app.Use(async (http, next) =>
                {
                    await next();
                    // Record route templates only. Never include user-provided segments or query strings.
                    if (http.GetEndpoint() is RouteEndpoint endpoint && endpoint.RoutePattern.RawText is string path &&
                        (path.StartsWith("/api/v1/") || path.StartsWith("/auth/") || path.StartsWith("/media/")))
                        observed.TryAdd($"{http.Request.Method} {path} {http.Response.StatusCode}", 0);
                });
                WebGateway.Map(app, $"http://127.0.0.1:{renderPort}", catalog.Urls.Single());
            });
        var useBrowserLogin = host.PrepareBrowserLogin("109");
        reservation.Stop();
        using var paid = await host.Client();
        var paidSession = await SignIn(host, paid, "103");
        var capturing = Environment.GetEnvironmentVariable("WEB_GATEWAY_MATRIX") == "1";
        using var preview = capturing ? await host.Client() : null;
        var screens = preview == null ? null : (await SignIn(host, preview, "106")).Cookie;
        await using var admin = await fixture.Connect(db);
        await DatabaseFixture.Execute(admin, ActivateResearch + EnableProviders);
        var job = await CreatedJob(paid, paidSession.Token);
        await using var source = NpgsqlDataSource.Create(fixture.Connection(db, "test_intelligence"));
        Assert.Equal("processed", await new ResearchWorker(source, new SimulatedResearch("valid")).RunOnce(Cancel));
        await State(paid, job, "Completed", "Settled");

        using var enrolled = await host.Client();
        await Signup(enrolled, local);
        await RefreshToken(enrolled);
        using var login = await Post(enrolled, "/auth/login", new { identifier = "listener", password = Pass }, 204);
        await RefreshToken(enrolled);
        using var setup = await Post(enrolled, "authenticator/setup", new { }, 200);
        var enrollment = await setup.Content.ReadFromJsonAsync<JsonNode>(Cancel);
        var uri = (string)enrollment!["uri"]!;
        using var confirmed = await Post(enrolled, "authenticator/confirm", new {
            code = Code(uri, local.Clock.Now), enrollment = (string)enrollment["enrollment"]!
        }, 200);
        local.Clock.Now = local.Clock.Now.AddSeconds(30);
        using var first = await host.Client();
        using var second = await host.Client();
        var a = await SignIn(host, first, "101");
        var b = await SignIn(host, second, "102");
        string discussionCookie;
        await Request(second, HttpMethod.Put, "collection/s12-pro", 204, b.Token);

        using var disposable = await host.Client();
        var remove = await SignIn(host, disposable, "108");

        // Exercise the browser redirect without visiting an external identity service.
        using var google = await host.Client();
        {
            var options = await google.GetFromJsonAsync<JsonNode>("/auth/session", Cancel);
            var fields = new Dictionary<string,string> {
                ["__RequestVerificationToken"] = (string)options!["csrfToken"]!, ["web"] = "true",
                ["remember"] = "true"
            };
            if (capturing)
            {
                // The extra preview account makes this the sixth login from one address.
                using var challenge = await google.GetAsync("/auth/google", Cancel);
                Assert.Equal(HttpStatusCode.Forbidden, challenge.StatusCode);
                var problem = await challenge.Content.ReadFromJsonAsync<JsonNode>(Cancel);
                Assert.Equal("captcha_required", (string?)problem!["code"]);
                Assert.Equal("google", (string?)problem["action"]);
                fields["captcha"] = "google-matrix";
            }
            using var form = new FormUrlEncodedContent(fields);
            using var callback = await host.Login(google, "107", form: form);
            Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
            Assert.Equal("/account#signed-in", callback.Headers.Location?.OriginalString);
            await Request(google, HttpMethod.Get, "me", 200);
            discussionCookie = Assert.Single(callback.Headers.GetValues("Set-Cookie"),
                cookie => cookie.StartsWith("__Host-session=", StringComparison.Ordinal));
        }

        // What the browser script asks for while it runs.
        async Task<string?> Answer(string line)
        {
            if (line == "MAIL") return await local.ReadCode();
            if (line.StartsWith("OTP ", StringComparison.Ordinal) || line.StartsWith("NEW ", StringComparison.Ordinal))
            {
                var secret = line[4..];
                Assert.True(secret.Length == 32 && secret.All(char.IsAsciiLetterOrDigit));
                if (line.StartsWith("NEW ", StringComparison.Ordinal))
                    local.Clock.Now = local.Clock.Now.AddSeconds(30);
                return Code("otpauth://totp/test?secret=" + secret, local.Clock.Now);
            }
            if (line == "ALLOW")
            {
                Assert.Equal(1L, await DatabaseFixture.Scalar(admin, "SELECT count(*) FROM research.job"));
                Assert.Equal(1L, await DatabaseFixture.Scalar(admin, "SELECT count(*) FROM billing.reservation"));
                await using var rights = await fixture.Connect(db, "test_rights");
                await using var writer = await fixture.Connect(db, "test_projection");
                var revision = await Catalog.Publication.PostgresPublisher.ChangeGrantAsync(rights, "demo",
                    new(2, FeedRights | Catalog.Contracts.Usage.Notify, Now.AddDays(1)), Cancel);
                Assert.True(await Catalog.Publication.PostgresPublisher.PublishAsync(writer, Seed with
                {
                    PublicationVersion = Seed.PublicationVersion + 1, RightsVersion = revision, History = [],
                    Variants = [.. Seed.Variants, new("sample-six", "HIFIMAN", "Sample Six", "on-ear")],
                    Listings = [.. Seed.Listings.Select(l => l with { GrantVersion = 2 })]
                }, Cancel));
                return "ready";
            }
            if (line == "PHOTO")
            {
                await using var rights = await fixture.Connect(db, "test_rights");
                await Catalog.Publication.PostgresPublisher.ChangeGrantAsync(rights, photo.GrantKey,
                    new(photo.GrantVersion, Catalog.Contracts.ProductPhoto.Required, Now.AddHours(1)), Cancel);
                return photo.Sha256;
            }
            if (line == "WITHDRAW_CABLE")
            {
                await using var rights = await fixture.Connect(db, "test_rights");
                await Permit(rights, "desk", "device-plug", 2, Catalog.Contracts.Usage.None);
                return "withdrawn";
            }
            if (line == "WITHDRAW_PHOTO")
            {
                await using var rights = await fixture.Connect(db, "test_rights");
                await Catalog.Publication.PostgresPublisher.ChangeGrantAsync(rights, photo.GrantKey,
                    new(photo.GrantVersion + 1, Catalog.Contracts.Usage.None, Now.AddHours(1)), Cancel);
                return "withdrawn";
            }
            if (line == "ALERT")
            {
                await using var alerts = await fixture.Connect(db, "test_alerts");
                await using var command = new NpgsqlCommand("SELECT alerts.process_next()", alerts);
                return (string?)await command.ExecuteScalarAsync(Cancel) ?? "missing";
            }
            return null;
        }

        useBrowserLogin();
        string output;
        try
        {
            output = await RunBrowserScript("tests/production.mjs", host, port, renderer, renderPort, new {
                a = a.Cookie, b = b.Cookie, discussionSession = discussionCookie.Split(';')[0], c = paidSession.Cookie, d = remove.Cookie, screens, job, pass = Pass, factor = Code(uri, local.Clock.Now)
            }, Answer, capturing ? 900 : ScriptSeconds);
        }
        finally
        {
            foreach (var row in observed.Keys.Order(StringComparer.Ordinal))
                TestContext.Current.TestOutputHelper!.WriteLine("route " + row);
        }
        Assert.Contains("PASS sourced connectors and independent withdrawal", output);
        Assert.Contains("PASS isolated sessions", output);
        if (capturing) Assert.Contains("PASS HTTPS screen matrix, themes, zoom and access levels", output);

        Assert.Equal(1L, await DatabaseFixture.Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        await Request(disposable, HttpMethod.Get, "me", 401);
        await Request(first, HttpMethod.Get, "me", 401);
        await Request(google, HttpMethod.Get, "me", 401);
        Assert.Equal("s12-pro", (string?)Assert.Single((await Request(second, HttpMethod.Get, "collection", 200))!.AsArray())!["variantId"]);
        await catalog.StopAsync(Cancel);
    }

    [Fact]
    public async Task MailedCodesWorkInTheBrowserOverHttps()
    {
        const string newcomer = "second@example.invalid";
        var db = await Published();
        await using var catalog = DemoServer.Create(0, TimeProvider.System);
        await catalog.StartAsync(Cancel);
        using var reservation = Reserved(out int port);
        using var renderer = Reserved(out int renderPort);
        using var local = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 3, local.Configure, port: port,
            routes: app => WebGateway.Map(app, $"http://127.0.0.1:{renderPort}", catalog.Urls.Single()));
        reservation.Stop();

        // A member with an open session. The service mails one address once a minute, so the reset waits one.
        // The browser then registers the second account from this network, the last that needs no human check.
        using var member = await host.Client();
        await Signup(member, local);
        await RefreshToken(member);
        using (await Enter(member, 204)) { }
        await RefreshToken(member);
        await Request(member, HttpMethod.Get, "me", 200);
        Later(local);

        var output = await RunBrowserScript("tests/production-codes.mjs", host, port, renderer, renderPort,
            new { listener = Listener, pass = Pass, next = Next, second = newcomer }, async line =>
            {
                if (line == "MAIL") return await local.ReadCode();
                Assert.True(line == "MINUTE", "The script asked for something this test does not answer.");
                Later(local);
                return "later";
            });
        Assert.Contains("PASS a reset password signs in over HTTPS and the old one does not", output);
        Assert.Contains("PASS a new registration code replaces the first over HTTPS", output);
        Assert.Contains("PASS both code flows stayed on the origin", output);

        // The reset closed the session that was open before it, and each step mailed its own address once.
        await Request(member, HttpMethod.Get, "me", 401);
        Assert.True(local.Mails.Select(To).SequenceEqual([Listener, Listener, newcomer, newcomer]),
            "Each step mails its own address once.");
        await catalog.StopAsync(Cancel);
    }
}
