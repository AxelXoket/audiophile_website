using Catalog.Http;
using System.Security.Cryptography;

namespace Catalog.Accounts;

// Only the catalog and the document renderer are upstreams. Identity and SSE stay here.
internal static class WebGateway
{
    private static Uri Local(string? value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme != "http" ||
            uri.Host != "127.0.0.1" || uri.Port == 0 || value.TrimEnd('/') != uri.GetLeftPart(UriPartial.Authority))
            throw new InvalidOperationException("Expected a numeric loopback HTTP origin.");
        return uri;
    }

    internal static void Map(WebApplication app, string? renderer, string? catalog)
    {
        if (renderer == null && catalog == null) return;
        var pages = Local(renderer);
        var products = Local(catalog);
        if (pages == products) throw new InvalidOperationException("Use separate upstream ports.");

        app.Use((context, next) =>
        {
            context.Items[typeof(WebGateway)] = true;
            return next(context);
        });

        var client = new HttpClient(new SocketsHttpHandler
        {
            UseCookies = false, AllowAutoRedirect = false, UseProxy = false,
            ConnectTimeout = TimeSpan.FromSeconds(3), PooledConnectionLifetime = TimeSpan.FromMinutes(2),
            MaxConnectionsPerServer = 64, ActivityHeadersPropagator = null
        });
        app.Lifetime.ApplicationStopped.Register(client.Dispose);

        foreach (var path in new[] { "/", "/en", "/tr", "/en/catalog", "/tr/catalog", "/account" })
            app.MapGet(path, (HttpContext http) => Forward(http, pages, path, "html"));
        foreach (var language in new[] { "en", "tr" })
        {
            app.MapGet("/" + language + "/products/{id}", (HttpContext http, string id) =>
                Safe(id) ? Forward(http, pages, "/" + language + "/products/" + id, "html") : Missing(http));
            app.MapGet("/" + language + "/compare", (HttpContext http) =>
                Forward(http, pages, "/" + language + "/compare", "html"));
        }
        app.MapGet("/assets/{file}", (HttpContext http, string file) =>
            !Safe(file) ? Missing(http) :
            Asset(file, "hero-", ".png") ? Forward(http, pages, "/assets/" + file, "cover") :
            Asset(file, "space-", ".ttf") || Asset(file, "plex-", ".ttf") ? Forward(http, pages, "/assets/" + file, "font") :
            file.EndsWith(".js", StringComparison.Ordinal) ? Forward(http, pages, "/assets/" + file, "script") :
            file.EndsWith(".css", StringComparison.Ordinal) ? Forward(http, pages, "/assets/" + file, "style") :
            Missing(http));
        foreach (var route in new[] { "products", "search", "filters" })
            app.MapGet("/api/v1/" + route, (HttpContext http) => Forward(http, products, "/api/v1/" + route));
        foreach (var suffix in new[] { "", "/offers", "/price-history", "/measurements" })
            app.MapGet("/api/v1/products/{id}" + suffix, (HttpContext http, string id) =>
                Safe(id) ? Forward(http, products, "/api/v1/products/" + id + suffix) : Missing(http));
        app.MapPost("/api/v1/comparisons", (HttpContext http) => Forward(http, products, "/api/v1/comparisons"));
        app.MapGet("/media/products/{id}/{hash}.jpg", (HttpContext http, string id, string hash) =>
            Safe(id) && hash.Length == 64 && hash.All(char.IsAsciiHexDigit)
                ? Forward(http, products, "/media/products/" + id + "/" + hash + ".jpg", "jpeg") : Missing(http));

        static Task Missing(HttpContext http) => Results.Problem(statusCode: 404).ExecuteAsync(http);
        static bool Asset(string file, string prefix, string suffix) =>
            file.Length == prefix.Length + 8 + suffix.Length && file.StartsWith(prefix, StringComparison.Ordinal) &&
            file.EndsWith(suffix, StringComparison.Ordinal) && !file.AsSpan(prefix.Length, 8).Contains('.');
        static bool Safe(string segment) => segment.Length is > 0 and <= 200 &&
            segment[0] != '.' && segment.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.');

        async Task Forward(HttpContext http, Uri target, string path, string kind = "json")
        {
            var request = http.Request;
            var response = http.Response;
            var post = HttpMethods.IsPost(request.Method);
            var compare = kind == "html" && path.EndsWith("/compare", StringComparison.Ordinal);
            var detail = kind == "html" && path.Contains("/products/", StringComparison.Ordinal);
            if (request.Query.Keys.Any(key => key is not ("market" or "shipTo" or "currency" or
                "brand" or "form" or "driver" or "enclosure" or "maxWeight" or "maxTotal" or
                "inStock" or "sort" or "limit" or "after" or "q") &&
                !(kind == "jpeg" && request.QueryString.Value == "?purpose=frame") &&
                !(kind == "json" && key is "lang" or "sourceCurrency") &&
                !(compare && key == "id") && !(detail && key == "sourceCurrency") &&
                !(path == "/account" && key is "verify" or "factor")))
            {
                await Results.Problem(statusCode: 400).ExecuteAsync(http);
                return;
            }
            var query = kind == "jpeg" && request.QueryString.Value == "?purpose=frame" || kind == "json" || detail || compare || path.EndsWith("/catalog", StringComparison.Ordinal)
                ? request.QueryString.ToUriComponent() : "";
            using var message = new HttpRequestMessage(post ? HttpMethod.Post : HttpMethod.Get, new Uri(target, path + query));
            if (post)
            {
                try
                {
                    var ids = await ComparisonBody.ReadIds(request);
                    message.Content = JsonContent.Create(new { ids });
                }
                catch (BadHttpRequestException error)
                {
                    await Results.Problem(statusCode: error.StatusCode).ExecuteAsync(http);
                    return;
                }
            }
            var nonce = kind == "html" ? Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)) : null;
            if (nonce != null) message.Headers.Add("X-Document-Nonce", nonce);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
            timeout.CancelAfter(TimeSpan.FromSeconds(15));
            using var result = await client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            var media = result.Content.Headers.ContentType;
            var status = (int)result.StatusCode;
            if (status >= 400 && kind != "html")
            {
                if (result.Headers.RetryAfter != null) response.Headers.RetryAfter = result.Headers.RetryAfter.ToString();
                await Results.Problem(statusCode: status).ExecuteAsync(http);
                return;
            }

            bool allowed = kind switch
            {
                "html" => media?.MediaType == "text/html" && status is 200 or 400 or 404 or 409 or 503,
                "script" => media?.MediaType is "application/javascript" or "text/javascript" && status == 200,
                "cover" => media?.MediaType == "image/png" && status == 200,
                "font" => media?.MediaType == "font/ttf" && status == 200,
                "style" => media?.MediaType == "text/css" && status == 200,
                "jpeg" => media?.MediaType == "image/jpeg" && status == 200 && result.Headers.Contains("Link"),
                _ => media?.MediaType == "application/json" && status == 200
            };
            if (!allowed)
            {
                await Results.Problem(statusCode: 502).ExecuteAsync(http);
                return;
            }
            response.StatusCode = status;
            response.ContentType = media!.ToString();
            response.ContentLength = result.Content.Headers.ContentLength;
            if (kind == "jpeg") response.Headers.Link = result.Headers.GetValues("Link").ToArray();
            if (nonce != null)
            {
                var login = path == "/account";
                var forms = login ? "'self' https://accounts.google.com" : "'self'";
                var frames = login ? "https://challenges.cloudflare.com" :
                    status == 200 && path.Contains("/products/", StringComparison.Ordinal)
                        ? "https://www.youtube-nocookie.com" : "'none'";
                response.Headers.ContentSecurityPolicy = $"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; " +
                    $"form-action {forms}; frame-src {frames}; script-src 'nonce-{nonce}' 'strict-dynamic' 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'";
                response.Headers["X-Robots-Tag"] = "noindex";
            }
            await result.Content.CopyToAsync(response.Body, timeout.Token);
        }
    }
}
