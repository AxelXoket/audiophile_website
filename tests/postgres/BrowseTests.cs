using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Catalog.Contracts;
using Catalog.PublicApi;
using Microsoft.AspNetCore.WebUtilities;
using Npgsql;
using Xunit;
using static Catalog.Publication.PostgresPublisher;
using static Catalog.Tests.DatabaseFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private const string DestinationQuery = "?lang=tr&market=DE&shipTo=FR&currency=EUR";

    [Fact]
    public async Task TenThousandModelsUseStablePagesWithTiedNames()
    {
        var db = await Published();
        var variants = Enumerable.Range(0, 10000).Select(i =>
            new Variant($"scale-{i:D5}", "Test" + i % 25, $"Studio {i / 4:D5}", "over-ear")).ToArray();
        await using var writer = await fixture.Connect(db, "test_projection");
        Assert.True(await PublishAsync(writer, Seed with { PublicationVersion = Seed.PublicationVersion + 1,
            Variants = [.. variants], Listings = [], History = [] }, Cancel));
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        const string market = "?lang=tr&market=TR&shipTo=TR&currency=TRY";
        const int limit = 49; // Split equal names across multiple cursor boundaries.
        var elapsed = new List<double>();
        var at = 0;
        string? cursor = null;
        do
        {
            var request = "products" + market + "&limit=" + limit + (cursor == null ? "" : "&after=" + cursor);
            var start = System.Diagnostics.Stopwatch.GetTimestamp();
            var page = (await client.GetFromJsonAsync<JsonNode>(request, Cancel))!;
            elapsed.Add(System.Diagnostics.Stopwatch.GetElapsedTime(start).TotalMilliseconds);
            var rows = page["data"]!.AsArray();
            Assert.Equal(Math.Min(limit, variants.Length - at), rows.Count);
            foreach (var row in rows)
                Assert.Equal(variants[at++].Id, (string?)row!["variant"]!["id"]);
            var next = (string?)page["nextCursor"];
            Assert.True(next == null || at < variants.Length && next != cursor);
            cursor = next;
        } while (cursor != null);
        Assert.Equal(variants.Length, at);
        var search = await client.GetFromJsonAsync<JsonNode>("search" + market + "&q=Studio%2002499&brand=Test24", Cancel);
        Assert.Equal("scale-09999", (string?)Assert.Single(search!["data"]!.AsArray())!["variant"]!["id"]);
        elapsed.Sort();
        TestContext.Current.TestOutputHelper!.WriteLine(
            $"scale variants={at} pages={elapsed.Count} p95ms={elapsed[(int)Math.Ceiling(elapsed.Count * .95)-1]:F3}");
    }

    [Fact]
    public async Task CatalogPageIsBoundedAndDestinationSpecific()
    {
        var db = await Published();
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<JsonNode> Read(string route) => (await client.GetFromJsonAsync<JsonNode>(route, Cancel))!;
        async Task<JsonArray> Rows(string route) => (await Read(route))["data"]!.AsArray();
        static string IdOf(JsonNode? r) => (string)r!["variant"]!["id"]!;
        const string list = "products" + DestinationQuery;
        const string search = "search" + DestinationQuery + "&q=";
        foreach (var query in new[] { "HE1000STEALTH", "HE1K+Stealth", "HE1000+stelth", "HE1000+Steatlh" })
            Assert.Equal("he1000-stealth", IdOf(Assert.Single(await Rows(search + query))));
        foreach (var query in new[] { "hiifman", "hifimn", "hi%CC%87fiman", "HİFİMAN" })
            Assert.Equal(3, (await Rows(search + query)).Count);
        foreach (var query in new[] { "HE100", "HE1001se" }) Assert.Empty(await Rows(search + query));
        foreach (var query in new[] { "Kablosuz+kulak+içi", "wireless-in-ear" })
            Assert.Equal("airpods-pro-3", IdOf(Assert.Single(await Rows(search + query))));
        Assert.Empty(await Rows(search + "Ananda&maxTotal=515"));
        Assert.Equal("s12-pro", IdOf(Assert.Single(await Rows(list + "&maxTotal=514"))));
        Assert.Equal(2, (await Rows(list + "&maxTotal=515&inStock=true")).Count);
        Assert.Empty(await Rows(list.Replace("shipTo=FR", "shipTo=TR") + "&maxTotal=515"));
        Assert.Empty(await Rows(list.Replace("market=DE", "market=US") + "&inStock=true"));
        Assert.Empty(await Rows(list.Replace("currency=EUR", "currency=USD") + "&maxTotal=515"));
        Assert.Equal(3, (await Rows(list + "&brand=hifiman&brand=Apple&form=over-ear")).Count);
        var facets = (await Read("filters" + DestinationQuery + "&brand=hifiman"))["data"]!;
        Assert.Equal("HIFIMAN", (string)Assert.Single(facets["brands"]!.AsArray())!);
        Assert.Equal("over-ear", (string)Assert.Single(facets["forms"]!.AsArray())!);

        const string address = list + "&sort=price-asc&limit=2";
        var page = await Read(address);
        var results = page["data"]!.AsArray().Select(IdOf).ToList();
        Assert.Equal(new[] { "s12-pro", "ananda-stealth" }, results);
        string cursor = (string)page["nextCursor"]!;
        for (int count = 0; page["nextCursor"] != null; count++)
        {
            Assert.True(count < Seed.Variants.Length);
            page = await Read(address + "&after=" + (string)page["nextCursor"]!);
            var products = page["data"]!.AsArray();
            Assert.InRange(products.Count, 1, 2);
            Assert.Equal(Seed.Variants.Length, (int)page["total"]!);
            Assert.All(products, item => Assert.Null(item!["lowestTotal"]));
            results.AddRange(products.Select(IdOf));
        }
        Assert.Equal(Seed.Variants.Length, results.Distinct().Count());
        Assert.Equal(results.Count, results.Distinct().Count());
        var next = address + "&after=" + cursor;
        using var changed = await client.GetAsync(next.Replace("shipTo=FR","shipTo=TR"), Cancel);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, changed.StatusCode);
        var anchor = JsonSerializer.Deserialize<PageAnchor>(WebEncoders.Base64UrlDecode(cursor))!;
        foreach (var (id, code) in new[] { ("bad\0id", HttpStatusCode.UnprocessableEntity), ("absent", HttpStatusCode.Conflict) })
        {
            var mutated = WebEncoders.Base64UrlEncode(JsonSerializer.SerializeToUtf8Bytes(anchor with { Id = id }));
            using var invalid = await client.GetAsync(address + "&after=" + mutated, Cancel);
            Assert.Equal(code, invalid.StatusCode);
        }
        await using var rights = await fixture.Connect(db, "test_rights");
        await ChangeGrantAsync(rights, "demo", new(2, Usage.None, Now.AddDays(1)), Cancel);
        using var stale = await client.GetAsync(next, Cancel);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Empty(await Rows(list + "&inStock=true"));
        await app.StopAsync(Cancel);
    }

    // An open page asks with the tag of its last answer. The clocks of the service and of the database both move between two reads, and neither
    // is news. Only the real catalog counts the window of a list by the clock of the database.
    [Fact]
    public async Task AnUnchangedCatalogAnswersItsOwnTagInAFewBytes()
    {
        var db = await Published();
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<(int Status, string? Tag, long Length)> Ask(string route, string? tag = null)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, route);
            if (tag != null) request.Headers.TryAddWithoutValidation("If-None-Match", tag);
            using var response = await client.SendAsync(request, Cancel);
            return ((int)response.StatusCode, response.Headers.ETag?.ToString(), (await response.Content.ReadAsByteArrayAsync(Cancel)).Length);
        }
        string[] routes = ["products" + DestinationQuery, "products" + DestinationQuery + "&limit=2", "products" + DestinationQuery + "&limit=2&page=2",
            "search" + DestinationQuery + "&q=hifiman", "filters" + DestinationQuery, "products/he1000-stealth" + DestinationQuery,
            "products/he1000-stealth/offers" + DestinationQuery, "products/he1000-stealth/measurements" + DestinationQuery];
        var tags = new Dictionary<string, string?>();
        foreach (var route in routes)
        {
            var (status, tag, length) = await Ask(route);
            Assert.Equal(200, status);
            Assert.True(tag != null && length > 0, route);
            for (int i = 0; i < 2; i++)
            {
                await Task.Delay(20, Cancel);
                Assert.Equal((304, tag, 0L), await Ask(route, tag));
            }
            tags[route] = tag;
        }
        // A new publication is another state of the catalog, whatever it changed.
        await using var writer = await fixture.Connect(db, "test_projection");
        Assert.True(await PublishAsync(writer, Seed with { PublicationVersion = Seed.PublicationVersion + 1 }, Cancel));
        foreach (var route in routes) Assert.Equal(200, (await Ask(route, tags[route])).Status);
    }

    [Fact]
    public async Task ANumberOpensTheSamePageAsTheCursors()
    {
        var db = await Published();
        // Equal names stand on both sides of a page, and half of the models have one price.
        var variants = Enumerable.Range(0, 23).Select(i =>
            new Variant($"page-{i:D2}", "Test" + i % 2, $"Studio {i / 4}", i % 3 == 0 ? "in-ear" : "over-ear")).ToArray();
        var offer = Seed.Listings.First(l => l.Quote.Destination == new Destination("DE", "FR", "EUR"));
        await using var writer = await fixture.Connect(db, "test_projection");
        Assert.True(await PublishAsync(writer, Seed with { PublicationVersion = Seed.PublicationVersion + 1, History = [],
            Variants = [.. variants], Listings = [.. variants.Where((_, i) => i % 2 == 0).Select(v => offer with { Quote = offer.Quote with { VariantId = v.Id } })] }, Cancel));
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<JsonNode> Read(string route) => (await client.GetFromJsonAsync<JsonNode>(route, Cancel))!;
        static string[] Ids(JsonNode page) => [.. page["data"]!.AsArray().Select(r => (string)r!["variant"]!["id"]!)];
        foreach (var (route, count) in new[] { ("products" + DestinationQuery, 23), ("products" + DestinationQuery + "&sort=price-asc", 23),
            ("products" + DestinationQuery + "&form=in-ear", 8), ("search" + DestinationQuery + "&q=Studio", 23) })
        {
            var seen = new List<string>();
            string? cursor = null;
            for (int number = 1; number <= (count + 4) / 5; number++)
            {
                var page = await Read(route + "&limit=5&page=" + number);
                var behind = await Read(route + "&limit=5" + (cursor == null ? "" : "&after=" + cursor));
                Assert.Equal(Ids(behind), Ids(page));
                Assert.Equal(count, (int)page["total"]!);
                Assert.Equal(behind["nextCursor"] == null, page["nextCursor"] == null);
                seen.AddRange(Ids(page));
                // The cursor of a numbered page leads on as well.
                cursor = (string?)page["nextCursor"];
            }
            Assert.Null(cursor);
            Assert.Equal(count, seen.Distinct().Count());
            Assert.Equal(count, seen.Count);
            foreach (var number in new[] { (count + 4) / 5 + 1, 1000000 })
            {
                var after = await Read(route + "&limit=5&page=" + number);
                Assert.Empty(after["data"]!.AsArray());
                Assert.Equal(count, (int)after["total"]!);
                Assert.Null(after["nextCursor"]);
            }
        }
        // A number belongs to no version of the list. It opens after a change that ends every cursor.
        var before = await Read("products" + DestinationQuery + "&limit=5&page=2");
        Assert.True(await PublishAsync(writer, Seed with { PublicationVersion = Seed.PublicationVersion + 2, History = [],
            Variants = [.. variants.Skip(5)], Listings = [] }, Cancel));
        using var ended = await client.GetAsync("products" + DestinationQuery + "&limit=5&after=" + (string)before["nextCursor"]!, Cancel);
        Assert.Equal(HttpStatusCode.Conflict, ended.StatusCode);
        Assert.Equal(Ids(before), Ids(await Read("products" + DestinationQuery + "&limit=5&page=1")));
        await app.StopAsync(Cancel);
    }

    [Fact]
    public async Task SearchKeepsShortNamesAndNumericIdentitiesDistinct()
    {
        var db = await Published();
        await using var writer = await fixture.Connect(db, "test_projection");
        Variant[] samples = [
            new("short", "Acme", "Abaaa", "in-ear"), new("repeated", "Bbbbb", "Xxyyx", "over-ear"),
            new("hd600", "Sample", "HD 600", "over-ear"), new("hd650", "Sample", "HD 650", "over-ear"),
            new("sample-gtin-9", "Örnek", "Kulaklık", "over-ear") ];
        var batch = Seed with { PublicationVersion = Seed.PublicationVersion + 1, Variants = [.. samples] ,
            Listings = [], History = [] };
        Assert.True(await PublishAsync(writer, batch, Cancel));
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        var pg = new PostgresCatalog(reader);
        foreach (var query in new[] { "Abaaa", "Aabaa", "Bbbab", "Xyxyx", "ÖRNEK", "Kulaklik", "HD 60",
            "HD600", "HD650", "HD6000", "sample-gtin-9" })
        {
            BrowseRequest page = new("tr",query,CatalogQuery.SearchTerm(query),[],[],[],[],null,null,false,false,5,false,null);
            var expected = CatalogQuery.Select(samples, page).Select(x => x.Id).Order().ToArray();
            if (query is "HD 60" or "HD6000") Assert.Empty(expected);
            else Assert.Single(expected);
            var actual = await pg.ReadAsync(new(null, new("DE","FR","EUR"), Browse: page), Cancel);
            Assert.True(expected.SequenceEqual(actual.Window!.Ids.Order()), query);
            Assert.Equal(expected.Length, actual.Window.Total);
        }
    }

    [Theory]
    [InlineData("HD 600 Maker", "hd600")]
    [InlineData("maker hd600 kulakl\u0131k", "hd600")]
    [InlineData("headphones hd 600", "hd600")]
    [InlineData("HD 601 Maker", "")]
    [InlineData("HD 60 Maker", "")]
    [InlineData("xm5", "wf5 wh5")]
    [InlineData("WH-1000XM", "wh4 wh5")]
    [InlineData("1000xm5 wh", "wh5")]
    [InlineData("WH-100", "")]
    [InlineData("wh 1000 xm 5 kablosuz", "")]
    [InlineData("kablosuz", "mini wf5")]
    [InlineData("wireless", "mini wf5")]
    [InlineData("momentum 4 wireless", "mini momentum")]
    [InlineData("Wireless MOMENTUM 4", "mini")]
    [InlineData("kulak i\u00e7i", "iem mini wf5")]
    [InlineData("KULAK \u0130\u00c7\u0130", "iem mini wf5")]
    [InlineData("kulak ici", "iem mini wf5")]
    [InlineData("in-ear", "iem mini wf5")]
    [InlineData("kulak ici kablosuz", "mini wf5")]
    [InlineData("kablolu kulak i\u00e7i", "iem")]
    [InlineData("iem's", "iem mini wf5")]
    [InlineData("true wireless earbuds", "mini wf5")]
    [InlineData("sonic bluetooth'lu kulakl\u0131k", "wf5")]
    [InlineData("on-ear headset", "onear")]
    [InlineData("Maker kulak \u00fcst\u00fc", "arya hd600 momentum onear susvara")]
    [InlineData("kulak ustu", "arya glass hd600 momentum onear ornek susvara wh4 wh5")]
    [InlineData("kulakl\u0131k", "arya glass hd600 iem mini momentum onear ornek susvara wf5 wh4 wh5")]
    [InlineData("ornek kirmizi", "ornek")]
    [InlineData("K\u0131rm\u0131z\u0131 \u00d6RNEK", "ornek")]
    [InlineData("hd600 stealth", "")]
    [InlineData("Maker Ara Z", "arya susvara")]
    [InlineData("\u30ac\u30e9\u30b9 Ongaku", "glass")]
    public async Task SearchReadsEveryWordInAnyOrder(string query, string expected)
    {
        var db = await Published();
        await using var writer = await fixture.Connect(db, "test_projection");
        Variant[] samples = [
            new("hd600", "Maker", "HD 600", "over-ear"), new("wh4", "Sonic", "WH-1000XM4", "over-ear"),
            new("wh5", "Sonic", "WH-1000XM5", "over-ear"), new("wf5", "Sonic", "WF-1000XM5", "wireless-in-ear"),
            new("iem", "Maker", "IE 200", "in-ear"), new("onear", "Maker", "HD 25", "on-ear"),
            new("momentum", "Maker", "MOMENTUM 4 Wireless", "over-ear"), new("ornek", "\u00d6rnek", "K\u0131rm\u0131z\u0131", "over-ear"),
            new("mini", "Maker", "MOMENTUM 4 Wireless Mini", "wireless-in-ear"), new("arya", "Maker", "Arya Z", "over-ear"),
            new("susvara", "Maker", "SUSVARA Z", "over-ear"), new("glass", "Ongaku", "\u30ac\u30e9\u30b9", "over-ear") ];
        Assert.True(await PublishAsync(writer, Seed with { PublicationVersion = Seed.PublicationVersion + 1, Variants = [.. samples],
            Listings = [], History = [] }, Cancel));
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        BrowseRequest page = new("tr", query, CatalogQuery.SearchTerm(query), [], [], [], [], null, null, false, false, 24, false, null);
        var stored = await new PostgresCatalog(reader).ReadAsync(new(null, new("DE", "FR", "EUR"), Browse: page), Cancel);
        Assert.Multiple(() => Assert.Equal(expected, string.Join(' ', stored.Window!.Ids.Order(StringComparer.Ordinal))),
            () => Assert.Equal(expected, string.Join(' ', CatalogQuery.Select(samples, page).Select(v => v.Id).Order(StringComparer.Ordinal))));
    }

    // A server may get the migration before its reader.
    [Fact]
    public async Task AnEarlierReaderKeepsItsPage()
    {
        var db = await Published();
        await using var admin = await fixture.Connect(db);
        async Task<string[]> Ids(string text)
        {
            BrowseRequest page = new("tr", text, CatalogQuery.SearchTerm(text), [], [], [], [], null, null, false, false, 24, false, null);
            var sent = JsonSerializer.SerializeToNode(page)!.AsObject();
            Assert.True(sent.Remove("Asked") && sent.Remove("Connections"));
            var answer = (string)(await Scalar(admin, $"SELECT read_model.browse('{sent.ToJsonString()}','{{\"Market\":\"DE\",\"ShipTo\":\"FR\",\"Currency\":\"EUR\"}}')::text"))!;
            return JsonNode.Parse(answer)!["Window"]!["Ids"]!.AsArray().Select(id => (string)id!).ToArray();
        }
        Assert.Equal(Seed.Variants.Length, (await Ids("")).Length);
        Assert.Equal(["he1000-stealth"], await Ids("HE1000 Stealth"));
        Assert.Empty(await Ids("stealth he1000"));
        // It knows no facts, so the words for a fit have to keep their meaning.
        foreach (var (text, form) in new[] { ("kablosuz", "wireless-in-ear"), ("wireless in-ear", "wireless-in-ear"), ("kulak \u00e7evreleyen", "over-ear"), ("over-ear", "over-ear") })
            Assert.Equal(Seed.Variants.Where(v => v.Form == form).Select(v => v.Id).Order(StringComparer.Ordinal), (await Ids(text)).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task NamesThatBeginWithTheSearchComeFirst()
    {
        var db = await Published();
        await using var writer = await fixture.Connect(db, "test_projection");
        Variant[] samples = [ new("inside", "Maker", "A HE", "over-ear"), new("begins", "Maker", "HE 400", "over-ear"),
            new("brand", "Hello", "B", "over-ear"), new("whole", "Maker", "HE", "over-ear") ];
        Assert.True(await PublishAsync(writer, Seed with { PublicationVersion = Seed.PublicationVersion + 1, Variants = [.. samples],
            Listings = [], History = [] }, Cancel));
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        List<string> read = [];
        for (string? cursor = ""; cursor != null;)
        {
            var page = (await client.GetFromJsonAsync<JsonNode>("search" + DestinationQuery + "&q=he&limit=1" + cursor, Cancel))!;
            read.AddRange(page["data"]!.AsArray().Select(row => (string)row!["variant"]!["id"]!));
            cursor = (string?)page["nextCursor"] is { } next ? "&after=" + next : null;
        }
        Assert.Equal(["whole", "begins", "inside", "brand"], read);
        await app.StopAsync(Cancel);
    }

    [Fact]
    public async Task SearchAndFilterReadPublishedFacts()
    {
        var db = await WithEvidence();
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<string[]> Found(string path)
        {
            var page = (await client.GetFromJsonAsync<JsonNode>(path.Replace("?", DestinationQuery + "&limit=50&"), Cancel))!;
            var ids = page["data"]!.AsArray().Select(row => (string)row!["variant"]!["id"]!).ToArray();
            Assert.Equal(ids.Length, (int)page["total"]!);
            return ids;
        }
        var inEar = Seed.Variants.Where(v => v.Form == "wireless-in-ear").Select(v => v.Id).ToArray();
        Assert.NotEmpty(inEar);
        var all = await Found("products?");
        // Without a published fact only the form tells of a radio.
        Assert.Equal(inEar, await Found("search?q=kablosuz"));
        Assert.Equal(inEar, await Found("products?connection=wireless"));
        Assert.Equal(all.Except(inEar).Order(), (await Found("products?connection=wired")).Order());
        Assert.Empty(await Found("search?q=planar"));
        FieldValue[] facts = [ new("v1", "driver", "category", Label: "planar"), new("v1", "enclosure", "category", Label: "closed"),
            new("v1", "wireless", "category", Label: "bluetooth"), new("v1", "impedance", "ohm", Number: 80) ];
        // The second permission ends before the five minutes that an answer lasts at most.
        var ends = new DateTimeOffset((DateTime)(await Scalar(writer, "SELECT date_trunc('second',clock_timestamp())+interval '4 minutes'"))!);
        foreach (var name in new[] { "a", "b" })
        {
            await ChangeGrantAsync(rights, name, new(2, FieldAccess | Usage.Search, name == "b" ? ends : Now.AddDays(1)), Cancel);
            foreach (var value in facts)
            {
                await Execute(rights, $"""
                    SELECT rights.set_field('{name}','{value.Kind}',2,2,{(int)(FieldAccess | Usage.Search)},
                        '{name}','{name}.invalid','terms',now()+interval '1 day')
                    """);
                Assert.Equal("recorded", await RecordFieldAsync(writer, Claim(name, value) with { SourceVersion = 2, FieldVersion = 2 }, Cancel));
            }
        }
        var maker = Uri.EscapeDataString(Unit.Brand);
        foreach (var query in new[] { "planar", "duzlemsel+manyetik", "d%C3%BCzlemsel+kulakl%C4%B1k", "kapal%C4%B1+arka", "closed-back+headphones", "80+ohm", "80%CE%A9",
            maker + "+planar", "80+ohms+kapali", "planar+kablosuz", "planar+kulak+ici", "planar+driver", "arkas%C4%B1+kapal%C4%B1", "80-ohm" })
            Assert.Equal([Unit.Id], await Found("search?q=" + query));
        foreach (var query in new[] { "81+ohm", "8+ohm", "acik+arka", "planar+kulak+ustu", "nobody+planar" })
            Assert.Empty(await Found("search?q=" + query));
        string[] radio = [.. inEar.Append(Unit.Id).Order()];
        foreach (var path in new[] { "search?q=kablosuz", "search?q=Bluetooth", "products?connection=wireless" })
            Assert.Equal(radio, (await Found(path)).Order());
        Assert.Equal(all.Except(radio).Order(), (await Found("products?connection=wired")).Order());
        Assert.Equal(all.Except(radio).Order(), (await Found("search?q=kablolu")).Order());
        Assert.Equal(all.Order(), (await Found("products?connection=wired&connection=wireless")).Order());
        Assert.Empty(await Found("products?connection=infrared"));
        Assert.Equal([Unit.Id], await Found("products?connection=wireless&driver=planar"));
        // The answer ends with the permission that it used. The fact behind it can be the whole reason for a model to be there.
        foreach (var (query, used) in new[] { ("planar", true), ("kablosuz", true), ("80 ohm", true), (Unit.Brand, false) })
        {
            BrowseRequest page = new("tr", query, CatalogQuery.SearchTerm(query), [], [], [], [], null, null, false, false, 24, false, null);
            var window = (await new PostgresCatalog(reader).ReadAsync(new(null, new("DE", "FR", "EUR"), Browse: page), Cancel)).Window!;
            Assert.Contains(Unit.Id, window.Ids);
            Assert.Equal(used, window.Until == ends);
        }
        // A fact that a page may show and a search may not use answers no search.
        foreach (var name in new[] { "a", "b" })
        {
            await Execute(rights, $"SELECT rights.set_field('{name}','enclosure',2,3,{(int)FieldAccess},'{name}','{name}.invalid','terms',now()+interval '1 day')");
            Assert.Equal("recorded", await RecordFieldAsync(writer, Claim(name, facts[1], 2) with { SourceVersion = 2, FieldVersion = 3 }, Cancel));
        }
        var shown = (await client.GetFromJsonAsync<JsonNode>("products/" + Unit.Id + DestinationQuery, Cancel))!["data"]!["fields"]!.AsArray();
        Assert.Contains(shown, field => (string)field!["value"]!["kind"]! == "enclosure");
        Assert.Empty(await Found("search?q=closed-back"));
        Assert.Equal([Unit.Id], await Found("search?q=planar"));
        await ChangeGrantAsync(rights, "b", new(3, Usage.None, Now.AddDays(1)), Cancel);
        Assert.Empty(await Found("search?q=planar"));
        Assert.Equal(inEar, await Found("search?q=kablosuz"));
        await app.StopAsync(Cancel);
    }

    [Fact]
    public async Task CursorEndsWhenItsOwnPricesChange()
    {
        var db = await Published();
        await using var admin = await fixture.Connect(db);
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        var catalog = new PostgresCatalog(reader);
        var now = (DateTime)(await Scalar(admin, "SELECT date_trunc('second',clock_timestamp())"))!;
        var origin = new DateTimeOffset(now);
        var destination = new Destination("DE", "FR", "EUR");
        var rows = Seed.Listings.Select(l => l with { Quote = l.Quote with {
            ObservedAt = origin.AddMinutes(l.Quote.Destination == destination ? -27 : -29) } });
        var version = Seed.PublicationVersion + 1;
        await using var writer = await fixture.Connect(db, "test_projection");
        var next = Seed with { PublicationVersion = version, Listings = [.. rows] };
        Assert.True(await PublishAsync(writer, next, Cancel));
        BrowseRequest page = new("en", "", "", [], [], [], [], null, null, false, true, 1, false, null);
        var first = await catalog.ReadAsync(new(null, destination, Browse: page), Cancel);
        Assert.True(first.Window!.More);
        Assert.Equal(origin.AddMinutes(3), first.Window.Until);
        Assert.Single(first.Variants);
        Assert.Single(first.Listings);
        var other = await catalog.ReadAsync(new(null, new("DE","TR","EUR"), Browse: page), Cancel);
        Assert.Equal(origin.AddMinutes(1), other.Window!.Until);
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        const string address = "products" + DestinationQuery + "&sort=price-asc&limit=1";
        var before = (await client.GetFromJsonAsync<JsonNode>(address, Cancel))!;
        var revised = next.Listings.Select(l => l with { Quote = l.Quote with { Price = l.Quote.Price + 20 } });
        Assert.True(await PublishAsync(writer, next with { PublicationVersion = version+1, Listings = [.. revised] }, Cancel));
        using var stale = await client.GetAsync(address + "&after=" + (string)before["nextCursor"]!, Cancel);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        await app.StopAsync(Cancel);
    }

    [Fact]
    public async Task AmbiguousOfferCannotSetTheCatalogPrice()
    {
        var db = await Published();
        await using var feeds = new RefreshDb(fixture, db);
        await using var writer = await fixture.Connect(db, "test_projection");
        var conflict = new Variant(FeedFixture.Id, "Other", "Delta", "over-ear");
        Assert.True(await PublishAsync(writer, Seed with { PublicationVersion = Seed.PublicationVersion + 1,
            Variants = Seed.Variants.Add(conflict) }, Cancel));
        await feeds.Register("maker", true);
        await feeds.Import("maker", FeedFixture.List(FeedTime, null));
        await feeds.Register("shop", false);
        await feeds.Import("shop", FeedFixture.List(FeedTime, 1));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: feeds.Reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<JsonArray> Rows(string path) =>
            (await client.GetFromJsonAsync<JsonNode>(path, Cancel))!["data"]!.AsArray();
        Assert.Empty(await Rows($"products/{conflict.Id}/offers" + DestinationQuery));
        Assert.Empty(await Rows("products" + DestinationQuery + "&maxTotal=100"));
        var first = Assert.Single(await Rows("products" + DestinationQuery + "&sort=price-asc&limit=1"));
        Assert.Equal("s12-pro", (string)first!["variant"]!["id"]!);
        await app.StopAsync(Cancel);
    }

    [Fact]
    public async Task FieldFilterNeedsSearchRightsAndIndependentProof()
    {
        var db = await WithEvidence();
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<JsonArray> Filter(string query) =>
            (await client.GetFromJsonAsync<JsonNode>("products" + DestinationQuery + "&" + query, Cancel))!["data"]!.AsArray();
        foreach (var name in new[] { "a", "b" })
            Assert.Equal("recorded", await RecordFieldAsync(writer, Claim(name, Weight), Cancel));
        Assert.Single(await Fields(reader));
        Assert.Empty(await Filter("maxWeight=25"));
        var driver = new FieldValue("v1","driver","category",Label:"planar");
        var enclosure = new FieldValue("v1","enclosure","category",Label:"closed");
        foreach (var name in new[] { "a", "b" })
        {
            await ChangeGrantAsync(rights, name, new(2, FieldAccess | Usage.Search, Now.AddDays(1)), Cancel);
            foreach (var value in new[] { Weight, driver, enclosure })
            {
                await Execute(rights, $"""
                    SELECT rights.set_field('{name}','{value.Kind}',2,2,{(int)(FieldAccess | Usage.Search)},
                        '{name}','{name}.invalid','terms',now()+interval '1 day')
                    """);
                var evidence = Claim(name, value, value == Weight ? 2 : 1) with { SourceVersion = 2, FieldVersion = 2 };
                Assert.Equal("recorded", await RecordFieldAsync(writer, evidence, Cancel));
            }
        }
        var match = Assert.Single(await Filter("maxWeight=25&driver=dynamic&driver=planar&enclosure=closed"));
        Assert.Equal(Unit.Id, (string)match!["variant"]!["id"]!);
        Assert.Empty(await Filter("maxWeight=24.999"));
        Assert.Empty(await Filter("driver=dynamic"));
        Assert.Empty(await Filter("enclosure=open"));
        await ChangeGrantAsync(rights, "b", new(3, Usage.None, Now.AddDays(1)), Cancel);
        Assert.Empty(await Filter("driver=planar"));
        await app.StopAsync(Cancel);
    }

    // The live site answers over a few connections that keep their plans. No kept plan may remember an earlier answer.
    [Fact]
    public async Task AKeptConnectionForgetsAValueWhenItsPermissionEnds()
    {
        const Usage searchable = FieldAccess | Usage.Search;
        var db = await WithEvidence();
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = LiveReader(db, seconds: 10);
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<int> Found(string filter = "&maxWeight=25") =>
            (int)(await client.GetFromJsonAsync<JsonNode>("products" + DestinationQuery + filter, Cancel))!["total"]!;
        async Task Allow(long version, Usage second = searchable)
        {
            foreach (var name in new[] { "a", "b" })
            {
                await Execute(rights, $"""
                    SELECT rights.set_field('{name}','weight',2,{version},{(int)(name == "b" ? second : searchable)},'{name}','{name}.invalid','terms',now()+interval '1 day')
                    """);
                var entry = Claim(name, Weight, version - 1) with { SourceVersion = 2, FieldVersion = version };
                Assert.Equal("recorded", await RecordFieldAsync(writer, entry, Cancel));
            }
        }
        foreach (var name in new[] { "a", "b" })
            await ChangeGrantAsync(rights, name, new(2, searchable, Now.AddDays(1)), Cancel);
        await Allow(2);
        var all = await Found("");
        // PostgreSQL settles on a kept plan after five runs.
        for (var run = 0; run < 8; run++) Assert.Equal(1, await Found());

        // Both permissions end now. A plan that remembers when it was made would still count them.
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "UPDATE rights.field_grant SET expires_at=clock_timestamp() WHERE field='weight'");
        Assert.Equal(0, await Found());

        // The second document counts for a filter only with its own permission to be searched.
        await Allow(3, second: FieldAccess);
        Assert.Equal(0, await Found());
        await Allow(4);
        Assert.Equal(1, await Found());
        await ChangeGrantAsync(rights, "b", new(3, Usage.None, Now.AddDays(1)), Cancel);
        Assert.Equal(0, await Found());
        Assert.Equal(all, await Found(""));
        await app.StopAsync(Cancel);
    }

    // A document meets the others about the same value. While it met every document of the list, a request ran out of time here.
    [Fact]
    public async Task AFilterReadsThousandsOfValuesWithinTheTimeOfOneRequest()
    {
        const int flags = (int)(FieldAccess | Usage.Search);
        var db = await WithEvidence();
        await using (var admin = await fixture.Connect(db))
            await Execute(admin, $"""
                SET session_replication_role=replica;
                UPDATE rights.source SET allowed={flags} WHERE source IN ('a','b');
                UPDATE rights.field_grant SET allowed={flags} WHERE field='weight';
                CREATE TEMP TABLE model AS SELECT id,i,jsonb_build_object('Id',id,'Brand','Test','Model',id,'Form','over-ear') AS body
                    FROM generate_series(1,6000) i, LATERAL (SELECT 'many-'||i AS id) name;
                INSERT INTO projection.variant(id,body) SELECT id,body FROM model;
                INSERT INTO projection.hardware(id,variant,version,revision) SELECT id,body,1,'v1' FROM model;
                INSERT INTO projection.evidence(source,id,field,sequence,field_version,hardware_version,digest,url,observed_at,body)
                    SELECT source,id,'weight',1,1,1,repeat(source,64),'https://'||source||'.invalid/product',now()-interval '1 day',
                        jsonb_build_object('Revision','v1','Kind','weight','Unit','g','Number',i,'Label',NULL,'Curve',NULL)
                    FROM model,unnest(ARRAY['a','b']) source;
                INSERT INTO projection.evidence_head SELECT id,'weight',source,1 FROM model,unnest(ARRAY['a','b']) source;
                ANALYZE
                """);
        await using var reader = LiveReader(db, seconds: 5);
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        var page = await client.GetFromJsonAsync<JsonNode>("products" + DestinationQuery + "&limit=36&maxWeight=1000", Cancel);
        Assert.Equal((1000, 36), ((int)page!["total"]!, page["data"]!.AsArray().Count));
        await app.StopAsync(Cancel);
    }

    private NpgsqlDataSource LiveReader(string db, int seconds) => ReaderDatabase.Configure(
        new NpgsqlConnectionStringBuilder(fixture.Connection(db, "test_reader"))
            { Pooling = true, MaxPoolSize = 1, CommandTimeout = seconds }.ConnectionString)!;
}
