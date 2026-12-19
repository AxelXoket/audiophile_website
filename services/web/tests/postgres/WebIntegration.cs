using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Catalog.Intelligence;
using Npgsql;
using Xunit;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    // Added to the test assembly only with -p:WebIntegration=true.
    [Fact]
    public async Task ProductionWebUsesTheSameHttpsOrigin()
    {
        var web = Path.GetFullPath("../../../../../services/web", AppContext.BaseDirectory);
        Assert.True(File.Exists(Path.Combine(web, "build/server/index.js")));
        var node = Environment.GetEnvironmentVariable("WEB_TEST_NODE") ?? Path.Combine(web, ".runtime/node.exe");
        Assert.True(Path.IsPathFullyQualified(node) && File.Exists(node));
        var db = await Published();
        await using var data = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var catalog = DemoServer.Create(0, TimeProvider.System, database: data);
        await catalog.StartAsync(Cancel);

        using var reservation = new TcpListener(IPAddress.Loopback, 0);
        reservation.Start();
        int port = ((IPEndPoint)reservation.LocalEndpoint).Port;
        using var renderer = new TcpListener(IPAddress.Loopback, 0);
        renderer.Start();
        int renderPort = ((IPEndPoint)renderer.LocalEndpoint).Port;
        using var local = new LocalAccess();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 6, local.Configure, port: port,
            routes: app => WebGateway.Map(app, $"http://127.0.0.1:{renderPort}", catalog.Urls.Single()));
        reservation.Stop();
        using var paid = await host.Client();
        var paidSession = await SignIn(host, paid, "103");
        await using var admin = await fixture.Connect(db);
        await DatabaseFixture.Execute(admin, ActivateResearch);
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
        await Request(second, HttpMethod.Put, "collection/s12-pro", 204, b.Token);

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
            start.ArgumentList.Add("tests/production.mjs");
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
                async Task<string> ReadOutput()
                {
                    var result = new List<string>();
                    while (await run.StandardOutput.ReadLineAsync(Cancel) is { } line)
                    {
                        if (line == "MAIL") await run.StandardInput.WriteLineAsync(await local.ReadCode());
                        else if (line.StartsWith("PASS ", StringComparison.Ordinal)) result.Add(line);
                    }
                    return string.Join("\n", result);
                }
                var stdout = ReadOutput();
                var stderr = run.StandardError.ReadToEndAsync(Cancel);
                await run.StandardInput.WriteLineAsync(JsonSerializer.Serialize(new {
                    a = a.Cookie, b = b.Cookie, c = paidSession.Cookie, job, pass = Pass, factor = Code(uri, local.Clock.Now)
                }));
                await run.WaitForExitAsync(Cancel).WaitAsync(TimeSpan.FromSeconds(90), Cancel);
                var output = await stdout;
                var errors = await stderr;
                foreach (string line in output.Split('\n').Where(line => line.StartsWith("PASS ", StringComparison.Ordinal)))
                    TestContext.Current.TestOutputHelper!.WriteLine(line.Trim());
                Assert.True(run.ExitCode == 0, $"Browser check failed. {errors}");
                Assert.Contains("PASS isolated sessions", output);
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

        Assert.Equal(1L, await DatabaseFixture.Scalar(admin, "SELECT count(*) FROM research.job"));
        Assert.Equal(1L, await DatabaseFixture.Scalar(admin, "SELECT count(*) FROM billing.reservation"));
        await Request(first, HttpMethod.Get, "me", 401);
        Assert.Equal("s12-pro", (string?)Assert.Single((await Request(second, HttpMethod.Get, "collection", 200))!.AsArray())!["variantId"]);
        await catalog.StopAsync(Cancel);
    }
}
