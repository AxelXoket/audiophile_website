using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Catalog.Contracts;
using Catalog.PublicApi;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace Catalog.Tests;

public class WebGatewayTests
{
    [Theory]
    [InlineData("document")]
    [InlineData("/tr/login")]
    [InlineData("/en/login")]
    [InlineData("/tr/register")]
    [InlineData("/en/register")]
    [InlineData("/tr/register?verify=google")]
    [InlineData("/en/register?verify=google")]
    [InlineData("/tr/register?verify=google&verify=google")]
    [InlineData("/en/register?verify=invalid")]
    [InlineData("/tr/login?verify=google")]
    [InlineData("/en/login?verify=google")]
    [InlineData("/tr/login?verify=other")]
    [InlineData("/en/login?email=private")]
    [InlineData("/tr/catalog?email=fixture&token=private")]
    [InlineData("/?utm_source=mail")]
    [InlineData("/tr/catalog?market=TR&utm_source=mail&shipTo=TR&fbclid=1&currency=TRY")]
    [InlineData("/tr/catalog?q=a%26b%3Dc&utm_source=mail")]
    [InlineData("/tr/catalog?page=2&utm_source=mail")]
    [InlineData("/tr/catalog?connection=wireless&utm_source=mail")]
    [InlineData("/tr/products/fixture?page=2")]
    [InlineData("/en/compare?id=a&page=2")]
    [InlineData("/en/products/fixture?utm_source=mail&sourceCurrency=USD")]
    [InlineData("/en/compare?id=a&ref=mail&id=b")]
    [InlineData("/account?verify=fixture&utm_source=mail&factor=required")]
    [InlineData("/account?verify=fixture&factor=required")]
    [InlineData("/tr/catalog?Market=TR")]
    [InlineData("/tr/catalog?q=%C3%A7ay+bah%C3%A7e&utm_source=mail")]
    [InlineData("/tr/catalog?q=%FF&utm_source=mail")]
    [InlineData("style")]
    [InlineData("typeface")]
    [InlineData("cover")]
    [InlineData("typeface-wrong")]
    [InlineData("cover-wrong")]
    [InlineData("unknown-font")]
    [InlineData("drawing")]
    [InlineData("drawing-wrong")]
    [InlineData("unknown-drawing")]
    [InlineData("script")]
    [InlineData("script-gone")]
    [InlineData("typeface-cut")]
    [InlineData("style-media")]
    [InlineData("style-redirect")]
    [InlineData("style-map")]
    [InlineData("catalog")]
    [InlineData("private-query")]
    [InlineData("campaign-query")]
    [InlineData("private-body")]
    [InlineData("invalid-selection")]
    [InlineData("photo-frame")]
    [InlineData("photo-extra")]
    [InlineData("photo-duplicate")]
    [InlineData("photo-sort")]
    [InlineData("photo-404")]
    [InlineData("photo-503")]
    [InlineData("redirect")]
    [InlineData("wrong-media")]
    [InlineData("missing")]
    public async Task OnlyPublicRequestsReachTheConfiguredOrigin(string scenario)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        bool entry = scenario.StartsWith('/');
        // A page address keeps only the words the page reads. Anything else answers with the clean address.
        var clean = scenario switch {
            "/tr/register?verify=google" or "/en/register?verify=google" or "/tr/login?verify=google" or "/en/login?verify=google" or "/account?verify=fixture&factor=required" => scenario,
            "/account?verify=fixture&utm_source=mail&factor=required" => "/account?verify=fixture&factor=required",
            "/tr/catalog?q=%C3%A7ay+bah%C3%A7e&utm_source=mail" => "/tr/catalog?q=%C3%A7ay%20bah%C3%A7e",
            // Bytes that are no text stay the three characters that were written.
            "/tr/catalog?q=%FF&utm_source=mail" => "/tr/catalog?q=%25FF",
            "/tr/catalog?market=TR&utm_source=mail&shipTo=TR&fbclid=1&currency=TRY" => "/tr/catalog?market=TR&shipTo=TR&currency=TRY",
            "/tr/catalog?q=a%26b%3Dc&utm_source=mail" => "/tr/catalog?q=a%26b%3Dc",
            "/tr/catalog?page=2&utm_source=mail" => "/tr/catalog?page=2",
            "/tr/catalog?connection=wireless&utm_source=mail" => "/tr/catalog?connection=wireless",
            "/en/compare?id=a&page=2" => "/en/compare?id=a",
            "/en/products/fixture?utm_source=mail&sourceCurrency=USD" => "/en/products/fixture?sourceCurrency=USD",
            "/en/compare?id=a&ref=mail&id=b" => "/en/compare?id=a&id=b",
            _ => scenario.Split('?')[0]
        };
        bool moved = entry && clean != scenario;
        // Only the catalog, a product and a comparison pass their query on, and then the clean one.
        var passed = clean.Contains('?') && new[] { "/catalog", "/products/", "/compare" }.Any(part => clean.Contains(part, StringComparison.Ordinal))
            ? "?" + clean.Split('?')[1] : "";
        int calls = 0;
        bool leaked = false;
        server.Run(async context => {
            Interlocked.Increment(ref calls);
            leaked = context.Request.Headers.Keys.Any(key => key is "Authorization" or "Cookie" or "X-CSRF-Token" or "X-Forwarded-For" or
                "User-Agent" or "Referer");
            if (entry)
            {
                Assert.Equal(clean.Split('?')[0], context.Request.Path.Value);
                Assert.Equal(passed, context.Request.QueryString.Value);
            }
            if (scenario.StartsWith("typeface", StringComparison.Ordinal) || scenario.StartsWith("cover", StringComparison.Ordinal) ||
                scenario.StartsWith("drawing", StringComparison.Ordinal))
                leaked |= context.Request.Headers.ContainsKey("X-Document-Nonce") || context.Request.QueryString.HasValue;
            if (scenario.StartsWith("style", StringComparison.Ordinal))
                leaked |= context.Request.Headers.ContainsKey("X-Document-Nonce") ||
                    context.Request.Path != "/assets/main-1_a.css" || context.Request.QueryString.HasValue;
            context.Response.Headers.SetCookie = "example=wrong";
            if (scenario == "typeface-cut")
            {
                // The file breaks off after its first byte.
                (context.Response.ContentType, context.Response.ContentLength) = ("font/ttf", 3);
                await context.Response.Body.WriteAsync(new byte[] { 1 }, ct);
                await context.Response.Body.FlushAsync(ct);
                return;
            }
            var result = scenario switch {
                "script" => Results.Content("/* fixture */", "text/javascript"),
                "script-gone" => Results.NotFound(),
                _ when entry || scenario == "document" => Results.Content("<html></html>", "text/html"),
                "typeface" => Results.Bytes([1, 2, 3], "font/ttf"),
                "cover" => Results.Bytes([4, 5, 6], "image/webp"),
                "drawing" => Results.Bytes([7, 8, 9], "image/svg+xml"),
                "cover-wrong" or "typeface-wrong" or "drawing-wrong" => Results.Content("wrong asset", "text/html"),
                "style" => Results.Content("/* fixture */", "text/css"),
                "style-media" => Results.Content("not CSS", "text/javascript"),
                "style-redirect" => Results.Redirect("/assets/other.css"),
                "photo-frame" when context.Request.QueryString.Value == "?purpose=frame" => Results.Problem(statusCode: 404),
                "photo-404" => Results.Problem(statusCode: 404),
                "photo-503" => Results.Problem(statusCode: 503),
                "redirect" => Results.Redirect("/unexpected"),
                "wrong-media" => Results.Content("wrong content", "text/html"),
                _ => Results.Ok(new { available = true })
            };
            await result.ExecuteAsync(context);
        });
        await server.StartAsync(ct);
        var url = server.Urls.Single();
        bool render = entry || scenario is "script" or "script-gone" or "typeface-cut" or "cover" or "typeface" or "typeface-wrong" or "cover-wrong" or "unknown-font" or "document" or "style" or "style-media" or "style-redirect" ||
            scenario.Contains("drawing", StringComparison.Ordinal);
        const string closed = "http://127.0.0.1:1";
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, render ? url : closed, render ? closed : url));
        using var client = await host.Client();
        client.DefaultRequestHeaders.Add("Cookie", "example=private");
        client.DefaultRequestHeaders.Add("X-CSRF-Token", "private");
        client.DefaultRequestHeaders.Add("Authorization", "Bearer private");
        client.DefaultRequestHeaders.Add("X-Forwarded-For", "192.0.2.1");
        client.DefaultRequestHeaders.Add("User-Agent", "private-reader/1.0");
        client.DefaultRequestHeaders.Add("Referer", "https://127.0.0.1/private");
        var path = scenario switch {
            _ when entry => scenario,
            "document" => "/account",
            "style" or "style-media" or "style-redirect" => "/assets/main-1_a.css",
            "style-map" => "/assets/main-1_a.css.map",
            "script" or "script-gone" => "/assets/main-1_a.js",
            "typeface" or "typeface-wrong" or "typeface-cut" => "/assets/plex-2_test55.ttf",
            "cover" or "cover-wrong" => "/assets/hero-A_123456.webp",
            "unknown-font" => "/assets/other-2_test55.ttf",
            "drawing" or "drawing-wrong" => "/assets/stars-C6qu89il.svg",
            // Only the drawing that the pages name passes. Another one has no route.
            "unknown-drawing" => "/assets/other-C6qu89il.svg",
            "private-query" => "/api/v1/products?email=fixture&token=private",
            "campaign-query" => "/api/v1/search?q=fixture&utm_source=mail",
            _ when scenario.StartsWith("photo-", StringComparison.Ordinal) =>
                "/media/products/fixture/" + new string('a', 64) + ".jpg" + (scenario switch {
                    "photo-frame" => "?purpose=frame", "photo-extra" => "?purpose=frame&lang=tr",
                    "photo-duplicate" => "?purpose=frame&purpose=frame", "photo-sort" => "?sort=name", _ => ""
                }),
            "missing" => "/api/v1/unknown",
            _ => "/api/v1/products"
        };
        using var response = scenario switch {
            "private-body" => await client.PostAsJsonAsync("comparisons", new { ids = new[] {"a", "b"}, token = "private" }, ct),
            "invalid-selection" => await client.PostAsJsonAsync("comparisons", new { ids = new[] {"a", "a"} }, ct),
            _ => await client.GetAsync(path, ct)
        };
        var expected = moved ? 302 : scenario switch {
            "private-query" or "campaign-query" or "photo-extra" or "photo-duplicate" or "photo-sort" => 400, "private-body" or "invalid-selection" => 422,
            "missing" or "unknown-font" or "unknown-drawing" or "style-map" or "script-gone" or "photo-404" or "photo-frame" => 404, "photo-503" or "typeface-cut" => 503,
            "cover-wrong" or "typeface-wrong" or "drawing-wrong" or "style-redirect" or "style-media" or "redirect" or "wrong-media" => 502, _ => 200
        };
        Assert.Equal(expected, (int)response.StatusCode);
        // Only a built file that arrived is kept.
        Assert.Equal(scenario is "script" or "style" or "typeface" or "cover" or "drawing" ? "public, max-age=31536000, immutable" : "private, no-store",
            response.Headers.NonValidated["Cache-Control"].ToString());
        Assert.Equal(moved || scenario is "missing" or "unknown-font" or "unknown-drawing" or "style-map" or "private-query" or "campaign-query" or "photo-extra" or "photo-duplicate" or "photo-sort" or "private-body" or "invalid-selection" ? 0 : 1, calls);
        Assert.False(leaked);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        Assert.False(response.Headers.Contains("Link"));
        using var arrived = moved ? await client.GetAsync(response.Headers.Location, ct) : null;
        if (moved)
        {
            // The answer names the clean address only, and that address opens the page.
            Assert.Equal(clean, response.Headers.Location?.OriginalString);
            Assert.Equal(0, response.Content.Headers.ContentLength);
            Assert.Equal(200, (int)arrived!.StatusCode);
            Assert.Equal(1, calls);
            Assert.False(leaked);
        }
        if (entry || scenario == "document")
        {
            var policy = Assert.Single((arrived ?? response).Headers.GetValues("Content-Security-Policy"));
            Assert.Contains("font-src 'self'", policy.Split("; "));
            Assert.Contains("style-src 'self'", policy.Split("; "));
            Assert.DoesNotContain("unsafe-inline", policy);
            Assert.Contains("'strict-dynamic'", policy);
        }
        if (scenario is "cover" or "typeface" or "drawing")
        {
            Assert.Equal(scenario switch { "cover" => "image/webp", "drawing" => "image/svg+xml", _ => "font/ttf" },
                response.Content.Headers.ContentType?.MediaType);
            Assert.Equal(scenario switch { "cover" => new byte[] { 4, 5, 6 }, "drawing" => new byte[] { 7, 8, 9 }, _ => new byte[] { 1, 2, 3 } },
                await response.Content.ReadAsByteArrayAsync(ct));
        }
        if (scenario == "style")
        {
            Assert.Equal("text/css", response.Content.Headers.ContentType?.MediaType);
            Assert.Equal("/* fixture */", await response.Content.ReadAsStringAsync(ct));
        }
        if (expected >= 400 && scenario is not ("missing" or "unknown-font" or "unknown-drawing" or "style-map"))
        {
            Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
            Assert.Equal(expected, (int)(await response.Content.ReadFromJsonAsync<JsonNode>(ct))!["status"]!);
        }
        await server.StopAsync(ct);
    }

    // An open page asks with the tag of its last answer. The short answer passes, and no other status without a body does.
    [Theory]
    [InlineData("products", "W/\"same\"", 304, 304)]
    [InlineData("products", "W/\"old\"", 200, 200)]
    [InlineData("products", null, 200, 200)]
    [InlineData("products", null, 304, 502)]
    [InlineData("products", "long", 200, 200)]
    [InlineData("comparisons", "W/\"same\"", 412, 412)]
    [InlineData("comparisons", "W/\"old\"", 200, 200)]
    public async Task AShortQuestionGetsItsShortAnswer(string route, string? tag, int answer, int expected)
    {
        var ct = TestContext.Current.CancellationToken;
        if (tag == "long") tag = "W/\"" + new string('a', 80) + "\"";
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        string? heard = null;
        server.Run(async context => {
            heard = context.Request.Headers.IfNoneMatch;
            context.Response.Headers.ETag = "W/\"same\"";
            var result = answer switch { 200 => Results.Ok(new { available = true }), 412 => Results.Problem(statusCode: 412), _ => Results.StatusCode(answer) };
            await result.ExecuteAsync(context);
        });
        await server.StartAsync(ct);
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, "http://127.0.0.1:1", server.Urls.Single()));
        using var client = await host.Client();
        using var request = new HttpRequestMessage(route == "products" ? HttpMethod.Get : HttpMethod.Post, "/api/v1/" + route);
        if (route != "products") request.Content = JsonContent.Create(new { ids = new[] { "a", "b" } });
        if (tag != null) request.Headers.TryAddWithoutValidation("If-None-Match", tag);
        using var response = await client.SendAsync(request, ct);
        Assert.Equal(expected, (int)response.StatusCode);
        Assert.Equal(tag is { Length: <= 80 } ? tag : null, heard);
        if (expected is 200 or 304) Assert.Equal("W/\"same\"", response.Headers.ETag?.ToString());
        Assert.Equal("private, no-store", response.Headers.NonValidated["Cache-Control"].ToString());
        if (expected == 304) Assert.Empty(await response.Content.ReadAsByteArrayAsync(ct));
    }

    // An open page reads its list again through the gateway, so the number of its page has to reach the catalog service as it was written.
    [Theory]
    [InlineData("/api/v1/products?lang=tr&market=TR&shipTo=TR&currency=TRY&page=2", 200)]
    [InlineData("/api/v1/search?lang=tr&market=TR&shipTo=TR&currency=TRY&q=focal&page=2", 200)]
    [InlineData("/api/v1/products?lang=tr&market=TR&shipTo=TR&currency=TRY&pages=2", 400)]
    public async Task TheNumberOfAPageReachesTheCatalogService(string typed, int status)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        var heard = new List<string>();
        server.Run(context => {
            lock (heard) heard.Add(context.Request.Path + context.Request.QueryString.Value);
            return Results.Content("{}", "application/json").ExecuteAsync(context);
        });
        await server.StartAsync(ct);
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, "http://127.0.0.1:2", server.Urls.Single()));
        using var client = await host.Client();
        using var response = await client.GetAsync(typed, ct);
        Assert.Equal(status, (int)response.StatusCode);
        Assert.Equal(status == 200 ? new[] { typed } : [], heard);
        await server.StopAsync(ct);
    }

    // A page learns that no account opens from one header with one value. Nothing else gets it, and an open service sends none.
    [Theory]
    [InlineData(false, "/tr/register", "closed")]
    [InlineData(false, "/", "closed")]
    [InlineData(false, "/en/catalog?market=US&shipTo=US&currency=USD", "closed")]
    [InlineData(false, "/none", "closed")]
    [InlineData(false, "/assets/main-1_a.css", null)]
    [InlineData(false, "/api/v1/products", null)]
    [InlineData(true, "/tr/register", null)]
    [InlineData(true, "/", null)]
    public async Task OnlyAPageOfAClosedServiceLearnsThatNoAccountOpens(bool registration, string typed, string? said)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        var heard = new List<string?>();
        server.Run(context => {
            var values = context.Request.Headers["X-Document-Registration"];
            lock (heard) heard.Add(values.Count == 0 ? null : string.Join("|", values!));
            return Results.Content("", context.Request.Path.StartsWithSegments("/assets") ? "text/css" :
                context.Request.Path.StartsWithSegments("/api") ? "application/json" : "text/html",
                statusCode: context.Request.Path == "/lost" ? 404 : 200).ExecuteAsync(context);
        });
        await server.StartAsync(ct);
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false", registration: registration,
            routes: app => WebGateway.Map(app, server.Urls.Single(), "http://127.0.0.1:2"));
        using var client = await host.Client();
        using var request = new HttpRequestMessage(HttpMethod.Get, typed);
        request.Headers.TryAddWithoutValidation("Accept", "text/html");
        // A visitor cannot say it for the service.
        request.Headers.Add("X-Document-Registration", "closed");
        using var response = await client.SendAsync(request, ct);
        if (typed.StartsWith("/api", StringComparison.Ordinal)) Assert.Empty(heard);
        else Assert.Equal(new[] { said }, heard);
        await server.StopAsync(ct);
    }

    // typed address, the status and the Location of the page, the status the visitor gets.
    // A page may send a visitor on only to its own address with a query, and only a catalog, a product or a comparison may.
    [Theory]
    [InlineData("/tr/catalog", 302, "/tr/catalog?market=TR&shipTo=TR&currency=TRY", 302)]
    [InlineData("/en/products/fixture", 302, "/en/products/fixture?market=US&shipTo=US&currency=USD", 302)]
    [InlineData("/tr/compare?id=a&id=b", 302, "/tr/compare?id=a&id=b&market=TR&shipTo=TR&currency=TRY", 302)]
    [InlineData("/tr/catalog", 302, "https://example.invalid/tr/catalog?market=TR", 502)]
    [InlineData("/tr/catalog", 302, "//example.invalid/tr/catalog?market=TR", 502)]
    [InlineData("/tr/catalog", 302, "/tr/products/fixture?market=TR", 502)]
    [InlineData("/tr/catalog", 302, "/tr/catalogx?market=TR", 502)]
    [InlineData("/tr/catalog", 302, "/tr/catalog", 502)]
    [InlineData("/tr/catalog", 302, null, 502)]
    [InlineData("/tr/catalog", 301, "/tr/catalog?market=TR&shipTo=TR&currency=TRY", 502)]
    [InlineData("/tr/catalog", 307, "/tr/catalog?market=TR&shipTo=TR&currency=TRY", 502)]
    [InlineData("/tr/login", 302, "/tr/login?market=TR", 502)]
    [InlineData("/account", 302, "/account?verify=fixture", 502)]
    [InlineData("/", 302, "/?market=TR", 502)]
    public async Task APageSendsABareAddressOnlyToItself(string typed, int answer, string? place, int status)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        server.Run(context => {
            context.Response.StatusCode = answer;
            if (place != null) context.Response.Headers.Location = place;
            return Task.CompletedTask;
        });
        await server.StartAsync(ct);
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, server.Urls.Single(), "http://127.0.0.1:2"));
        using var client = await host.Client();
        using var response = await client.GetAsync(typed, ct);
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        // The visitor gets the address as the page wrote it, and no other answer carries one.
        Assert.Equal(status == 302 ? place : null, response.Headers.Location?.OriginalString);
        await server.StopAsync(ct);
    }

    // typed address, Accept, what the renderer answers, the fixed address it must be asked for (null: not asked), status.
    // The catalog row is a page the gateway knows: it is asked for itself.
    [Theory]
    [InlineData("/none", "text/html", "page", "/lost", 404)]
    [InlineData("/none/", "text/html", "page", "/lost", 404)]
    [InlineData("/de/login", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8", "page", "/lost", 404)]
    [InlineData("/de/LOGIN", "text/html", "page", "/lost", 404)]
    [InlineData("/de/catalog?market=TR", "text/html", "page", "/lost", 404)]
    [InlineData("/de/products/fixture", "text/html", "page", "/lost", 404)]
    [InlineData("/de/security", "text/html", "page", "/lost", 404)]
    [InlineData("/de/compare", "text/html", "page", "/lost", 404)]
    [InlineData("/TR/unknown", "text/html", "page", "/en/lost", 404)]
    [InlineData("/EN/unknown", "text/html", "page", "/en/lost", 404)]
    [InlineData("/de/unknown", "text/html", "page", "/en/lost", 404)]
    [InlineData("/de/products/fixture/more", "text/html", "page", "/en/lost", 404)]
    [InlineData("/account/more", "text/html", "page", "/en/lost", 404)]
    [InlineData("/en/unknown", "text/html", "page", "/en/lost", 404)]
    [InlineData("/tr/unknown?token=private&q=secret", "text/html", "page", "/tr/lost", 404)]
    [InlineData("/tr/products/fixture/more", "TEXT/HTML", "page", "/tr/lost", 404)]
    [InlineData("/en/catalog", "text/html", "page", "/en/catalog", 404)]
    [InlineData("/none", "application/json", "page", null, 404)]
    [InlineData("/none", "text/html;q=0, application/json", "page", null, 404)]
    [InlineData("//", "text/html", "page", null, 404)]
    [InlineData("/tr//", "text/html", "page", null, 404)]
    [InlineData("/de//login", "text/html", "page", null, 404)]
    [InlineData("/none", "*/*", "page", null, 404)]
    [InlineData("/none", null, "page", null, 404)]
    [InlineData("post:/none", "text/html", "page", null, 404)]
    [InlineData("/api/v1/unknown", "text/html", "page", null, 404)]
    [InlineData("/auth/unknown", "text/html", "page", null, 404)]
    [InlineData("/assets/unknown/file", "text/html", "page", null, 404)]
    [InlineData("/media/unknown", "text/html", "page", null, 404)]
    [InlineData("/api/v1/comparisons", "text/html", "page", null, 405)]
    [InlineData("/none", "text/html", "found", "/lost", 404)]
    [InlineData("/none", "text/html", "failed", "/lost", 404)]
    [InlineData("/none", "text/html", "json", "/lost", 404)]
    [InlineData("/none", "text/html", "closed", null, 404)]
    [InlineData("/none", "text/html", "slow", "/lost", 404)]
    [InlineData("/none", "text/html", "cut", "/lost", 404)]
    [InlineData("/none", "text/html", "stalled", "/lost", 404)]
    public async Task AnUnknownAddressGetsTheMissingPageAndKeepsItsWords(string typed, string? accept, string renderer,
        string? asked, int status)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        var seen = new List<string>();
        var names = new List<string>();
        server.Run(async context => {
            lock (names) names.AddRange(context.Request.Headers.Keys);
            // Everything the renderer could read about the request.
            lock (seen) seen.Add(context.Request.Path + context.Request.QueryString + " " +
                string.Join(" ", context.Request.Headers.Select(header => header.Key + "=" +
                    (header.Key == "X-Document-Nonce" ? "random" : header.Value))));
            if (renderer == "slow") await Task.Delay(Timeout.Infinite, context.RequestAborted);
            await (renderer switch {
                "found" => Results.Content("<html>found</html>", "text/html"),
                "failed" => Results.Content("<html>failed</html>", "text/html", statusCode: 500),
                "json" => Results.Problem(statusCode: 404),
                _ => Results.Content("<html>missing</html>", "text/html", statusCode: 404)
            }).ExecuteAsync(context);
        });
        await server.StartAsync(ct);
        // A renderer that announces a page and ends before it, or announces it and never sends it. Both come
        // after the headers, so the gateway has already taken the length of the page.
        using var cut = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        cut.Start();
        using var hold = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var announced = renderer is not ("cut" or "stalled") ? Task.CompletedTask : Task.Run(async () =>
        {
            using var peer = await cut.AcceptTcpClientAsync(ct);
            var lines = new List<string>();
            var reader = new StreamReader(peer.GetStream(), System.Text.Encoding.ASCII);
            for (string? line; !string.IsNullOrEmpty(line = await reader.ReadLineAsync(ct));) lines.Add(line);
            lock (seen) seen.Add(lines[0].Split(' ')[1] + " " + string.Join(" ", lines.Skip(1).Where(line =>
                !line.StartsWith("X-Document-Nonce:", StringComparison.OrdinalIgnoreCase))));
            lock (names) names.AddRange(lines.Skip(1).Select(line => line.Split(':')[0]));
            await peer.GetStream().WriteAsync(System.Text.Encoding.ASCII.GetBytes(
                "HTTP/1.1 404 Not Found\r\nContent-Type: text/html\r\nContent-Length: 4096\r\n\r\n"), ct);
            if (renderer == "cut") peer.Client.Shutdown(System.Net.Sockets.SocketShutdown.Send);
            // The stalled renderer keeps the line open until the test is over.
            else await Task.Delay(Timeout.Infinite, hold.Token).ContinueWith(_ => { }, TaskScheduler.Default);
        }, ct);
        var raw = "http://127.0.0.1:" + ((IPEndPoint)cut.LocalEndpoint).Port;
        var renderers = new Dictionary<string, string> { ["closed"] = "http://127.0.0.1:1", ["cut"] = raw, ["stalled"] = raw };
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, renderers.GetValueOrDefault(renderer, server.Urls.Single()), "http://127.0.0.1:2"));
        using var client = await host.Client();
        bool post = typed.StartsWith("post:", StringComparison.Ordinal);
        // A whole address: one that starts with two slashes is no relative address.
        using var request = new HttpRequestMessage(post ? HttpMethod.Post : HttpMethod.Get,
            client.BaseAddress!.GetLeftPart(UriPartial.Authority) + (post ? typed[5..] : typed));
        if (accept != null) request.Headers.TryAddWithoutValidation("Accept", accept);
        request.Headers.Add("Cookie", "example=private");
        request.Headers.Add("Referer", "https://127.0.0.1/tr/unknown?token=private");
        request.Headers.Add("User-Agent", "private-reader/1.0");
        request.Headers.Add("Accept-Language", "tr-TR");
        var started = System.Diagnostics.Stopwatch.StartNew();
        using var response = await client.SendAsync(request, ct);
        // A missing page waits three seconds for the renderer, for its headers and for its body alike. Other
        // pages wait fifteen. The client of this test gives up after five.
        Assert.InRange(started.Elapsed.TotalSeconds, renderer is "slow" or "stalled" ? 2 : 0, 9);
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.False(response.Headers.Contains("Location"));
        bool shown = asked != null && renderer == "page";
        if (asked == null) Assert.Empty(seen);
        else
        {
            var call = Assert.Single(seen);
            // The fixed address and no query. No word of the typed address, its query or the visitor's headers travels on.
            Assert.StartsWith(asked + " ", call);
            foreach (var word in new[] { "none", "unknown", "fixture", "more", "private", "secret", "market", "Cookie", "Referer", "/de" })
                Assert.DoesNotContain(word, call, StringComparison.OrdinalIgnoreCase);
            // The renderer gets its own address and the mark for its scripts. No header of the visitor is among them.
            Assert.Equal(new[] { "Host", "X-Document-Nonce" }, names.Order(StringComparer.Ordinal));
        }
        // An address the gateway did not take keeps the bare answer of the server.
        var media = shown ? "text/html" : asked != null || renderer == "closed" ? "application/problem+json" : null;
        if (status != 405) Assert.Equal(media, response.Content.Headers.ContentType?.MediaType);
        if (media == "application/problem+json")
            Assert.Equal(404, (int)(await response.Content.ReadFromJsonAsync<JsonNode>(ct))!["status"]!);
        await hold.CancelAsync();
        await announced.WaitAsync(TimeSpan.FromSeconds(5), ct);
        if (shown)
        {
            Assert.Equal("<html>missing</html>", await response.Content.ReadAsStringAsync(ct));
            var policy = Assert.Single(response.Headers.GetValues("Content-Security-Policy"));
            Assert.Contains("frame-src 'none'", policy.Split("; "));
            Assert.Contains("form-action 'self'", policy.Split("; "));
            Assert.Contains("'strict-dynamic'", policy);
            Assert.Equal("noindex", Assert.Single(response.Headers.GetValues("X-Robots-Tag")));
        }
        await server.StopAsync(ct);
    }

    // The setting opens the public pages alone. Each row names the page, the answer of the renderer and whether an open site shows it.
    [Theory]
    [InlineData("/", 200, true)]
    [InlineData("/en", 200, true)]
    [InlineData("/tr", 200, true)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY", 200, true)]
    [InlineData("/en/products/focal-bathys?market=US&shipTo=US&currency=USD", 200, true)]
    [InlineData("/en/products/focal-bathys?market=US&shipTo=US&currency=USD", 404, false)]
    [InlineData("/en/products/focal-bathys?market=US&shipTo=US&currency=USD", 503, false)]
    [InlineData("/en/products/focal-bathys?market=US&shipTo=US&currency=USD&sourceCurrency=EUR", 200, false)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY&brand=Focal", 200, false)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY&q=focal", 200, false)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY&after=next", 200, false)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY&page=2", 200, false)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY", 503, false)]
    [InlineData("/en/compare?market=US&shipTo=US&currency=USD", 200, false)]
    [InlineData("/account", 200, false)]
    [InlineData("/tr/login", 200, false)]
    [InlineData("/en/collection", 200, false)]
    [InlineData("/en/privacy", 200, false)]
    [InlineData("/none", 404, false)]
    public async Task OnlyPublicPagesOfAnOpenSiteMayBeFound(string typed, int status, bool found)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        server.Run(context => Results.Content("<html>page</html>", "text/html", statusCode: status).ExecuteAsync(context));
        await server.StartAsync(ct);
        foreach (var indexed in new[] { false, true })
        {
            await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
                routes: app => WebGateway.Map(app, server.Urls.Single(), "http://127.0.0.1:2", indexed: indexed));
            using var client = await host.Client();
            using var request = new HttpRequestMessage(HttpMethod.Get, typed);
            request.Headers.Add("Accept", "text/html");
            using var response = await client.SendAsync(request, ct);
            Assert.Equal((status, "<html>page</html>"), ((int)response.StatusCode, await response.Content.ReadAsStringAsync(ct)));
            Assert.Equal(indexed && found ? [] : ["noindex"], response.Headers.TryGetValues("X-Robots-Tag", out var tags) ? tags : []);
        }
        await server.StopAsync(ct);
    }

    // The player of a video review may open where a review stands, and nowhere else. Every other permission is the same on all of these pages.
    [Theory]
    [InlineData("/", 200, true)]
    [InlineData("/en", 200, true)]
    [InlineData("/tr", 200, true)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY", 200, true)]
    [InlineData("/en/catalog?market=US&shipTo=US&currency=USD&brand=Focal&page=2", 200, true)]
    [InlineData("/en/products/focal-bathys?market=US&shipTo=US&currency=USD", 200, true)]
    [InlineData("/en/products/focal-bathys?market=US&shipTo=US&currency=USD", 404, false)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY", 400, false)]
    [InlineData("/tr/catalog?market=TR&shipTo=TR&currency=TRY", 503, false)]
    [InlineData("/tr", 503, false)]
    [InlineData("/en/compare?market=US&shipTo=US&currency=USD", 200, false)]
    [InlineData("/none", 404, false)]
    public async Task OnlyAPageWithAReviewMayOpenItsPlayer(string typed, int status, bool plays)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        server.Run(context => Results.Content("<html>page</html>", "text/html", statusCode: status).ExecuteAsync(context));
        await server.StartAsync(ct);
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, server.Urls.Single(), "http://127.0.0.1:2"));
        using var client = await host.Client();
        using var request = new HttpRequestMessage(HttpMethod.Get, typed);
        request.Headers.Add("Accept", "text/html");
        using var response = await client.SendAsync(request, ct);
        Assert.Equal(status, (int)response.StatusCode);
        var policy = Assert.Single(response.Headers.GetValues("Content-Security-Policy")).Split("; ");
        Assert.StartsWith("form-action 'self'", Assert.Single(policy, part => part.StartsWith("form-action", StringComparison.Ordinal)));
        Assert.Equal(["default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
            "frame-src " + (plays ? "https://www.youtube-nocookie.com" : "'none'"), "style-src 'self'", "font-src 'self'", "connect-src 'self'", "img-src 'self'"],
            policy.Where(part => !part.StartsWith("script-src 'nonce-", StringComparison.Ordinal) && !part.StartsWith("form-action", StringComparison.Ordinal)));
        Assert.EndsWith(" 'strict-dynamic' 'self'", Assert.Single(policy, part => part.StartsWith("script-src", StringComparison.Ordinal)));
        await server.StopAsync(ct);
    }

    [Theory]
    [InlineData("https://catalog.example", "max-age=2592000")]
    [InlineData("https://localhost", null)]
    [InlineData("https://127.0.0.1", null)]
    public async Task ABrowserKeepsToHttpsOnTheSiteButNotOnThisComputer(string origin, string? said)
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false", configure: services => services.AddSingleton(new Uri(origin)),
            routes: app => WebGateway.Map(app, "http://127.0.0.1:1", "http://127.0.0.1:2"));
        using var client = await host.Client();
        client.DefaultRequestHeaders.Host = new Uri(origin).Authority;
        // No rule keeps a crawler from the pages that carry the header, so this address names nothing.
        using var response = await client.GetAsync("/robots.txt", ct);
        Assert.Equal(404, (int)response.StatusCode);
        Assert.Equal(said, response.Headers.TryGetValues("Strict-Transport-Security", out var values) ? Assert.Single(values) : null);
    }

    [Fact]
    public async Task OnlyAFewMissingPagesRenderAtOnce()
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        int renders = 0;
        bool broken = true;
        var full = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        server.Run(async context => {
            if (Volatile.Read(ref broken))
            {
                context.Abort();
                return;
            }
            if (Interlocked.Increment(ref renders) == WebGateway.LostRenders) full.SetResult();
            await release.Task.WaitAsync(context.RequestAborted);
            await Results.Content("<html>missing</html>", "text/html", statusCode: 404).ExecuteAsync(context);
        });
        await server.StartAsync(ct);
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, server.Urls.Single(), "http://127.0.0.1:2"));
        using var client = await host.Client();
        async Task<(int Status, string? Media)> Ask()
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, "/none");
            request.Headers.Add("Accept", "text/html");
            using var response = await client.SendAsync(request, ct);
            return ((int)response.StatusCode, response.Content.Headers.ContentType?.MediaType);
        }
        // A render that fails gives its place back.
        for (int failure = 0; failure < WebGateway.LostRenders; failure++)
            Assert.Equal((404, "application/problem+json"), await Ask());
        Volatile.Write(ref broken, false);
        var held = Enumerable.Range(0, WebGateway.LostRenders).Select(_ => Ask()).ToArray();
        await full.Task.WaitAsync(TimeSpan.FromSeconds(2), ct);
        // The next one gets the plain answer at once, and the renderer does not hear of it.
        var waited = System.Diagnostics.Stopwatch.StartNew();
        Assert.Equal((404, "application/problem+json"), await Ask());
        Assert.InRange(waited.ElapsedMilliseconds, 0, 800);
        Assert.Equal(WebGateway.LostRenders, renders);
        release.SetResult();
        Assert.All(await Task.WhenAll(held), answer => Assert.Equal((404, "text/html"), answer));
        // Every place is free again.
        Assert.All(await Task.WhenAll(Enumerable.Range(0, WebGateway.LostRenders).Select(_ => Ask())),
            answer => Assert.Equal((404, "text/html"), answer));
        Assert.Equal(2 * WebGateway.LostRenders, renders);
        await server.StopAsync(ct);
    }

    [Theory]
    [InlineData(null, true, "en")]
    [InlineData("192.0.2.1", true, "en")]
    [InlineData("127.0.0.1", false, "en")]
    [InlineData("127.0.0.1", true, "tr")]
    public async Task RootLanguageUsesOnlyTheConfiguredPeer(string? peer, bool enabled, string expected)
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var renderer = builder.Build();
        renderer.Run(async context =>
        {
            var headers = context.Request.Headers;
            string[] privateFields = [WebGateway.AddressHeader, "X-Client-Country", "X-Original-For", "X-Forwarded-For",
                "CF-IPCountry", "Accept-Language", "Cookie"];
            var invalid = privateFields.Any(headers.ContainsKey) || context.Request.QueryString.HasValue ||
                headers["X-Document-Nonce"].ToString().Length != 32;
            var value = invalid ? "unexpected forwarding" : context.Request.Path.Value + "|" + headers["X-Document-Language"].ToString();
            await Results.Content(value, "text/html").ExecuteAsync(context);
        });
        await renderer.StartAsync(ct);
        var edge = peer == null ? null : IPAddress.Parse(peer);
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            configure: services => services.AddSingleton(new AccessOptions(new byte[32], Edge: edge, Registration: true)),
            googleEnabled: false,
            routes: app => WebGateway.Map(app, renderer.Urls.Single(), "http://127.0.0.1:1", enabled));
        using var first = await host.Client();
        using var second = await host.Client();

        async Task Visit(HttpClient browser, string path, string? country, string language,
            string? address = "192.0.2.80", bool rewritten = false)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            void Add(string name, string value) => Assert.True(request.Headers.TryAddWithoutValidation(name, value));
            Add("X-Document-Language", language == "tr" ? "en" : "tr");
            Add("Accept-Language", language == "tr" ? "en-US" : "tr-TR");
            Add("CF-IPCountry", "TR");
            Add("X-Forwarded-For", "127.0.0.1");
            Add("Cookie", "selection=tr");
            if (rewritten) Add("X-Original-For", "127.0.0.1");
            if (address != null) foreach (var ip in address.Split(',')) Add(WebGateway.AddressHeader, ip);
            if (country != null) foreach (var code in country.Split(',')) Add("X-Client-Country", code);

            using var response = await browser.SendAsync(request, ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Null(response.Headers.Location);
            Assert.True(response.Headers.CacheControl?.Private);
            Assert.True(response.Headers.CacheControl?.NoStore);
            Assert.False(response.Headers.Contains("Set-Cookie"));
            Assert.False(response.Headers.Contains("X-Document-Language"));
            Assert.Equal(path.Split('?')[0] + "|" + language, await response.Content.ReadAsStringAsync(ct));
        }

        await Visit(first, "/", "TR", expected);
        await Visit(first, "/", "DE", "en");
        await Visit(first, "/", "tr", expected, "2001:db8::1");
        await Task.WhenAll(Visit(first, "/", "TR", expected), Visit(second, "/", "US", "en"));
        await Visit(second, "/", "TR", expected);
        await Visit(first, "/", null, "en");
        if (expected == "tr")
        {
            foreach (var code in new[] { "XX", "T1", "TUR", "TR,TR", "TR,US", "US,TR" })
                await Visit(first, "/", code, "en");
            foreach (var ip in new string?[] { null, "invalid", "192.0.2.1,192.0.2.2" })
                await Visit(first, "/", "TR", "en", ip);
            await Visit(first, "/", "TR", "en", rewritten: true);
            foreach (var path in new[] { "/tr", "/en", "/tr/login", "/en/login", "/tr/register?verify=google",
                "/en/register?verify=google", "/account", "/account?verify=google", "/account?factor=required" })
                await Visit(first, path, path.StartsWith("/tr", StringComparison.Ordinal) ? "DE" : "TR", "");
        }
        await renderer.StopAsync(ct);
    }

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UnixEpoch;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Theory]
    [InlineData("products/demo", 1)]
    [InlineData("comparisons", 1)]
    [InlineData("products", 1)]
    [InlineData("filters", 3)]
    [InlineData("products/demo/offers", 2)]
    [InlineData("products/demo/price-history", 300)]
    public async Task DisplayWindowEndsAtTheFirstRelevantDeadline(string route, int seconds)
    {
        var ct = TestContext.Current.CancellationToken;
        var clock = new Clock();
        var start = clock.Now;
        var model = new Variant("demo", "Fixture", "One", "in-ear");
        var hash = new string('a', 64);
        var photo = new ProductPhoto(model, hash, 1, new("/photo", 10, 10, "source", "credit", "license"),
            () => true, _ => throw new InvalidOperationException());
        var photos = new Dictionary<string, ProductPhoto> { [model.Id] = photo };
        var price = new Listing("shop", 1, new(model.Id, new("DE", "FR", "EUR"), 5, 1, 1, 1, true,
            start.AddMinutes(-30).AddSeconds(2)));
        var snapshot = new Snapshot(7, 3, [model, model with { Id = "other" }],
            System.Collections.Immutable.ImmutableDictionary<string, Grant>.Empty
                .Add(photo.GrantKey, new(1, ProductPhoto.Required, start.AddSeconds(1)))
                .Add("shop", new(1, Usage.Display | Usage.History, start.AddSeconds(4))), [price], [price]);
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, 0));
        await using var server = builder.Build();
        server.MapCatalog((_, _) => Task.FromResult(route is "products" or "filters"
            ? snapshot with { Window = new(["demo"], false, start.AddSeconds(3), [], []) }
            : snapshot), clock, () => photos);
        await server.StartAsync(ct);
        using var client = LoopbackClient.Create(new Uri(server.Urls.Single()));
        var url = "/api/v1/" + route + "?lang=en&market=DE&shipTo=FR&currency=EUR";
        using var response = route == "comparisons"
            ? await client.PostAsJsonAsync(url, new { ids = new[] { "demo", "other" } }, ct)
            : await client.GetAsync(url, ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = (await response.Content.ReadFromJsonAsync<JsonNode>(ct))!;
        Assert.Equal(start.AddSeconds(seconds), (DateTimeOffset?)body["displayUntil"]);
        if (route.EndsWith("/price-history", StringComparison.Ordinal)) Assert.Empty(body["data"]!.AsArray());
        if (route == "products/demo")
        {
            clock.Now = start.AddSeconds(1);
            var next = (await client.GetFromJsonAsync<JsonNode>(url, ct))!;
            Assert.Equal((long?)body["rightsVersion"], (long?)next["rightsVersion"]);
            Assert.NotNull(body["data"]!["photo"]);
            Assert.Null(next["data"]!["photo"]);
            Assert.Equal(start.AddSeconds(2), (DateTimeOffset?)next["displayUntil"]);
        }
        await server.StopAsync(ct);
    }
}
