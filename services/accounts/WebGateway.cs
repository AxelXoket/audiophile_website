using Catalog.Http;
using Microsoft.Net.Http.Headers;
using System.Net;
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

    internal const string CountryHeader = "X-Client-Country";
    // Cloudflare refuses a rule that sets a common name for the address of a visitor, so this one is of its own.
    internal const string AddressHeader = "X-Visitor-Address";
    private static readonly string[] Areas = ["account", "login", "register", "collection", "premium", "research",
        "assistant", "watches", "notifications", "history", "privacy", "security"];

    /// <summary>Missing pages that may render at once. The next one gets the plain answer.</summary>
    internal const int LostRenders = 8;

    // The page router keeps an empty part of an address and the routes here drop it, so such an address
    // stays with the plain answer.
    private static bool Document(HttpRequest request) => HttpMethods.IsGet(request.Method) &&
        !request.Path.Value!.Contains("//", StringComparison.Ordinal) &&
        !new[] { "/api", "/auth", "/assets", "/media" }.Any(area => request.Path.StartsWithSegments(area)) &&
        MediaTypeHeaderValue.TryParseList(request.Headers.Accept, out var wanted) &&
        wanted.Any(type => type.Quality != 0 && type.MediaType.Equals("text/html", StringComparison.OrdinalIgnoreCase));

    // The page script matches the typed address again in the browser, so the fixed address must fail in the
    // same route: a known language has its own page, a page-shaped address under any other first word fails
    // the language check, and the rest is an address no route knows.
    private static string LostAddress(PathString typed)
    {
        var parts = typed.Value!.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length > 0 && parts[0] is "en" or "tr") return "/" + parts[0] + "/lost";
        bool Named(string word) => parts[1].Equals(word, StringComparison.OrdinalIgnoreCase);
        return parts.Length == 1 || parts.Length == 2 && (Named("catalog") || Named("compare") || Areas.Any(Named)) ||
            parts.Length == 3 && Named("products") ? "/lost" : "/en/lost";
    }

    private static string InitialLanguage(HttpContext http, IPAddress? edge)
    {
        var peer = http.Connection.RemoteIpAddress;
        if (peer?.IsIPv4MappedToIPv6 == true) peer = peer.MapToIPv4();
        if (edge is null || !edge.Equals(peer)) return "en";

        // Only an explicitly configured edge may replace visitor-supplied country information.
        var headers = http.Request.Headers;
        var client = headers[AddressHeader];
        if (headers.ContainsKey("X-Original-For") || client.Count != 1 || !IPAddress.TryParse(client[0], out _))
            return "en";
        var country = headers[CountryHeader];
        return country.Count == 1 && string.Equals(country[0], "TR", StringComparison.OrdinalIgnoreCase) ? "tr" : "en";
    }

    internal static void Map(WebApplication app, string? renderer, string? catalog, bool useEdgeCountry = false, bool indexed = false)
    {
        if (renderer == null && catalog == null) return;
        var access = app.Services.GetRequiredService<AccessOptions>();
        var edge = useEdgeCountry ? access.Edge : null;
        var pages = Local(renderer);
        var products = Local(catalog);
        if (pages == products) throw new InvalidOperationException("Use separate upstream ports.");

        var client = new HttpClient(new SocketsHttpHandler
        {
            UseCookies = false, AllowAutoRedirect = false, UseProxy = false,
            ConnectTimeout = TimeSpan.FromSeconds(3), PooledConnectionLifetime = TimeSpan.FromMinutes(2),
            MaxConnectionsPerServer = 64, ActivityHeadersPropagator = null
        });
        app.Lifetime.ApplicationStopped.Register(client.Dispose);
        // A missing address costs a render, so few run at once and none waits long. Real pages keep the renderer.
        var rendering = new SemaphoreSlim(LostRenders);
        app.Use((context, next) =>
        {
            context.Items[typeof(WebGateway)] = true;
            // No route knows this address. A known one asked with another method keeps its own answer.
            return context.GetEndpoint() == null && Document(context.Request) ? Lost(context) : next(context);
        });

        foreach (var path in new[] { "/", "/en", "/tr", "/en/catalog", "/tr/catalog", "/account" })
            app.MapGet(path, (HttpContext http) => Forward(http, pages, path, "html"));
        foreach (var language in new[] { "en", "tr" })
        {
            foreach (var area in Areas)
            {
                var destination = "/" + language + "/" + area;
                app.MapGet(destination, (HttpContext http) => Forward(http, pages, destination, "html", accountPage: true));
            }
            app.MapGet("/" + language + "/products/{id}", (HttpContext http, string id) =>
                Safe(id) ? Forward(http, pages, "/" + language + "/products/" + id, "html") : Missing(http));
            app.MapGet("/" + language + "/compare", (HttpContext http) =>
                Forward(http, pages, "/" + language + "/compare", "html"));
        }
        app.MapGet("/assets/{file}", (HttpContext http, string file) =>
            !Safe(file) ? Missing(http) :
            Asset(file, "hero-", ".webp") ? Forward(http, pages, "/assets/" + file, "cover") :
            Asset(file, "space-", ".ttf") || Asset(file, "plex-", ".ttf") ? Forward(http, pages, "/assets/" + file, "font") :
            Asset(file, "stars-", ".svg") ? Forward(http, pages, "/assets/" + file, "drawing") :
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

        // The page for a missing address answers with 404 and with nothing the visitor typed: no path, no query.
        // Any other answer from the renderer, or none, leaves the plain 404.
        async Task Lost(HttpContext http)
        {
            if (!rendering.Wait(0))
            {
                await Missing(http);
                return;
            }
            try { await Forward(http, pages, LostAddress(http.Request.Path), "html", lost: true); }
            catch (Exception error) when (!http.Response.HasStarted && error is HttpRequestException or OperationCanceledException)
            {
                // The length of the page that never arrived.
                http.Response.ContentLength = null;
                await Missing(http);
            }
            finally { rendering.Release(); }
        }

        async Task Forward(HttpContext http, Uri target, string path, string kind = "json", bool accountPage = false,
            bool lost = false)
        {
            var request = http.Request;
            var response = http.Response;
            var post = HttpMethods.IsPost(request.Method);
            var compare = kind == "html" && path.EndsWith("/compare", StringComparison.Ordinal);
            var detail = kind == "html" && path.Contains("/products/", StringComparison.Ordinal);
            // The pages that read a market: a catalog, a product and a comparison.
            var list = kind == "html" && path.EndsWith("/catalog", StringComparison.Ordinal);
            var priced = detail || compare || list;
            bool Read(string key) => key is "market" or "shipTo" or "currency" or
                "brand" or "form" or "driver" or "enclosure" or "connection" or "maxWeight" or "maxTotal" or
                "inStock" or "sort" or "limit" or "after" or "q" ||
                kind == "json" && key is "lang" or "sourceCurrency" || (kind == "json" || list) && key == "page" ||
                compare && key == "id" || detail && key == "sourceCurrency" ||
                path == "/account" && key is "verify" or "factor" ||
                path is "/en/register" or "/tr/register" or "/en/login" or "/tr/login" && key == "verify" && request.Query[key] == "google";
            if (!lost && (kind == "jpeg" ? !PhotoRequest.Valid(request.QueryString) : !request.Query.Keys.All(Read)))
            {
                // A shared or campaign link adds words no page reads. The page then opens at its own address, the API still refuses.
                if (kind == "html") response.Redirect(path + QueryString.Create(request.Query.Where(pair => Read(pair.Key))));
                else await Results.Problem(statusCode: 400).ExecuteAsync(http);
                return;
            }
            var query = kind is "jpeg" or "json" || priced ? request.QueryString.ToUriComponent() : "";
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
            // A page asks with the tag of its last answer whether the catalog still says the same.
            if (kind == "json" && request.Headers.IfNoneMatch is [{ Length: > 0 and <= 80 } known])
                message.Headers.TryAddWithoutValidation("If-None-Match", known);
            var nonce = kind == "html" ? Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)) : null;
            if (nonce != null) message.Headers.Add("X-Document-Nonce", nonce);
            // A page draws no way to a new account while none opens. The header has this one value or is absent.
            if (nonce != null && !access.Registration) message.Headers.Add("X-Document-Registration", "closed");
            if (path == "/") message.Headers.Add("X-Document-Language", InitialLanguage(http, edge));
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
            timeout.CancelAfter(TimeSpan.FromSeconds(lost ? 3 : 15));
            using var result = await client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            var media = result.Content.Headers.ContentType;
            var status = (int)result.StatusCode;
            if (lost && (media?.MediaType != "text/html" || status != 404))
            {
                await Missing(http);
                return;
            }
            // A page that reads a market sends an address without one on to the home market.
            // Only the same path with a query passes, so a page cannot send a reader anywhere else. The header is read
            // as written: on Linux a parsed address that starts with a slash becomes a file address.
            if (priced && status == 302 && result.Headers.NonValidated.TryGetValues("Location", out var places) &&
                places.Count == 1 && places.ToString() is var place && place.StartsWith(path + "?", StringComparison.Ordinal))
            {
                response.Redirect(place);
                return;
            }
            if (status >= 400 && kind != "html")
            {
                if (result.Headers.RetryAfter != null) response.Headers.RetryAfter = result.Headers.RetryAfter.ToString();
                await Results.Problem(statusCode: status).ExecuteAsync(http);
                return;
            }

            if (kind == "json")
            {
                if (result.Headers.ETag is { } tag) response.Headers.ETag = tag.ToString();
                if (status == 304 && message.Headers.IfNoneMatch.Count != 0)
                {
                    response.StatusCode = status;
                    return;
                }
            }
            bool allowed = kind switch
            {
                "html" => media?.MediaType == "text/html" && status is 200 or 400 or 404 or 409 or 500 or 503,
                "script" => media?.MediaType is "application/javascript" or "text/javascript" && status == 200,
                "cover" => media?.MediaType == "image/webp" && status == 200,
                "font" => media?.MediaType == "font/ttf" && status == 200,
                "drawing" => media?.MediaType == "image/svg+xml" && status == 200,
                "style" => media?.MediaType == "text/css" && status == 200,
                "jpeg" => media?.MediaType == "image/jpeg" && status == 200 && result.Headers.Contains("Link"),
                _ => media?.MediaType == "application/json" && status == 200
            };
            if (!allowed)
            {
                FailureLog.Of(http).Write(http, 502, cause: "upstream " + status);
                await Results.Problem(statusCode: 502).ExecuteAsync(http);
                return;
            }
            // The name of a built file carries a code of its content, so a browser keeps the file. It has to be whole before its
            // answer starts, because nothing could take back the answer of a part.
            if (path.StartsWith("/assets/", StringComparison.Ordinal))
            {
                await result.Content.LoadIntoBufferAsync(timeout.Token);
                response.Headers.CacheControl = "public, max-age=31536000, immutable";
            }
            response.StatusCode = status;
            response.ContentType = media!.ToString();
            response.ContentLength = result.Content.Headers.ContentLength;
            if (kind == "jpeg") response.Headers.Link = result.Headers.GetValues("Link").ToArray();
            if (nonce != null)
            {
                var login = path == "/account" || accountPage;
                var forms = login ? "'self' https://accounts.google.com" : "'self'";
                var home = path is "/" or "/en" or "/tr";
                // A video review plays in its place: on a product and in a card or a window over a page of cards.
                var frames = login ? "https://challenges.cloudflare.com" :
                    status == 200 && (detail || list || home) ? "https://www.youtube-nocookie.com" : "'none'";
                response.Headers.ContentSecurityPolicy = $"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; " +
                    $"form-action {forms}; frame-src {frames}; script-src 'nonce-{nonce}' 'strict-dynamic' 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'";
                // Search engines may keep the home page, the whole catalog and a product that exists. An address with a filter
                // shows a part of the catalog again, and every other page belongs to an account, a comparison or a fault.
                if (!indexed || status != 200 || compare || !(priced || home) ||
                    !request.Query.Keys.All(key => key is "market" or "shipTo" or "currency"))
                    response.Headers["X-Robots-Tag"] = "noindex";
            }
            await result.Content.CopyToAsync(response.Body, timeout.Token);
        }
    }
}
