using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Catalog.Contracts;
using Catalog.PublicApi;
using Microsoft.AspNetCore.WebUtilities;
using static Check;

public static class ApiChecks
{
    private const string Query = "?lang=tr&market=DE&shipTo=FR&currency=EUR";
    private const string Detail = "products/ananda-stealth";
    private const string Offers = Detail + "/offers";
    private const string History = Detail + "/price-history";

    public static async Task Run()
    {
        var clock = new TestClock();
        var source = DemoServer.Seed(clock.Now);
        await Case("cost_and_rights", () =>
        {
            var original = source.Read(clock.Now);
            var row = original.Listings.Single(l => l.Quote.VariantId == "s12-pro");
            var grant = original.Grants[row.Source];
            Offer[] Read(Grant active, Quote quote, bool history = false, bool search = false)
            {
                var snapshot = original with
                {
                    Grants = original.Grants.SetItem(row.Source, active),
                    Listings = [row with { Quote = quote }]
                };
                var view = new CatalogView(snapshot, new("tr", "DE", "FR", "EUR"), clock.Now, search);
                return view.Offers(quote.VariantId, history).ToArray();
            }
            var display = grant with { Allowed = Usage.Display };
            var full = grant with { Allowed = Usage.Display | Usage.Search | Usage.Notify };
            That(Read(display, row.Quote, history: true).Length == 0);
            That(Read(full, row.Quote, search: true).Single().AlertEligible);
            That(Read(full with { Version = grant.Version + 1 }, row.Quote).Length == 0);
            That(Read(full with { ExpiresAt = clock.Now }, row.Quote).Length == 0);
            That(!Read(full, row.Quote with { Stock = 0 }).Single().AlertEligible);
            That(Read(full, row.Quote with { Tax = null }).Single().Total == null);
            That(Read(full, row.Quote with { Shipping = null }).Single().Total == null);
            That(Read(full, row.Quote with { DeliveryConfirmed = false }).Single().Total == null);
            return Task.CompletedTask;
        });
        await Case("reference_price", () =>
        {
            var original = source.Read(clock.Now);
            var row = original.Listings.Single(l => l.Quote.VariantId == "s12-pro");
            var rate = new ReferenceRate("rates", 1, "https://rates.example/day", new string('a', 64),
                "EUR", "TRY", 2, 0.1m, clock.Now, clock.Now.AddHours(1), clock.Now.AddDays(1));
            var query = new CatalogQuery("en", "DE", "FR", "TRY") { SourceCurrency = "EUR" };
            Offer Estimate(Quote quote, ReferenceRate? reference)
            {
                var snapshot = original with { Listings = [row with { Quote = quote, Reference = reference }] };
                return new CatalogView(snapshot, query, clock.Now).Offers(quote.VariantId).Single();
            }

            var item = row.Quote with { Price = 0.05m, Shipping = 0.05m, Tax = 0m };
            var offer = Estimate(item, rate);
            That(offer is { Total: 0.10m, AlertEligible: false, Estimate: { Price: 0m, Total: 0.01m } });
            That(Estimate(item with { Price = 0.15m }, rate).Estimate!.Price == 0.02m);
            That(Estimate(item with { Price = 0.0500000000000000000000000001m }, rate).Estimate!.Price == 0.01m);
            That(Estimate(item with { Price = 0.0499999999999999999999999999m }, rate).Estimate!.Price == 0);
            That(Estimate(item with { Price = 15 }, rate with { Digits = 0 }).Estimate!.Price == 2);
            That(Estimate(item with { Price = 1000000000m },
                rate with { Digits = 4, Multiplier = 1000000m }).Estimate!.Price == 1000000000000000m);
            foreach (var missing in new[] { item with { Tax = null }, item with { Shipping = null },
                item with { DeliveryConfirmed = false } })
                That(Estimate(missing, rate) is { Total: null, Estimate: { Price: 0m, Total: null } });

            foreach (var invalid in new ReferenceRate?[] { null, rate with { FromCurrency = "USD" },
                rate with { ToCurrency = "USD" }, rate with { PublishedAt = clock.Now.AddTicks(1) },
                rate with { ValidUntil = clock.Now }, rate with { ExpiresAt = clock.Now },
                rate with { Multiplier = 0 }, rate with { Multiplier = 1000000.1m },
                rate with { Digits = -1 }, rate with { Digits = 5 } })
                That(Estimate(item, invalid) is { Total: 0.10m, Estimate: { Price: null, Total: null, Rate: null } });
            return Task.CompletedTask;
        });
        await Case("catalog_text_scope", () =>
        {
            var active = source.Read(clock.Now);
            var variant = active.Variants[0];
            var note = new CatalogText(variant.Id, "v1", "en", "description", "Open fit", "notes",
                "https://notes.invalid/product", "license", new('a', 64), clock.Now.AddHours(-1), clock.Now.AddTicks(1));
            var snapshot = active with { Editorial = [note, note with { Lang = "tr" },
                note with { VariantId = active.Variants[1].Id }, note with { ExpiresAt = clock.Now }] };
            CatalogQuery context = new("en", "DE", "FR", "EUR");
            Product Read(Snapshot data, bool search = false) =>
                new CatalogView(data, context, clock.Now, search).Product(variant, []);
            That(Read(snapshot).Editorial is [var visible] && visible == note);
            That(Read(snapshot, search: true).Editorial == null);
            That(Read(snapshot with { Window = new([], false, clock.Now.AddMinutes(1), [], []) }).Editorial == null);
            That(!JsonSerializer.SerializeToNode(Read(active))!.AsObject().ContainsKey("Editorial"));
            return Task.CompletedTask;
        });
        await Case("opinion_groups", () =>
        {
            var active = source.Read(clock.Now);
            var variant = active.Variants[0];
            OpinionDocument Voice(int minutes) => new("forum", "https://forum.invalid/threads/" + minutes, "terms",
                clock.Now.AddHours(-1), clock.Now.AddMinutes(minutes), "Light clamp.", "Hafif baskı.");
            var comfort = new OpinionGroup(variant.Id, "v1", "community", "comfort", "office", 1, 1, 0, [Voice(3), Voice(9)]);
            var bass = comfort with { Topic = "bass", Mixed = 0, References = [Voice(9)] };
            var snapshot = active with { Opinions = [comfort, bass, bass with { VariantId = active.Variants[1].Id }] };
            (OpinionSummary[]?, DateTimeOffset) Read(DateTimeOffset now, string lang = "en", bool search = false)
            {
                var view = new CatalogView(snapshot, new(lang, "DE", "FR", "EUR"), now, search);
                return (view.Product(variant, []).Opinions, view.DisplayUntil);
            }
            var (groups, until) = Read(clock.Now);
            That(groups is [{ Topic: "comfort", Positive: 1, Mixed: 1, References: [{ Summary: "Light clamp." }, _] }, { Topic: "bass" }]);
            That(until == clock.Now.AddMinutes(3));
            That(Read(clock.Now, "tr").Item1![1].References[0].Summary == "Hafif baskı.");
            // The counts would be wrong without the expired document, so its group closes. The other group stays.
            That(Read(clock.Now.AddMinutes(3)).Item1 is [{ Topic: "bass" }]);
            That(Read(clock.Now.AddMinutes(9)).Item1 == null);
            That(Read(clock.Now, search: true).Item1 == null);
            return Task.CompletedTask;
        });
        await Case("read_scope_pages", () => Capture("products", true, false, true));
        await Case("read_scope_search", () => Capture("search", true, false, true));
        await Case("read_scope_filters", () => Capture("filters", true, false, false));
        await Case("read_scope_detail", () => Capture(Detail, false, true, true));
        await Case("read_scope_offers", () => Capture(Offers, false, false, false));
        await Case("read_scope_conversion", () => Capture(Offers, false, false, false, convert: true));
        await Case("read_scope_history", () => Capture(History, false, false, false));
        await Case("read_scope_measurements", () => Capture(Detail + "/measurements", false, true, false));
        await Case("read_scope_comparison", () => Capture("comparisons", false, true, true));

        async Task Capture(string route, bool browse, bool fields, bool media, bool convert = false)
        {
            await using var server = DemoServer.Build(0);
            CatalogRead? captured = null;
            int reads = 0, lookups = 0;
            server.MapCatalog((query, _) =>
            {
                reads++;
                captured = query;
                return Task.FromResult(source.Read(clock.Now));
            }, clock, () => { lookups++; return new Dictionary<string, ProductPhoto>(); });
            await server.StartAsync();
            using var browser = LoopbackClient.Create(new Uri(server.Urls.Single()));
            var parameters = convert ? Query.Replace("EUR", "TRY") + "&sourceCurrency=eur" : Query;
            using var response = route == "comparisons"
                ? await browser.PostAsync(route + Query, new StringContent(
                    """{"ids":["s12-pro","ananda-stealth"]}""", Encoding.UTF8, "application/json"))
                : await browser.GetAsync(route + parameters + (route == "search" ? "&q=HE1000se" : ""));
            That(response.IsSuccessStatusCode && reads == 1 && lookups == (media ? 1 : 0));
            var request = captured!;
            That((request.Browse != null) == browse && request.Fields == fields && !request.History);
            That((request.Photos != null) == media && request.DisplayCurrency == (convert ? "TRY" : null));
            That(request.Target == (route.EndsWith("/measurements", StringComparison.Ordinal)
                ? null : new Destination("DE", "FR", "EUR")));
            if (browse)
            {
                That(request.Ids == null && request.Browse!.Facets == (route == "filters"));
                That(request.Browse!.Text == (route == "search" ? "HE1000se" : ""));
            }
            else That(request.Ids!.SequenceEqual(route == "comparisons"
                ? new[] { "s12-pro", "ananda-stealth" } : new[] { "ananda-stealth" }));
        }

        await using var app = DemoServer.Create(0, clock, source);
        await app.StartAsync();
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));

        async Task<JsonNode> Request(string path, int status = 200, string? body = null, string type = "application/json")
        {
            using var response = body == null ? await client.GetAsync(path)
                : await client.PostAsync(path, new StringContent(body, Encoding.UTF8, type));
            if ((int)response.StatusCode != status)
                throw new InvalidOperationException($"Expected {status}, got {(int)response.StatusCode} for {path}");
            That(response.Headers.CacheControl is { NoStore: true, Private: true });
            var json = JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
            if (status == 200)
            {
                That((bool)json["synthetic"]! && (long)json["publicationVersion"]! > 0 && (long)json["rightsVersion"]! > 0);
                return json["data"]!;
            }
            That(response.Content.Headers.ContentType?.MediaType == "application/problem+json" &&
                (int)json["status"]! == status);
            return json;
        }

        await Case("network", async () =>
        {
            foreach (var url in new[] { "http://127.0.0.1:1/", "http://guard.invalid/" })
            {
                try { using var response = await client.GetAsync(url); }
                catch (HttpRequestException ex) when (ex.InnerException?.Message == "Blocked test destination.")
                { continue; }
                throw new InvalidOperationException("Destination guard failed.");
            }
        });
        await Case("reference_query", async () =>
        {
            foreach (var path in new[] { Offers, History })
            {
                var data = await Request(path + Query);
                That(JsonNode.DeepEquals(data, await Request(path + Query + "&sourceCurrency=eur")));
                var foreign = Query.Replace("EUR", "TRY") + "&sourceCurrency=eur";
                var results = (await Request(path + foreign)).AsArray();
                That((path == History ? data.AsArray().Count == 0 : data.AsArray().Count > 0) && results.Count == data.AsArray().Count);
                for (int i = 0; i < results.Count; i++)
                {
                    var estimate = results[i]!["estimate"]!.AsObject();
                    That(!data[i]!.AsObject().ContainsKey("estimate") &&
                        JsonNode.DeepEquals(data[i]!["quote"], results[i]!["quote"]));
                    That((string)estimate["currency"]! == "TRY" && estimate.Count == 4 &&
                        estimate["price"] == null && estimate["total"] == null && estimate["rate"] == null);
                    That(!(bool)results[i]!["alertEligible"]!);
                }
                await Request(path + Query + "&sourceCurrency=US1", 422);
                await Request(path + Query + "&sourceCurrency=EUR&sourceCurrency=GBP", 400);
            }
            await Request(Detail + Query + "&sourceCurrency=USD", 400);
            await Request("products" + Query + "&sourceCurrency=USD", 400);
        });
        await Case("destinations", async () =>
        {
            foreach (var country in new[] { "TR", "FR", "FR", "TR", "DE" })
            {
                var listing = (await Request(Offers + Query.Replace("FR", country))).AsArray().Single()!;
                var quote = listing["quote"]!;
                That((string)quote["destination"]!["shipTo"]! == country && !(bool)listing["alertEligible"]!);
                if (country == "FR")
                    That((int)quote["stock"]! == 3 && (decimal)quote["shipping"]! == 15 &&
                        (decimal)listing["total"]! == 515 && (string)listing["section"]! == "import");
                if (country == "TR")
                    That(quote["stock"] == null && quote["shipping"] == null && listing["total"] == null &&
                        (string)listing["section"]! == "other");
                if (country == "DE")
                    That((string)listing["section"]! == "local" && (decimal)listing["total"]! == 520);
            }
            That((await Request(Offers + Query.Replace("EUR", "USD"))).AsArray().Count == 0);
            That((decimal)(await Request(Offers + Query.Replace("DE", "FR")))[0]!["total"]! == 530);
        });
        await Case("browse", async () =>
        {
            var rows = (await Request("products" + Query + "&sort=price-asc")).AsArray();
            That(rows.Count == 5 && (decimal)rows[0]!["lowestTotal"]! == 135 &&
                (decimal)rows[1]!["lowestTotal"]! == 515 && rows.Skip(2).All(p => p!["lowestTotal"] == null));
            That((await Request("products" + Query + "&brand=apple&brand=hifiman&form=over-ear")).AsArray().Count == 3);
            That((await Request("filters" + Query))["brands"]!.AsArray().Count == 3);
            That((string)(await Request(Detail + Query))["formLabel"]! == "Kulak çevreleyen");
            That((string)(await Request(Detail + Query.Replace("tr", "en")))["formLabel"]! == "over-ear");
            That((await Request(Detail + "/measurements" + Query)).AsArray().Count == 0);
            var prices = (await Request(History + Query)).AsArray();
            That(prices.Count == 0);
        });
        await Case("search_grant", async () =>
        {
            var result = (await Request("search" + Query + "&q=HİFİMAN+Ananda")).AsArray().Single()!;
            That(result["lowestTotal"] == null);
        });
        await Case("search_models", async () =>
        {
            foreach (var query in new[] { "HE-1000+Stealth", "he1000+stelth", "HE1K+Stealth", "HE1000+Steatlh" })
            {
                var result = (await Request("search" + Query + "&q=" + query)).AsArray().Single()!;
                That((string)result["variant"]!["id"]! == "he1000-stealth");
            }
            That((await Request("search" + Query + "&q=HE1001se")).AsArray().Count == 0);
            That((await Request("search" + Query + "&q=HE1000se")).AsArray().Count == 1);
            That((await Request("search" + Query + "&q=HE100")).AsArray().Count == 0);
            foreach (var brand in new[] { "hiifman", "hifimn", "hi%CC%87fiman" })
                That((await Request("search" + Query + "&q=" + brand)).AsArray().Count == 3);
            That((await Request("search" + Query + "&q=kablosuz")).AsArray().Count == 1);
        });
        await Case("localized_form_search", async () =>
        {
            foreach (var query in new[] { "wireless-in-ear", "Kablosuz+kulak+içi" })
                That((string)(await Request("search" + Query + "&q=" + query)).AsArray().Single()!["variant"]!["id"]! == "airpods-pro-3");
        });
        await Case("cursor_destination", () =>
        {
            var original = source.Read(clock.Now);
            var context = new CatalogQuery("tr", "DE", "FR", "EUR");
            BrowseRequest page = new("tr", "", "", [], [], [], [], null, null, false, true, 2, false, null);
            var quotes = original.Listings.Where(x => x.Quote.VariantId == "ananda-stealth");
            var both = original with { Listings = [.. quotes.Select(x => x with
                { Quote = x.Quote with { ObservedAt = clock.Now.AddMinutes(x.Quote.Destination.ShipTo == "TR" ? -29 : -28) } })] };
            var window = page.Select(both, new(both, context, clock.Now), clock.Now);
            That(window.More && window.Until == clock.Now.AddMinutes(2));
            return Task.CompletedTask;
        });
        await Case("cursor_validation", async () =>
        {
            using var page = await client.GetAsync("products" + Query + "&limit=1");
            var token = (string)JsonNode.Parse(await page.Content.ReadAsStringAsync())!["nextCursor"]!;
            var cursor = JsonNode.Parse(WebEncoders.Base64UrlDecode(token))!;
            cursor["Id"] = "bad\0id";
            await Request("products" + Query + "&limit=1&after=" +
                WebEncoders.Base64UrlEncode(JsonSerializer.SerializeToUtf8Bytes(cursor)), 422);
        });
        await Case("catalog_pages", async () =>
        {
            async Task<JsonNode> Page(string query)
            {
                using var response = await client.GetAsync("products" + query);
                response.EnsureSuccessStatusCode();
                return JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
            }
            foreach (var sort in new[] { "name", "price-asc" })
            {
                string path = Query + "&sort=" + sort;
                var expected = (await Request("products" + path)).AsArray();
                var actual = new List<string>();
                string? next = null;
                do
                {
                    var page = await Page(path + "&limit=2" + (next == null ? "" : "&after=" + next));
                    var rows = page["data"]!.AsArray();
                    That(rows.Count is 1 or 2);
                    actual.AddRange(rows.Select(r => (string)r!["variant"]!["id"]!));
                    That(actual.Count <= expected.Count && (int)page["total"]! == expected.Count);
                    next = (string?)page["nextCursor"];
                } while (next != null);
                That(actual.Count == 5 && actual.Distinct().Count() == 5);
                That(actual.SequenceEqual(expected.Select(p => (string)p!["variant"]!["id"]!)));
                // A number opens the same pages. One after the last page holds no model and still counts them all.
                foreach (var number in new[] { 1, 2, 3, 4, 1000000 })
                {
                    var page = await Page(path + "&limit=2&page=" + number);
                    That(page["data"]!.AsArray().Select(r => (string)r!["variant"]!["id"]!)
                        .SequenceEqual(actual.Skip((number - 1) * 2).Take(2)));
                    That((int)page["total"]! == 5 && (page["nextCursor"] != null) == number < 3);
                }
            }
            That((int)(await Page(Query + "&limit=1&maxTotal=514"))["total"]! == 1);
            var first = await Page(Query + "&limit=1");
            string continuation = Query + "&limit=1&after=" + (string)first["nextCursor"]!;
            foreach (var (before, after) in new[] { ("shipTo=FR","shipTo=TR"), ("market=DE","market=US"),
                ("currency=EUR","currency=USD"), ("lang=tr","lang=en"), ("limit=1","limit=2") })
                await Request("products" + continuation.Replace(before, after), 422);
            await Request("products" + continuation + "&brand=apple", 422);
            // A page behind a cursor has no number, and the cursor of a numbered page belongs to the same list.
            await Request("products" + continuation + "&page=2", 422);
            var numbered = await Page(Query + "&limit=1&page=2");
            That((await Request("products" + Query + "&limit=1&after=" + (string)numbered["nextCursor"]!)).ToJsonString() ==
                (await Request("products" + Query + "&limit=1&page=3")).ToJsonString());
            await Request("filters" + Query + "&page=1", 422);
            await Request("products/ananda-stealth" + Query + "&page=1", 400);
            foreach (var wrong in new[] { "limit=0", "limit=51", "limit=2&limit=3", "inStock=yes",
                "maxWeight=-1", "maxTotal=2.5.6", "after=AAAA", "page=0", "page=-1", "page=1.5", "page=1000001", "page=1&page=2" })
                await Request("products" + Query + "&" + wrong, wrong.Contains('&') ? 400 : 422);
            That((decimal)(await Request("products" + Query + "&maxTotal=514")).AsArray().Single()!["lowestTotal"]! == 135);
            That((await Request("products" + Query + "&maxTotal=515")).AsArray()
                .Any(x => (decimal?)x!["lowestTotal"] == 515));
            clock.Now = clock.Now.AddMinutes(5);
            await Request("products" + continuation, 409);
            clock.Now = clock.Now.AddMinutes(-5);
        });
        await Case("validation", async () =>
        {
            await Request("products" + Query + "&shipTo=TR", 400);
            await Request("products" + Query + "&country=DE", 400);
            await Request("products" + Query.Replace("&shipTo=FR", ""), 422);
            await Request("search" + Query + "&q=---", 422);
            await Request("products/missing" + Query, 404);
            await Request("research" + Query, 404);
            await Request("comparisons" + Query, 415, "{}", "text/plain");
            await Request("comparisons" + Query, 400, "{");
            await Request("comparisons" + Query, 400, """{"ids":[],"ids":[]}""");
            await Request("comparisons" + Query, 413, new string(' ', 5000));
        });
        await Case("invalid_unicode", async () =>
            await Request("comparisons" + Query, 400, """{"ids":["s12-pro","\uD800"]}"""));
        await Case("compare", async () =>
        {
            string[] ids = ["s12-pro", "airpods-pro-3", "ananda-stealth", "he1000-stealth", "he1000se"];
            Task<JsonNode> Compare(string[] selection, int status) =>
                Request("comparisons" + Query, status, JsonSerializer.Serialize(new { ids = selection }));
            foreach (int count in new[] { 2, 3, 4, 5 })
            {
                var items = (await Compare(ids[..count], 200)).AsArray();
                That(items.Select(p => (string)p!["variant"]!["id"]!).SequenceEqual(ids[..count]));
            }
            await Compare([], 422);
            await Compare(ids[..1], 422);
            await Compare([ids[0], ids[0]], 422);
            await Compare([.. ids, "six"], 422);
            await Compare([ids[0], "unknown"], 404);
        });
        await Case("unchanged", async () =>
        {
            const string ids = """{"ids":["s12-pro","ananda-stealth"]}""";
            async Task<(int Status, string Tag, string Body)> Ask(string path, string? tag = null)
            {
                bool compare = path.StartsWith("comparisons", StringComparison.Ordinal);
                using var request = new HttpRequestMessage(compare ? HttpMethod.Post : HttpMethod.Get, path);
                if (compare) request.Content = new StringContent(ids, Encoding.UTF8, "application/json");
                if (tag != null) request.Headers.TryAddWithoutValidation("If-None-Match", tag);
                using var response = await client.SendAsync(request);
                That(response.Headers.CacheControl is { NoStore: true, Private: true });
                return ((int)response.StatusCode, response.Headers.ETag?.ToString() ?? "", await response.Content.ReadAsStringAsync());
            }
            string[] paths = ["products" + Query, "products" + Query + "&limit=2", "search" + Query + "&q=hifiman", "filters" + Query,
                Detail + Query, Offers + Query, Detail + "/measurements" + Query, "comparisons" + Query];
            var tags = new List<string>();
            foreach (var path in paths)
            {
                var (status, tag, body) = await Ask(path);
                That(status == 200 && tag.StartsWith("W/\"", StringComparison.Ordinal) && tag.Length == 68);
                tags.Add(tag);
                // A later read of the same content has the same tag, although its times and its cursor are new.
                clock.Now = clock.Now.AddSeconds(15);
                var later = await Ask(path);
                That(later.Tag == tag && later.Body != body);
                var known = await Ask(path, tag);
                bool compare = path.StartsWith("comparisons", StringComparison.Ordinal);
                That(known.Status == (compare ? 412 : 304) && known.Tag == tag && (compare || known.Body.Length == 0));
                That((await Ask(path, "W/\"other\"")).Status == 200);
                clock.Now = clock.Now.AddSeconds(-15);
            }
            // Every address has a tag of its own, and the tag of one language never answers for the other.
            That(tags.Distinct().Count() == paths.Length);
            That((await Ask("products" + Query.Replace("lang=tr", "lang=en"), tags[0])).Status == 200);

            // A deadline that evidence sets is told as soon as it is nearer than the usual one, and then it stays.
            clock.Now = clock.Now.AddMinutes(26);
            var near = await Ask(Offers + Query, tags[5]);
            That(near.Status == 200 && near.Tag != tags[5]);
            clock.Now = clock.Now.AddSeconds(15);
            That((await Ask(Offers + Query, near.Tag)).Status == 304);
            clock.Now = clock.Now.AddMinutes(4);
            var ended = await Ask(Offers + Query, near.Tag);
            That(ended.Status == 200 && JsonNode.Parse(ended.Body)!["data"]!.AsArray().Count == 0);
            clock.Now = clock.Now.AddMinutes(-30).AddSeconds(-15);
        });
        await Case("stale", async () =>
        {
            clock.Now = clock.Now.AddMinutes(29);
            That((await Request(Offers + Query)).AsArray().Count == 0);
            That((await Request(History + Query)).AsArray().Count == 0);
            clock.Now = clock.Now.AddMinutes(-29);
        });
        await Case("withdrawal", async () =>
        {
            var page = JsonNode.Parse(await client.GetStringAsync("products" + Query + "&limit=2"))!;
            var cursor = (string)page["nextCursor"]!;
            That((await Request(Offers + Query)).AsArray().Count == 1);
            using var shown = await client.GetAsync("products" + Query);
            source.SetGrant("demo", new(2, Usage.None, clock.Now.AddDays(1)));
            using var ask = new HttpRequestMessage(HttpMethod.Get, "products" + Query);
            ask.Headers.IfNoneMatch.Add(shown.Headers.ETag!);
            using var told = await client.SendAsync(ask);
            That((int)told.StatusCode == 200 && told.Headers.ETag != shown.Headers.ETag);
            await Request("products" + Query + "&limit=2&after=" + cursor, 409);
            That((await Request(Offers + Query)).AsArray().Count == 0);
            That((await Request(History + Query)).AsArray().Count == 0);
            That((await Request(Detail + Query))["lowestTotal"] == null);
        });
        await app.StopAsync();
    }

    private sealed class TestClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UnixEpoch;
        public override DateTimeOffset GetUtcNow() => Now;
    }
}
