using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Xunit;

namespace Catalog.Tests;

public class WebGatewayTests
{
    [Theory]
    [InlineData("document")]
    [InlineData("catalog")]
    [InlineData("private-query")]
    [InlineData("private-body")]
    [InlineData("invalid-selection")]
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
        int calls = 0;
        bool leaked = false;
        server.Run(async context => {
            Interlocked.Increment(ref calls);
            leaked = context.Request.Headers.Keys.Any(key => key is "Authorization" or "Cookie" or "X-CSRF-Token" or "X-Forwarded-For");
            context.Response.Headers.SetCookie = "example=wrong";
            var result = scenario switch {
                "document" => Results.Content("<html></html>", "text/html"),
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
        bool render = scenario is "document" or "private-query";
        const string closed = "http://127.0.0.1:1";
        await using var host = new AccountHost("Host=127.0.0.1;Port=1;Pooling=false",
            routes: app => WebGateway.Map(app, render ? url : closed, render ? closed : url));
        using var client = await host.Client();
        client.DefaultRequestHeaders.Add("Cookie", "example=private");
        client.DefaultRequestHeaders.Add("X-CSRF-Token", "private");
        client.DefaultRequestHeaders.Add("Authorization", "Bearer private");
        client.DefaultRequestHeaders.Add("X-Forwarded-For", "192.0.2.1");
        var path = scenario switch {
            "document" => "/account",
            "private-query" => "/tr/catalog?email=fixture&token=private",
            "photo-404" or "photo-503" => "/media/products/fixture/" + new string('a', 64) + ".jpg",
            "missing" => "/api/v1/unknown",
            _ => "/api/v1/products"
        };
        using var response = scenario switch {
            "private-body" => await client.PostAsJsonAsync("comparisons", new { ids = new[] {"a", "b"}, token = "private" }, ct),
            "invalid-selection" => await client.PostAsJsonAsync("comparisons", new { ids = new[] {"a", "a"} }, ct),
            _ => await client.GetAsync(path, ct)
        };
        var expected = scenario switch {
            "private-query" => 400, "private-body" or "invalid-selection" => 422,
            "missing" or "photo-404" => 404, "photo-503" => 503, "redirect" or "wrong-media" => 502, _ => 200
        };
        Assert.Equal(expected, (int)response.StatusCode);
        Assert.Equal(scenario is "missing" or "private-query" or "private-body" or "invalid-selection" ? 0 : 1, calls);
        Assert.False(leaked);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        Assert.False(response.Headers.Contains("Link"));
        if (expected >= 400 && scenario != "missing")
        {
            Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
            Assert.Equal(expected, (int)(await response.Content.ReadFromJsonAsync<JsonNode>(ct))!["status"]!);
        }
        await server.StopAsync(ct);
    }
}
