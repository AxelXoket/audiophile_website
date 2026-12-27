using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Catalog.Contracts;
using Catalog.Publication;
using Npgsql;
using Xunit;
using static Catalog.Publication.PostgresPublisher;
using static Catalog.Tests.DatabaseFixture;

namespace Catalog.Tests;

/// <summary>The two files of a small set: the record of each model and the approval that holds its digests.</summary>
internal sealed class ContentFolder : IDisposable
{
    internal readonly string Path = Directory.CreateTempSubdirectory("content").FullName;
    internal readonly JsonArray Entries = [];
    internal JsonObject Approval = new();

    internal static JsonObject Entry(string model, params JsonObject[] opinions) => new()
    {
        ["brand"] = "Maker", ["model"] = model, ["option"] = "standard",
        ["description"] = new JsonObject
        {
            ["en"] = "Character: An \"open\" pair \\ " + model + ".", ["tr"] = "Karakter: A\u00e7\u0131k, \u015feffaf bir \u00e7ift, " + model + ".",
            ["measured"] = new JsonArray(new JsonObject { ["topic"] = "maker specifications", ["url"] = "https://maker.example/one" })
        },
        ["opinions"] = new JsonArray(opinions), ["videos"] = new JsonArray(Video(model.PadRight(11, '_')))
    };

    internal static JsonObject Opinion(int post, string topic = "bass", string position = "positive", string text = "Deep bass.",
        string forum = "https://forum.headphones.com/p/{0}", int days = 6) => new()
    {
        ["url"] = string.Format(forum, post), ["posted"] = "2026-01-02", ["seen"] = DateTime.UtcNow.AddDays(-days).ToString("yyyy-MM-dd"), ["topic"] = topic, ["setting"] = "home", ["position"] = position,
        ["summary"] = new JsonObject { ["en"] = text, ["tr"] = "Derin bas: " + text }
    };

    /// <summary>An entry of the one maker whose sites the approval names.</summary>
    internal static JsonObject Priced(string model, params JsonObject[] prices)
    {
        var entry = Entry(model);
        entry["brand"] = "Focal";
        entry["prices"] = new JsonArray(prices);
        return entry;
    }

    internal static JsonObject Price(string country, string? currency, decimal? amount, int days = 6, string status = "available") => new()
    {
        ["country"] = country, ["currency"] = currency, ["amount"] = amount, ["taxIncluded"] = country == "US" || amount == null ? null : true, ["seller"] = "Focal",
        ["url"] = "https://www.focal.com/" + country.ToLowerInvariant() + "/one?country=" + country, ["seen"] = DateTime.UtcNow.AddDays(-days).ToString("yyyy-MM-dd"),
        ["status"] = status
    };

    internal static JsonObject Video(string id) => new()
    {
        ["id"] = id, ["channel"] = "Channel", ["published"] = "2026-02-03", ["lang"] = "en", ["method"] = "listening", ["disclosure"] = "unknown",
        ["checks"] = new JsonObject { ["reachable"] = true, ["regions"] = new JsonArray("DE", "TR") }
    };

    /// <summary>Approves everything the entries hold now and writes both files.</summary>
    internal ContentFolder Approve()
    {
        Approval = new JsonObject
        {
            ["approved"] = "2026-12-26", ["makers"] = new JsonObject { ["Focal"] = new JsonArray("focal.com", "focal.example") },
            ["records"] = new JsonArray([.. Entries.Select(entry => (JsonNode)new JsonObject
            {
                ["id"] = "maker-" + ((string)entry!["model"]!).ToLowerInvariant(), ["form"] = "over-ear", ["page"] = "https://maker.example/" + entry["model"],
                ["brand"] = (string)entry["brand"]!, ["model"] = (string)entry["model"]!, ["option"] = "standard", ["description"] = Digest(entry["description"]!),
                ["prices"] = entry["prices"] == null ? null : new JsonObject(entry["prices"]!.AsArray().DistinctBy(item => (string)item!["country"]!)
                    .Select(item => KeyValuePair.Create((string)item!["country"]!, (JsonNode?)Digest(item)))),
                ["opinions"] = new JsonObject(entry["opinions"]!.AsArray().Select(item => KeyValuePair.Create(item!["url"] + " " + item["topic"], (JsonNode?)Digest(item)))),
                ["videos"] = new JsonObject(entry["videos"]!.AsArray().Select(item => KeyValuePair.Create((string)item!["id"]!, (JsonNode?)Digest(item))))
            })])
        };
        return Save();
    }

    internal ContentFolder Save()
    {
        File.WriteAllText(System.IO.Path.Combine(Path, "content-review.json"), Entries.ToJsonString());
        File.WriteAllText(System.IO.Path.Combine(Path, "approved-content.json"), Approval.ToJsonString());
        return this;
    }

    internal CuratedModel[] Read() => CuratedContent.Read(Path);

    private static string Digest(JsonNode item) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(
        Sorted(item)!.ToJsonString(new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))));

    private static JsonNode? Sorted(JsonNode? item) => item switch
    {
        JsonObject pairs => new JsonObject(pairs.OrderBy(pair => pair.Key, StringComparer.Ordinal).Select(pair => KeyValuePair.Create(pair.Key, Sorted(pair.Value)))),
        JsonArray list => new JsonArray([.. list.Select(Sorted)]),
        _ => item?.DeepClone()
    };

    public void Dispose() => Directory.Delete(Path, true);
}

// The files are judged before anything is written, so these tests start no database.
public sealed class CuratedFileTests
{
    private static readonly string Recorded = Path.Combine(new DirectoryInfo(AppContext.BaseDirectory).Parent!.Parent!.Parent!.Parent!.Parent!.FullName, "services", "ingestion");

    [Fact]
    public void TheRecordedApprovalCoversEveryModel()
    {
        var models = CuratedContent.Read(Recorded);
        using var approval = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(Recorded, "approved-content.json")));
        var ids = approval.RootElement.GetProperty("records").EnumerateArray().Select(record => record.GetProperty("id").GetString()!).ToArray();
        Assert.True(ids.Length >= 28);
        Assert.Equal(ids, models.Select(model => model.Variant.Id));
        Assert.All(models, model => Assert.NotNull(model.Video));
    }

    [Fact]
    public void EveryApprovedPostStaysAndSaysAllItsSentences()
    {
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1), ContentFolder.Opinion(1, "treble", "mixed", "Bright."),
            ContentFolder.Opinion(2, "bass", "negative", "Thin bass."), ContentFolder.Opinion(3, "treble", "negative", "Dull."),
            ContentFolder.Opinion(4, "bass", "mixed", "Soft bass.", "https://www.computerbase.de/forum/posts/{0}/")));
        var model = Assert.Single(folder.Approve().Read());
        Assert.Equal([("The HEADPHONE Community", "https://forum.headphones.com/p/1", "bass", "Deep bass. Bright."),
                ("The HEADPHONE Community", "https://forum.headphones.com/p/1", "treble", "Deep bass. Bright."),
                ("The HEADPHONE Community", "https://forum.headphones.com/p/2", "bass", "Thin bass."),
                ("The HEADPHONE Community", "https://forum.headphones.com/p/3", "treble", "Dull."),
                ("ComputerBase", "https://www.computerbase.de/forum/posts/4/", "bass", "Soft bass.")],
            model.Posts.Select(post => (post.Source, post.Url, post.Topic, post.En)));
        Assert.Equal(("Maker", "maker.example"), (model.Source, model.Host));
    }

    public static readonly TheoryData<string, string> Faults = new()
    {
        { "text", "Maker One: description: changed after its approval" },
        { "source", "Maker One: description: changed after its approval" },
        { "summary", "Maker One: https://forum.headphones.com/p/1 bass: changed after its approval" },
        { "position", "Maker One: https://forum.headphones.com/p/1 bass: changed after its approval" },
        { "clip", "Maker One: One________: changed after its approval" },
        { "no opinion", "Maker One: approved but not recorded: https://forum.headphones.com/p/1 bass" },
        { "no clip", "Maker One: approved but not recorded: One________" },
        { "twice", "Maker One: recorded twice" },
        { "no entry", "Maker One: not recorded once" },
        { "two entries", "Maker One: not recorded once" },
        { "one identity", "maker-one: two models under one identity" },
        { "two hosts", "Maker: one source on two hosts" },
        { "unknown forum", "Maker One: no name for the forum of https://forum.example/posts/7" },
        { "long", "Maker One: the summaries of one post are longer than 256 characters: https://forum.headphones.com/p/1" },
        { "empty text", "Maker One: description: incomplete" },
        { "no model", "No approved model." }
    };

    [Theory]
    [MemberData(nameof(Faults))]
    public void AFaultInTheFilesStopsTheWholeSetAndNamesTheRecord(string fault, string said)
    {
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1)));
        folder.Entries.Add(ContentFolder.Entry("Two"));
        Assert.Equal(2, folder.Approve().Read().Length);
        JsonNode one = folder.Entries[0]!, opinion = one["opinions"]![0]!;
        var records = folder.Approval["records"]!.AsArray();
        // The first group changes the record after its approval. The second one is approved with its fault.
        switch (fault)
        {
            case "text": one["description"]!["tr"] = "Karakter: Kapal\u0131."; break;
            case "source": one["description"]!["measured"]![0]!["url"] = "https://maker.example/two"; break;
            case "summary": opinion["summary"]!["en"] = "Deeper bass."; break;
            case "position": opinion["position"] = "negative"; break;
            case "clip": one["videos"]![0]!["disclosure"] = "independent"; break;
            case "no opinion": one["opinions"]!.AsArray().Clear(); break;
            case "no clip": one["videos"]!.AsArray().Clear(); break;
            case "twice": one["opinions"]!.AsArray().Add(opinion.DeepClone()); break;
            case "no entry": folder.Entries.RemoveAt(0); break;
            case "two entries": folder.Entries.Add(one.DeepClone()); break;
            case "one identity": records[1]!["id"] = "maker-one"; break;
            case "two hosts": records[1]!["page"] = "https://shop.maker.example/two"; break;
            case "no model": records.Clear(); break;
            case "unknown forum": opinion["url"] = "https://forum.example/posts/7"; folder.Approve(); break;
            case "long": opinion["summary"]!["tr"] = new string('b', 257); folder.Approve(); break;
            case "empty text": one["description"]!["en"] = null; folder.Approve(); break;
        }
        Assert.Equal(said, Assert.Throws<InvalidDataException>(() => folder.Save().Read()).Message);
    }

    [Theory]
    [InlineData("url", "https://eu.focal.com/one", true)]
    [InlineData("url", "https://focal.com/one", true)]
    [InlineData("url", "https://www.focal.example/", true)]
    [InlineData("url", "https://www.focal.com/one?country=TR", true)]
    [InlineData("url", "https://www.focal.com/one?variant=Black-1", true)]
    [InlineData("url", "https://www.focal.com/one?ref=page", false)]
    [InlineData("url", "https://www.focal.com/one?country=tr", false)]
    [InlineData("url", "https://www.focal.com/one?country=TR&variant=1", false)]
    [InlineData("url", "https://www.focal.com/one#price", false)]
    [InlineData("url", "https://www.focal,com/one", false)]
    [InlineData("url", "http://www.focal.com/one", false)]
    [InlineData("url", "https://www.focal.com:8443/one", false)]
    [InlineData("url", "https://shop@focal.com/one", false)]
    [InlineData("url", "https://notfocal.com/one", false)]
    [InlineData("url", "https://focal.com.shop.example/one", false)]
    [InlineData("url", "https://WWW.focal.com/one", false)]
    [InlineData("url", "https://www.focal.com", false)]
    [InlineData("url", "https://www.focal.com/one two", false)]
    [InlineData("url", "https://www.focal.com/one\n", false)]
    [InlineData("url", "one", false)]
    [InlineData("amount", 0.01, true)]
    [InlineData("amount", 0, false)]
    [InlineData("amount", -1, false)]
    [InlineData("amount", 9.999, false)]
    [InlineData("amount", 9999999999.99, true)]
    [InlineData("amount", 10000000000, false)]
    [InlineData("currency", "USD", false)]
    [InlineData("country", "FR", true)]
    [InlineData("country", "TR", true)]
    [InlineData("country", "EU", true)]
    [InlineData("currency", null, false)]
    [InlineData("amount", null, false)]
    [InlineData("country", "de", false)]
    [InlineData("country", "de-DE", false)]
    [InlineData("country", "XQ", false)]
    [InlineData("country", "150", false)]
    [InlineData("seller", " ", false)]
    [InlineData("seller", "<b>Focal</b>", false)]
    [InlineData("status", null, true)]
    [InlineData("status", "out-of-stock", true)]
    [InlineData("status", "discontinued", true)]
    [InlineData("status", "sale", false)]
    [InlineData("status", "unpublished", false)]
    public void AListPriceComesFromItsMakerInTheMoneyOfItsCountry(string field, object? value, bool taken)
    {
        using var folder = new ContentFolder();
        var price = ContentFolder.Price("DE", "EUR", 199.9m);
        price[field] = JsonSerializer.SerializeToNode(value);
        folder.Entries.Add(ContentFolder.Priced("One", price));
        folder.Approve();
        if (taken) Assert.Equal(value?.ToString(), JsonSerializer.SerializeToNode(Assert.Single(Assert.Single(folder.Read()).Prices), JsonSerializerOptions.Web)![field]?.ToString());
        else Assert.Equal("Focal One: no list price of the maker: " + price["country"], Assert.Throws<InvalidDataException>(folder.Read).Message);
    }

    [Theory]
    [InlineData("amount", "Focal One: DE: changed after its approval")]
    [InlineData("gone", "Focal One: approved but not recorded: DE")]
    [InlineData("twice", "Focal One: recorded twice")]
    [InlineData("four", "Focal One: more than three list prices")]
    [InlineData("tax", "Focal One: DE: incomplete")]
    [InlineData("brand", "Maker One: no list price of the maker: DE")]
    [InlineData("zeros", "Focal One: no list price of the maker: DE")]
    [InlineData("address", "Focal One: no list price of the maker: DE")]
    [InlineData("seller", "Focal One: no list price of the maker: DE")]
    [InlineData("sites", "Focal One: no list price of the maker: DE")]
    [InlineData("euro of the union", "Focal One: no list price of the maker: EU")]
    [InlineData("every site", "No site of a maker: com")]
    [InlineData("port", "No site of a maker: focal.com:8443")]
    public void AFaultInTheListPricesStopsTheWholeSet(string fault, string said)
    {
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Priced("One", ContentFolder.Price("DE", "EUR", 199.9m), ContentFolder.Price("GB", "GBP", 179m), ContentFolder.Price("US", "USD", 219m)));
        Assert.Equal(3, Assert.Single(folder.Approve().Read()).Prices.Length);
        var prices = folder.Entries[0]!["prices"]!.AsArray();
        switch (fault)
        {
            case "amount": prices[0]!["amount"] = 149.9m; break;
            case "gone": prices.RemoveAt(0); break;
            case "twice": prices.Add(ContentFolder.Price("DE", "EUR", 189.9m)); folder.Approve(); break;
            case "four": prices.Add(ContentFolder.Price("TR", "TRY", 9999m)); folder.Approve(); break;
            // Whether the tax is included may be unknown, but the file has to say so.
            case "tax": prices[0]!.AsObject().Remove("taxIncluded"); folder.Approve(); break;
            case "zeros": prices[0]!["amount"] = 199.900m; folder.Approve(); break;
            case "address": prices[0]!["url"] = "https://www.focal.com/".PadRight(513, 'a'); folder.Approve(); break;
            case "seller": prices[0]!["seller"] = new string('a', 101); folder.Approve(); break;
            case "brand": folder.Entries[0]!["brand"] = "Maker"; folder.Approve(); break;
            case "sites": folder.Approval.Remove("makers"); break;
            case "every site": folder.Approval["makers"]!["Focal"]![0] = "com"; break;
            case "port": folder.Approval["makers"]!["Focal"]![1] = "focal.com:8443"; break;
            case "euro of the union": prices[0] = ContentFolder.Price("EU", "USD", 199.9m); folder.Approve(); break;
        }
        Assert.Equal(said, Assert.Throws<InvalidDataException>(() => folder.Save().Read()).Message);
    }

    [Theory]
    [InlineData("status", "unpublished", true)]
    [InlineData("status", "discontinued", true)]
    [InlineData("status", "available", false)]
    [InlineData("status", null, false)]
    [InlineData("currency", "CNY", false)]
    [InlineData("taxIncluded", true, false)]
    [InlineData("seller", " ", false)]
    [InlineData("country", "cn", false)]
    public void ARecordWithoutAnAmountSaysWhy(string field, object? value, bool taken)
    {
        using var folder = new ContentFolder();
        var price = ContentFolder.Price("CN", null, null, status: "unpublished");
        price[field] = JsonSerializer.SerializeToNode(value);
        folder.Entries.Add(ContentFolder.Priced("One", price));
        folder.Approve();
        if (taken) Assert.Null(Assert.Single(Assert.Single(folder.Read()).Prices).Amount);
        else Assert.Equal("Focal One: no list price of the maker: " + price["country"], Assert.Throws<InvalidDataException>(folder.Read).Message);
    }

    [Fact]
    public void ABrandWithASitePerRegionHasASourcePerRegion()
    {
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One"));
        folder.Entries.Add(ContentFolder.Entry("Two"));
        folder.Approve().Approval["records"]![1]!["page"] = "https://us.maker.example/two";
        Assert.Equal([("Maker", "maker.example"), ("Maker US", "us.maker.example")], folder.Save().Read().Select(model => (model.Source, model.Host)));
    }
}

public sealed partial class CatalogTests
{
    /// <summary>A clock that a test moves. It notes each wait and ends it at once. The database keeps its own time.</summary>
    private sealed class ShiftedClock : TimeProvider
    {
        internal TimeSpan Shift;
        internal readonly ConcurrentQueue<TimeSpan> Waits = [];
        internal Action<int>? Waited;
        public override DateTimeOffset GetUtcNow() => base.GetUtcNow() + Shift;
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Waits.Enqueue(dueTime);
            Waited?.Invoke(Waits.Count);
            return base.CreateTimer(callback, state, TimeSpan.Zero, period);
        }
    }

    private sealed class ContentDesk(DatabaseFixture fixture, string db) : IAsyncDisposable
    {
        internal readonly NpgsqlDataSource Reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        private readonly NpgsqlDataSource projection = NpgsqlDataSource.Create(fixture.Connection(db, "test_projection"));
        private readonly NpgsqlDataSource rights = NpgsqlDataSource.Create(fixture.Connection(db, "test_rights"));
        internal readonly ConcurrentQueue<string> Asked = [], Said = [];
        internal readonly ShiftedClock Clock = new();
        internal Func<string, HttpResponseMessage> Answer = _ => Belongs("Channel");

        internal static HttpResponseMessage Belongs(string channel) => new(HttpStatusCode.OK) { Content = JsonContent.Create(new { author_name = channel, title = "T" }) };

        internal Task<CuratedResult> Load(CuratedModel[] models) => With(content => content.LoadAsync(models, Cancel));

        internal async Task<T> With<T>(Func<CuratedContent, Task<T>> run)
        {
            Asked.Clear(); Said.Clear();
            using var web = new HttpClient(new FeedFixture.Transport(request =>
            {
                Assert.StartsWith("https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D", request.RequestUri!.OriginalString);
                var id = request.RequestUri.OriginalString[^11..];
                Asked.Enqueue(id);
                return Answer(id);
            }));
            return await run(new(Reader, projection, rights, web, Clock, Said.Enqueue));
        }

        /// <summary>Loads the set, expects it to be shown as approved, and expects a second run to ask and write nothing.</summary>
        internal async Task<CuratedResult> Settle(CuratedModel[] models)
        {
            var first = await Load(models);
            Assert.Empty(first.Missing);
            var state = await State();
            var second = await Load(models);
            Assert.Equal(first with { Written = 0, Missing = [] }, second with { Missing = [] });
            Assert.Empty(second.Missing);
            Assert.Empty(Asked);
            Assert.Equal(state, await State());
            return first;
        }

        // The counters of the checkpoint move with every publication, every submission and every grant.
        internal async Task<string> State()
        {
            await using var admin = await fixture.Connect(db);
            return (string)(await Scalar(admin, "SELECT to_jsonb(c)::text FROM projection.checkpoint c"))!;
        }

        internal async Task<Snapshot> Page(string id, string market = "TR")
        {
            await using var command = Reader.CreateCommand($$"""SELECT read_model.detail('{{{id}}}','{"Market":"{{market}}","ShipTo":"{{market}}","Currency":"EUR"}')::text""");
            return JsonSerializer.Deserialize<Snapshot>((string)(await command.ExecuteScalarAsync(Cancel))!)!;
        }

        public async ValueTask DisposeAsync()
        {
            await Reader.DisposeAsync(); await projection.DisposeAsync(); await rights.DisposeAsync();
        }
    }

    [Fact]
    public async Task TheRecordedSetLoadsOnceAndEveryModelHasAPage()
    {
        var db = await fixture.CreateDatabase();
        await using var desk = new ContentDesk(fixture, db);
        var folder = Path.Combine(new DirectoryInfo(AppContext.BaseDirectory).Parent!.Parent!.Parent!.Parent!.Parent!.FullName, "services", "ingestion");
        // The record keeps its dates. The test looks at it as if it was made this week, so it does not end with the year of the posts.
        var recent = new DateTimeOffset(DateTime.UtcNow.Date.AddDays(-6), TimeSpan.Zero);
        CuratedModel[] models = [.. CuratedContent.Read(folder).Select(model => model with { Posts = [.. model.Posts.Select(post => post with { Seen = recent })],
            Prices = [.. model.Prices.Select(price => price with { Seen = DateOnly.FromDateTime(recent.UtcDateTime) })] })];
        var channels = models.ToDictionary(model => model.Video!.Id, model => model.Video!.Channel);
        desk.Answer = id => ContentDesk.Belongs(channels[id]);
        // A grant that was given before the first publication moves the counter of the rights.
        await using (var early = await fixture.Connect(db, "test_rights")) await ChangeGrantAsync(early, "early", new(1, Usage.Display, DateTimeOffset.UtcNow.AddDays(1)), Cancel);

        var result = await desk.Settle(models);
        var voices = models.Sum(model => model.Posts.Length);
        Assert.True(models.Length >= 28 && voices >= 100, voices.ToString());
        Assert.Equal((models.Length, 2 * models.Length, voices, models.Length, models.Sum(model => model.Prices.Length)),
            (result.Models, result.Texts, result.Opinions, result.Videos, result.Prices));

        await using var api = DemoServer.Create(0, TimeProvider.System, database: desk.Reader);
        await api.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(api.Urls.Single()));
        async Task<JsonNode> Get(string path, string query = "") => (await client.GetFromJsonAsync<JsonNode>(path + "?lang=tr&market=TR&shipTo=TR&currency=TRY" + query, Cancel))!;
        // The catalog lists a model without a price.
        var listed = new List<string>();
        for (string? cursor = ""; cursor != null;)
        {
            var list = await Get("products", "&limit=20" + (cursor == "" ? "" : "&after=" + Uri.EscapeDataString(cursor)));
            listed.AddRange(list["data"]!.AsArray().Select(row => (string)row!["variant"]!["id"]!));
            cursor = (string?)list["nextCursor"];
        }
        Assert.Equal(models.Select(model => model.Variant.Id).Order(StringComparer.Ordinal), listed.Order(StringComparer.Ordinal));
        foreach (var model in models)
        {
            var page = (await Get("products/" + model.Variant.Id))["data"]!;
            var text = Assert.Single(page["editorial"]!.AsArray())!;
            Assert.Equal((model.Tr, model.Page), ((string)text["body"]!, (string)text["url"]!));
            Assert.Equal(model.Video!.Id, (string?)page["reviewVideo"]!["videoId"]);
            Assert.Equal(model.Prices.Length > 0, page["listPrice"] != null);
            Assert.Equal(model.Posts.Select(post => post.Url).ToHashSet(), (page["opinions"]?.AsArray() ?? []).SelectMany(group => group!["references"]!.AsArray()).Select(post => (string)post!["url"]!).ToHashSet());
        }

        // A model without a barcode has a name of its own as its identity. It works wherever a barcode does.
        var named = models.Select(model => model.Variant.Id).Where(id => !id.StartsWith("gtin-", StringComparison.Ordinal)).ToArray();
        Assert.Equal(5, named.Length);
        using (var compared = await client.PostAsJsonAsync("comparisons?lang=tr&market=TR&shipTo=TR&currency=TRY", new { ids = named.Take(4) }, Cancel))
            Assert.Equal(named.Take(4), (await compared.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["data"]!.AsArray().Select(row => (string)row!["variant"]!["id"]!));
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var member = await host.Client();
        var auth = await SignIn(host, member, "101");
        foreach (var model in models.Where(model => named.Contains(model.Variant.Id)))
        {
            Assert.Contains(model.Variant.Id, (await Get("search", "&q=" + Uri.EscapeDataString(model.Variant.Model)))["data"]!.AsArray().Select(row => (string)row!["variant"]!["id"]!));
            await Request(member, HttpMethod.Put, "collection/" + model.Variant.Id, 204, auth.Token);
            var comment = await Discuss(member, "comments/" + model.Variant.Id, auth.Token, new { text = "A comment.", name = "Fixture" });
            Assert.Equal((string?)comment["id"], (string?)Assert.Single((await Request(member, HttpMethod.Get, "comments/" + model.Variant.Id, 200))!["items"]!.AsArray())!["id"]);
        }
        Assert.Equal(named.Length, (await Request(member, HttpMethod.Get, "collection", 200))!.AsArray().Count);
    }

    [Fact]
    public async Task EveryChangeOfTheFilesReachesThePageAndNothingElseIsWritten()
    {
        await using var desk = new ContentDesk(fixture, await fixture.CreateDatabase());
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1), ContentFolder.Opinion(2, "treble", "mixed", "Bright.")));
        folder.Entries.Add(ContentFolder.Entry("Two", ContentFolder.Opinion(3, "bass", "negative", "Thin."),
            ContentFolder.Opinion(4, "bass", "positive", "Full.", "https://www.computerbase.de/forum/posts/{0}/")));
        JsonNode one = folder.Entries[0]!, two = folder.Entries[1]!;
        async Task<(string[] Texts, string[] Posts, string[] Clips)> Shown(string id)
        {
            var page = await desk.Page(id);
            return (page.Editorial.Select(text => text.Body).ToArray(),
                page.Opinions.SelectMany(group => group.References.Select(post => $"{post.Url.TrimEnd('/')[^1]} {group.Topic} {group.Positive}{group.Mixed}{group.Negative} {post.SummaryEn}")).Order().ToArray(),
                [.. page.ReviewVideos.Select(clip => clip.VideoId + " " + clip.Disclosure)]);
        }
        Task<CuratedResult> Settle() => desk.Settle(folder.Approve().Read());

        Assert.Equal((2, 4, 4, 2), await Settle() is var r ? (r.Models, r.Texts, r.Opinions, r.Videos) : default);
        var page = await Shown("maker-one");
        Assert.Equal([(string)one["description"]!["en"]!, (string)one["description"]!["tr"]!], page.Texts);
        Assert.Equal(["1 bass 100 Deep bass.", "2 treble 010 Bright."], page.Posts);
        Assert.Equal(["3 bass 101 Thin.", "4 bass 101 Full."], (await Shown("maker-two")).Posts);
        var source = Assert.Single((await desk.Page("maker-one")).Editorial, text => text.Lang == "en");
        Assert.Equal(("Maker", "maker.example", "https://maker.example/One"), (source.Source, source.License, source.Url));

        // Another text, another summary, another position, a post that lost its approval and a new one.
        one["description"]!["en"] = "Character: Closed.";
        one["opinions"]![0]!["summary"]!["en"] = "Deeper bass.";
        one["opinions"]!.AsArray().RemoveAt(1);
        two["opinions"]![1]!["position"] = "mixed";
        two["opinions"]!.AsArray().Add(ContentFolder.Opinion(5, "comfort", "positive", "Light."));
        await Settle();
        Assert.Equal("Character: Closed.", (await Shown("maker-one")).Texts[0]);
        Assert.Equal(["1 bass 100 Deeper bass."], (await Shown("maker-one")).Posts);
        Assert.Equal(["3 bass 011 Thin.", "4 bass 011 Full.", "5 comfort 100 Light."], (await Shown("maker-two")).Posts);

        // Only the position changes, in a group with one post. The page shows it as a count alone.
        one["opinions"]![0]!["position"] = "negative";
        await Settle();
        Assert.Equal(["1 bass 001 Deeper bass."], (await Shown("maker-one")).Posts);

        // Another video, another disclosure of the same video, and one market less.
        one["videos"]![0]!["id"] = "abcdefghijk";
        two["videos"]![0]!["disclosure"] = "sponsored";
        await Settle();
        Assert.Equal(["abcdefghijk unknown"], (await Shown("maker-one")).Clips);
        Assert.Equal(["Two________ sponsored"], (await Shown("maker-two")).Clips);
        one["videos"]![0]!["checks"]!["regions"] = new JsonArray("DE");
        two["videos"]!.AsArray().Clear();
        await Settle();
        Assert.Equal((0, 1), ((await desk.Page("maker-one")).ReviewVideos.Length, (await desk.Page("maker-one", "DE")).ReviewVideos.Length));
        Assert.Equal((0, 0), ((await desk.Page("maker-two")).ReviewVideos.Length, (await desk.Page("maker-two", "DE")).ReviewVideos.Length));

        // A model leaves with its content.
        folder.Entries.RemoveAt(1);
        Assert.Equal(1, (await Settle()).Models);
        Assert.Empty((await desk.Page("maker-two")).Variants);
        // Another one enters, and the first one takes another form.
        folder.Entries.Add(ContentFolder.Entry("Three", ContentFolder.Opinion(6, text: "Even.")));
        var models = folder.Approve().Read();
        models[0] = models[0] with { Variant = models[0].Variant with { Form = "in-ear" } };
        await desk.Settle(models);
        Assert.Equal("in-ear", Assert.Single((await desk.Page("maker-one")).Variants).Form);
        Assert.Equal((2, 1), await Shown("maker-one") is var first ? (first.Texts.Length, first.Posts.Length) : default);
        Assert.Equal(["6 bass 100 Even."], (await Shown("maker-three")).Posts);
    }

    [Fact]
    public async Task TheListPriceOfTheMarketIsShownForNinetyDaysAndIsNoOffer()
    {
        await using var desk = new ContentDesk(fixture, await fixture.CreateDatabase());
        using var folder = new ContentFolder();
        static JsonObject Of(string country, string currency, decimal amount, int days = 6) => ContentFolder.Price(country, currency, amount, days);
        folder.Entries.Add(ContentFolder.Priced("One", Of("US", "USD", 219m), Of("DE", "EUR", 199.9m), Of("TR", "TRY", 9999m)));
        folder.Entries.Add(ContentFolder.Priced("Two", Of("US", "USD", 219m), Of("FR", "EUR", 189m), Of("DE", "EUR", 199m)));
        folder.Entries.Add(ContentFolder.Priced("Three", Of("JP", "JPY", 30000m), Of("US", "USD", 219m)));
        folder.Entries.Add(ContentFolder.Priced("Four", Of("JP", "JPY", 30000m)));
        folder.Entries.Add(ContentFolder.Entry("Five"));
        folder.Entries.Add(ContentFolder.Priced("Six", Of("TR", "TRY", 9999m, 90), Of("DE", "EUR", 199m)));
        var silent = ContentFolder.Price("CN", null, null, status: "unpublished");
        folder.Entries.Add(ContentFolder.Priced("Seven", silent));
        folder.Entries.Add(ContentFolder.Priced("Eight", ContentFolder.Price("TR", null, null, status: "discontinued"), Of("JP", "JPY", 30000m)));
        folder.Entries.Add(ContentFolder.Priced("Nine", Of("DE", "EUR", 199m), Of("EU", "EUR", 189m)));
        Assert.Equal(16, (await desk.Settle(folder.Approve().Read())).Prices);

        var clock = new ShiftedClock();
        await using var api = DemoServer.Create(0, clock, database: desk.Reader);
        await api.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(api.Urls.Single()));
        async Task<JsonNode> Get(string path, string market, string more = "") =>
            (await client.GetFromJsonAsync<JsonNode>($"{path}?lang=en&market={market}&shipTo={market}&currency=EUR{more}", Cancel))!;
        static string? Country(JsonNode? row) => row!.AsObject().TryGetPropertyValue("listPrice", out var price) ? (string?)price?["country"] ?? "none" : "missing";
        // The market first, then the whole euro area, then euros by the letters of the country, then dollars, then whatever is left. A record without an
        // amount comes last, even that of the market.
        // The price that the last model had for Turkey is ninety days old, so the one in euros takes its place.
        foreach (var (market, shown) in new[] { ("TR", "TR DE US JP none DE CN JP EU"), ("DE", "DE DE US JP none DE CN JP DE"), ("FR", "DE FR US JP none DE CN JP EU"), ("US", "US US US JP none DE CN JP EU"), ("JP", "DE DE JP JP none DE CN JP EU") })
        {
            var ids = new[] { "one", "two", "three", "four", "five", "six", "seven", "eight", "nine" }.Select(name => "maker-" + name).ToArray();
            var cards = (await Get("products", market))["data"]!.AsArray().ToDictionary(row => (string)row!["variant"]!["id"]!, Country);
            Assert.Equal(shown, string.Join(" ", ids.Select(id => cards[id])));
            Assert.Equal(shown, string.Join(" ", await Task.WhenAll(ids.Select(async id => Country((await Get("products/" + id, market))["data"])))));
            using var compared = await client.PostAsJsonAsync($"comparisons?lang=en&market={market}&shipTo={market}&currency=EUR", new { ids = ids[..4] }, Cancel);
            Assert.Equal(string.Join(" ", shown.Split(' ')[..4]), string.Join(" ", (await compared.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["data"]!.AsArray().Select(Country)));
        }

        // The page carries what the file says, in the money of the maker, and names no total for it.
        var page = await Get("products/maker-one", "DE");
        var said = folder.Entries[0]!["prices"]![1]!;
        Assert.True(JsonNode.DeepEquals(said, page["data"]!["listPrice"]), page["data"]!["listPrice"]!.ToJsonString());
        Assert.True(JsonNode.DeepEquals(silent, (await Get("products/maker-seven", "DE"))["data"]!["listPrice"]));
        Assert.Null(page["data"]!["lowestTotal"]);
        Assert.Null(page["data"]!["lowestOffer"]);
        Assert.Empty((await Get("products/maker-one/offers", "DE"))["data"]!.AsArray());
        async Task<string[]> Order(string sort) => [.. (await Get("products", "DE", "&sort=" + sort))["data"]!.AsArray().Select(row => (string)row!["variant"]!["id"]!)];
        Assert.Equal(9, (await Order("name")).Length);
        Assert.Equal(await Order("name"), await Order("price-asc"));
        Assert.Empty((await Get("products", "DE", "&maxTotal=100000"))["data"]!.AsArray());
        Assert.Empty((await Get("products", "DE", "&inStock=true"))["data"]!.AsArray());
        Assert.Equal("DE", Country(Assert.Single((await Get("search", "DE", "&q=Focal%20One"))["data"]!.AsArray(), row => (string)row!["variant"]!["id"]! == "maker-one")));

        // It ends at midnight, ninety days after the day it was seen. The page may not be kept beyond that.
        var end = new DateTimeOffset(DateOnly.Parse((string)said["seen"]!, System.Globalization.CultureInfo.InvariantCulture).AddDays(90), default, TimeSpan.Zero);
        clock.Shift = end.AddMinutes(-2) - DateTimeOffset.UtcNow;
        page = await Get("products/maker-one", "DE");
        Assert.Equal(("DE", end), (Country(page["data"]), (DateTimeOffset)page["displayUntil"]!));
        clock.Shift = end - DateTimeOffset.UtcNow;
        Assert.Equal("none", Country((await Get("products/maker-one", "DE"))["data"]));
    }

    [Fact]
    public async Task AModelThatLeavesTheSetTakesItsListPricesAlong()
    {
        var db = await fixture.CreateDatabase();
        await using var desk = new ContentDesk(fixture, db);
        await using var admin = await fixture.Connect(db);
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Priced("One", ContentFolder.Price("DE", "EUR", 199.9m), ContentFolder.Price("US", "USD", 219m)));
        folder.Entries.Add(ContentFolder.Priced("Two", ContentFolder.Price("DE", "EUR", 99m)));
        const string All = "maker-one DE maker-one US maker-two DE";
        Task<object?> Rows() => Scalar(admin, "SELECT string_agg(id || ' ' || country,' ' ORDER BY id,country) FROM projection.list_price");
        await desk.Settle(folder.Approve().Read());
        Assert.Equal(All, await Rows());

        // A run that breaks off at the prices leaves the model in the catalog, so the next run takes both down.
        var gone = folder.Entries[0]!;
        folder.Entries.RemoveAt(0);
        var rest = folder.Approve().Read();
        await Execute(admin, "REVOKE EXECUTE ON FUNCTION rights.set_list_prices FROM catalog_rights");
        await Assert.ThrowsAsync<PostgresException>(() => desk.Load(rest));
        Assert.Equal(All, await Rows());
        await Execute(admin, "GRANT EXECUTE ON FUNCTION rights.set_list_prices TO catalog_rights");
        await desk.Settle(rest);
        Assert.Equal("maker-two DE", await Rows());

        folder.Entries.Insert(0, gone);
        await desk.Settle(folder.Approve().Read());
        Assert.Equal(All, await Rows());
    }

    [Fact]
    public async Task EveryChangeOfAListPriceReachesThePage()
    {
        var db = await fixture.CreateDatabase();
        await using var desk = new ContentDesk(fixture, db);
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Priced("One", ContentFolder.Price("DE", "EUR", 199.9m), ContentFolder.Price("US", "USD", 219m)));
        folder.Entries.Add(ContentFolder.Priced("Two", ContentFolder.Price("DE", "EUR", 99m)));
        var prices = folder.Entries[0]!["prices"]!.AsArray();
        Task<CuratedResult> Settle() => desk.Settle(folder.Approve().Read());
        async Task<string> Shown(string id) => string.Join(" ", (await desk.Page(id)).ListPrices.GetValueOrDefault(id, []).Select(price =>
            FormattableString.Invariant($"{price.Country} {price.Amount} {price.TaxIncluded} {price.Status}")));
        await Settle();
        Assert.Equal("DE 199.9 True available US 219  available", await Shown("maker-one"));

        // Only the model that changed is written again, and a page that is moving through the catalog starts over.
        var version = (await desk.Page("maker-one")).PublicationVersion;
        prices[0]!["amount"] = 149.5m;
        Assert.Equal(1, (await Settle()).Written);
        Assert.True((await desk.Page("maker-one")).PublicationVersion > version);
        prices[0]!["status"] = "discontinued";
        prices[0]!["taxIncluded"] = null;
        Assert.Equal(1, (await Settle()).Written);
        Assert.Equal("DE 149.5  discontinued US 219  available", await Shown("maker-one"));
        prices.RemoveAt(0);
        Assert.Equal((1, 2), await Settle() is var fewer ? (fewer.Written, fewer.Prices) : default);
        Assert.Equal("US 219  available", await Shown("maker-one"));
        folder.Entries[0]!.AsObject().Remove("prices");
        Assert.Equal((1, 1), await Settle() is var none ? (none.Written, none.Prices) : default);
        Assert.Equal("", await Shown("maker-one"));
        Assert.Equal("DE 99 True available", await Shown("maker-two"));

        // An old price stays in the file and is named. One from a day to come stops the set before anything is written.
        folder.Entries[0]!["prices"] = new JsonArray(ContentFolder.Price("DE", "EUR", 199.9m, 91), ContentFolder.Price("GB", "GBP", 179m, -1));
        await Settle();
        Assert.Equal(["Seen too long ago to be shown: https://www.focal.com/de/one?country=DE"], desk.Said);
        var state = await desk.State();
        folder.Entries[0]!["prices"] = new JsonArray(ContentFolder.Price("GB", "GBP", 149m, -3));
        Assert.Equal("Focal One: a list price from a day to come", (await Assert.ThrowsAsync<InvalidDataException>(() => desk.Load(folder.Approve().Read()))).Message);
        Assert.Equal(state, await desk.State());

        // The desk of the rights writes a list as a whole, three prices at most, and nobody else writes one.
        await using var rights = await fixture.Connect(db, "test_rights");
        async Task<string?> Refused(NpgsqlConnection link, string sql) => (await Assert.ThrowsAsync<PostgresException>(() => Execute(link, sql))).SqlState;
        Assert.Equal("P1004", await Refused(rights, "SELECT rights.set_list_prices('maker-one','[1,2,3,4]')"));
        Assert.Equal("42501", await Refused(rights, "DELETE FROM projection.list_price"));
        // The table refuses what the loader would, whoever writes.
        var row = JsonSerializer.SerializeToNode(new ListPrice("DE", "EUR", 1, null, "Focal", "https://www.focal.com/", new(2026, 12, 27), null))!;
        await Execute(rights, $"SELECT rights.set_list_prices('maker-one','[{row.ToJsonString()}]')");
        Assert.Equal("23503", await Refused(rights, $"SELECT rights.set_list_prices('nobody','[{row.ToJsonString()}]')"));
        foreach (var (field, value) in new (string, object?)[] { ("Country", "de"), ("Currency", null), ("Amount", null), ("Status", "unpublished"), ("Currency", "euro"), ("Amount", 0), ("Amount", 1.001), ("Amount", 10000000000), ("Seller", " "), ("Seller", "a<b"),
            ("Seller", new string('a', 101)), ("Url", "http://www.focal.com/"), ("Url", "https://www.focal.com"), ("Url", "https://www.focal.com/".PadRight(513, 'a')), ("Status", "sale") })
        {
            var bad = row.DeepClone();
            bad[field] = JsonSerializer.SerializeToNode(value);
            Assert.Equal(field + " 23514", field + " " + await Refused(rights, $"SELECT rights.set_list_prices('maker-one','[{bad.ToJsonString()}]')"));
        }
        foreach (var (tax, money, status, fits) in new (bool?, string?, string?, bool)[] { (null, null, "unpublished", true), (null, null, "discontinued", true), (null, null, null, false),
            (null, null, "available", false), (true, null, "unpublished", false), (null, "CNY", "unpublished", false) })
        {
            var bare = JsonSerializer.SerializeToNode(new ListPrice("CN", money, null, tax, "Focal", "https://www.focal.com/", new(2026, 12, 27), status))!;
            var sql = $"SELECT rights.set_list_prices('maker-one','[{bare.ToJsonString()}]')";
            if (fits) await Execute(rights, sql);
            else Assert.Equal("23514", await Refused(rights, sql));
        }
        foreach (var login in new[] { "test_reader", "test_projection", "test_account" })
        {
            await using var other = await fixture.Connect(db, login);
            Assert.Equal("42501", await Refused(other, "SELECT rights.set_list_prices('maker-one','[]')"));
        }
        await using var reader = await fixture.Connect(db, "test_reader");
        foreach (var call in new[] { "read_model.opinion_detail('{maker-one}',NULL)", "read_model.connection_page('{}',NULL)", "projection.list_prices('{maker-one}')" })
            Assert.Equal("42501", await Refused(reader, "SELECT " + call));
    }

    [Fact]
    public async Task APostThatCameAnotherWayStaysAndHidesNoWithdrawnOne()
    {
        var db = await fixture.CreateDatabase();
        await using var desk = new ContentDesk(fixture, db);
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var rights = await fixture.Connect(db, "test_rights");
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1)));
        var models = folder.Approve().Read();
        await desk.Settle(models);
        await ChangeGrantAsync(rights, "board", new(1, OpinionUse, DateTimeOffset.UtcNow.AddDays(1)), Cancel);
        await Permit(rights, "board", "community", flags: OpinionUse);
        var hardware = long.Parse(Assert.Single((await desk.Page("maker-one")).Opinions).Revision);
        Assert.True(await Approve(rights, await RecordOpinionAsync(writer, new(models[0].Variant, hardware, "board", "community", 1, 1, Document('b'),
            "https://board.invalid/reviews/98", "bass", "home", "negative", DateTimeOffset.UtcNow.AddDays(-1)), Cancel), 'b'));
        async Task<string[]> Sources() => [.. (await desk.Page("maker-one")).Opinions.SelectMany(group => group.References).Select(post => post.Source).Order(StringComparer.Ordinal)];
        await desk.Settle(models);
        Assert.Equal(["The HEADPHONE Community", "board"], await Sources());
        folder.Entries[0]!["opinions"]!.AsArray().Clear();
        await desk.Settle(folder.Approve().Read());
        Assert.Equal(["board"], await Sources());
    }

    // The database refuses a post that was seen a year ago, so the set lets it go before.
    [Theory]
    [InlineData(363, true)]
    [InlineData(366, false)]
    public async Task APostLeavesAYearAfterItWasSeen(int days, bool shown)
    {
        await using var desk = new ContentDesk(fixture, await fixture.CreateDatabase());
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1, days: days), ContentFolder.Opinion(2, "comfort")));
        Assert.Equal(shown ? 2 : 1, (await desk.Settle(folder.Approve().Read())).Opinions);
        Assert.Equal(shown ? [] : ["Seen too long ago to be shown: https://forum.headphones.com/p/1"], desk.Said);
    }

    [Fact]
    public async Task ARunThatBrokeOffIsRepeatedInMinutesAndAFullOneAfterADay()
    {
        await using var desk = new ContentDesk(fixture, await fixture.CreateDatabase());
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1)));
        folder.Approve().Approval["records"]![0]!["page"] = "no address";
        folder.Save();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancel);
        desk.Clock.Waited = count => { if (count == 3) stop.Cancel(); };
        var warned = new List<string>();
        var code = await desk.With(content => content.RunAsync(folder.Path, true, said =>
        {
            warned.Add(said);
            folder.Approve();
            if (warned.Count > 1) return;
            // The second run finds a record that changed after its approval, and the third one the approved set.
            folder.Entries[0]!["description"]!["en"] = "Character: Closed.";
            folder.Save();
        }, stop.Token));
        Assert.Equal([TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5), TimeSpan.FromHours(24)], desk.Clock.Waits);
        Assert.Equal((0, 2), (code, warned.Count));
        Assert.All(warned, said => Assert.StartsWith("The content was not loaded. ", said));
        Assert.StartsWith("1 models, 2 texts, 1 opinions, 1 videos, ", Assert.Single(desk.Said));
        // A run that never finished has shown nothing.
        Assert.Equal(1, await desk.With(content => content.RunAsync(folder.Path, false, warned.Add, stop.Token)));
    }

    // A run may stop between two writes. The next one finishes it from what the pages show.
    [Theory]
    [InlineData("published")]
    [InlineData("text")]
    [InlineData("opinion")]
    [InlineData("grant")]
    [InlineData("video")]
    public async Task TheNextRunFinishesWhatAnInterruptedOneLeft(string left)
    {
        var db = await fixture.CreateDatabase();
        await using var desk = new ContentDesk(fixture, db);
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1)));
        var models = folder.Approve().Read();
        if (left == "published")
        {
            await using var writer = await fixture.Connect(db, "test_projection");
            await PublishAsync(writer, new(1, 0, [models[0].Variant], System.Collections.Immutable.ImmutableDictionary<string, Grant>.Empty, [], []), Cancel);
        }
        else
        {
            await desk.Settle(models);
            await using var rights = await fixture.Connect(db, "test_rights");
            await using var admin = await fixture.Connect(db);
            await Execute(rights, left switch
            {
                "text" => "SELECT rights.remove_text('maker-one','tr','description',(SELECT ticket FROM rights.text_revision WHERE lang='tr'))",
                "opinion" => $"SELECT rights.remove_opinion('{await Scalar(admin, "SELECT key FROM projection.opinion")}','{await Scalar(admin, "SELECT digest FROM projection.opinion")}')",
                // The grant was renewed and the posts under it were not written yet.
                "grant" => $"SELECT rights.change_grant('The HEADPHONE Community',{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()},225,now()+interval '1 day')",
                _ => $"SELECT rights.change_grant('YouTube',{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()},609,now()+interval '1 day')"
            });
            var hidden = await desk.Page("maker-one");
            Assert.Equal((left == "text" ? 1 : 2, left is "opinion" or "grant" ? 0 : 1, left == "video" ? 0 : 1),
                (hidden.Editorial.Length, hidden.Opinions.Length, hidden.ReviewVideos.Length));
        }
        var healed = await desk.Settle(models);
        Assert.Equal((1, 2, 1, 1), (healed.Models, healed.Texts, healed.Opinions, healed.Videos));
    }

    [Theory]
    [InlineData("400", false)]
    [InlineData("401", false)]
    [InlineData("403", false)]
    [InlineData("404", false)]
    [InlineData("channel", false)]
    [InlineData("303", true)]
    [InlineData("429", true)]
    [InlineData("500", true)]
    [InlineData("words", true)]
    [InlineData("offline", true)]
    public async Task AVideoLeavesThePagesOnlyWhenYouTubeSaysSo(string answer, bool stays)
    {
        await using var desk = new ContentDesk(fixture, await fixture.CreateDatabase());
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One"));
        folder.Entries.Add(ContentFolder.Entry("Two"));
        var models = folder.Approve().Read();
        async Task<DateTimeOffset?> Checked(string id) => (await desk.Page(id)).ReviewVideos.SingleOrDefault()?.CheckedAt;
        // The first check is thirteen hours old when the second run comes, so both videos are asked again.
        desk.Clock.Shift = TimeSpan.FromHours(-13);
        await desk.Settle(models);
        var before = await Checked("maker-one");
        Assert.NotNull(before);
        desk.Clock.Shift = TimeSpan.Zero;
        desk.Answer = id => !id.StartsWith("One", StringComparison.Ordinal) ? ContentDesk.Belongs("Channel") : answer switch
        {
            "channel" => ContentDesk.Belongs("Another"),
            "words" => new(HttpStatusCode.OK) { Content = new StringContent("<html>") },
            "offline" => throw new HttpRequestException("No network."),
            _ => new((HttpStatusCode)int.Parse(answer))
        };
        var result = await desk.Load(models);
        Assert.Equal(["One________", "Two________"], desk.Asked.Order());
        Assert.Equal(stays ? [] : ["Maker One: video One________"], result.Missing);
        Assert.StartsWith("Maker One: video One________ ", Assert.Single(desk.Said));
        // No answer leaves the earlier check with its own end. The other video is renewed in every market.
        Assert.Equal(stays ? before : null, await Checked("maker-one"));
        Assert.True(await Checked("maker-two") > before);
        Assert.Equal((stays ? 2 : 1, stays ? 2 : 4), (result.Videos, result.Written));
        Assert.Equal(stays ? 1 : 0, (await desk.Page("maker-one", "DE")).ReviewVideos.Length);
        // A video that comes back is shown again.
        desk.Answer = _ => ContentDesk.Belongs("Channel");
        Assert.Equal(2, (await desk.Settle(models)).Videos);
    }

    [Fact]
    public async Task ARunInWhichEveryVideoIsRefusedJudgesNone()
    {
        await using var desk = new ContentDesk(fixture, await fixture.CreateDatabase());
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One"));
        folder.Entries.Add(ContentFolder.Entry("Two"));
        var models = folder.Approve().Read();
        desk.Clock.Shift = TimeSpan.FromHours(-13);
        await desk.Settle(models);
        desk.Clock.Shift = TimeSpan.Zero;
        desk.Answer = _ => new(HttpStatusCode.Forbidden);
        var result = await desk.Load(models);
        Assert.Equal((2, 0, 0), (result.Videos, result.Written, result.Missing.Length));
        Assert.Equal("YouTube refused every video, so none of them was judged.", desk.Said.Last());
        // A set with one video has nothing to compare with, so the answer counts. The shorter list is one change, and the video leaves two markets.
        Assert.Equal((0, 3), await desk.Load(models[..1]) is var alone ? (alone.Videos, alone.Written) : default);
    }

    [Fact]
    public async Task ANewVideoWithoutAnAnswerIsNotShownAndTheOldOneIsGone()
    {
        await using var desk = new ContentDesk(fixture, await fixture.CreateDatabase());
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One"));
        await desk.Settle(folder.Approve().Read());
        folder.Entries[0]!["videos"]![0]!["id"] = "abcdefghijk";
        desk.Answer = _ => throw new HttpRequestException("No network.");
        var result = await desk.Load(folder.Approve().Read());
        Assert.Equal((0, "Maker One: video abcdefghijk"), (result.Videos, Assert.Single(result.Missing)));
        Assert.Empty((await desk.Page("maker-one")).ReviewVideos);
        desk.Answer = _ => ContentDesk.Belongs("Channel");
        Assert.Equal(1, (await desk.Settle(folder.Read())).Videos);
        Assert.Equal("abcdefghijk", Assert.Single((await desk.Page("maker-one")).ReviewVideos).VideoId);
    }

    [Fact]
    public async Task TheContentCommandLoadsAFolderAndRefusesAChangedOne()
    {
        var db = await fixture.CreateDatabase();
        await using var desk = new ContentDesk(fixture, db);
        using var folder = new ContentFolder();
        folder.Entries.Add(ContentFolder.Entry("One", ContentFolder.Opinion(1)));
        // The command would ask YouTube for a video. A test reaches no network, so this set has none.
        folder.Entries[0]!["videos"]!.AsArray().Clear();
        folder.Approve();
        async Task<string> Command(int code, string error = "", string? without = null, params string[] more)
        {
            var info = WorkerProcess.Command();
            foreach (var word in new[] { WorkerProcess.Executable("content"), "content", folder.Path }.Concat(more)) info.ArgumentList.Add(word);
            foreach (var (name, login) in new[] { ("CATALOG_READER_DATABASE", "test_reader"), ("CATALOG_DATABASE", "test_projection"), ("CATALOG_RIGHTS_DATABASE", "test_rights") })
                if (name != without) info.Environment[name] = fixture.Connection(db, login);
            using var worker = new WorkerProcess(info);
            if (more.Length == 0) return await worker.Summary(code, error);
            // The watching command answers and stays.
            var line = await worker.Output();
            await Assert.ThrowsAsync<TimeoutException>(() => worker.Completed().WaitAsync(TimeSpan.FromSeconds(1), Cancel));
            return line;
        }
        foreach (var name in new[] { "CATALOG_READER_DATABASE", "CATALOG_DATABASE", "CATALOG_RIGHTS_DATABASE" })
            Assert.Equal("", await Command(2, "Set CATALOG_READER_DATABASE, CATALOG_DATABASE and CATALOG_RIGHTS_DATABASE. Remote PostgreSQL requires SSL Mode=VerifyFull.", name));
        Assert.Equal("1 models, 2 texts, 1 opinions, 0 videos, 0 list prices, 3 changes", await Command(0));
        Assert.Equal("1 models, 2 texts, 1 opinions, 0 videos, 0 list prices, 0 changes", await Command(0, more: "--watch"));

        // The database takes no address that names no post. The rest of the set is loaded and the forum is named.
        folder.Entries[0]!["opinions"]!.AsArray().Add(ContentFolder.Opinion(0, "treble"));
        folder.Approve();
        Assert.Equal("1 models, 2 texts, 1 opinions, 0 videos, 0 list prices, 1 changes", await Command(1, "Not shown as approved: The HEADPHONE Community"));

        var state = await desk.State();
        folder.Entries[0]!["description"]!["en"] = "Character: Closed.";
        folder.Save();
        Assert.Equal("", await Command(1, "The content was not loaded. Maker One: description: changed after its approval"));
        Assert.Equal(state, await desk.State());
    }
}
