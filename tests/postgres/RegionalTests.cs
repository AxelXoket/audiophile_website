using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Catalog.Ingestion;
using Catalog.PublicApi;
using Npgsql;
using Xunit;
using static Catalog.Tests.DatabaseFixture;
using static FeedFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private static JsonObject Route() => new()
    {
        ["variant"] = new JsonObject { ["Id"]=Id, ["Brand"]="Sample", ["Model"]="Aurora 1", ["Form"]="over-ear" },
        ["mpn"]="A1", ["manufacturer"]="https://maker.example/manual", ["store"]="https://shop.example/item",
        ["market"]="DE", ["shipTo"]="FR", ["currency"]="EUR"
    };

    private static Task Bind(NpgsqlConnection admin, JsonObject route) =>
        Execute(admin,$"SELECT ingestion.bind_route('maker','shop','{route.ToJsonString()}'::jsonb)");

    [Fact]
    public async Task RegionalReferenceSurvivesOneSidedRenewal()
    {
        var db = await Published();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Register("shop",false);
        var route = Route();
        await Bind(admin,route);
        var time = FeedTime;
        var maker = List(time,null);
        Product(maker)["url"] = route["manufacturer"]!.DeepClone();
        await feeds.Import("maker",maker);
        var store = List(time);
        Product(store)["url"] = route["store"]!.DeepClone();
        await feeds.Import("shop",store);
        await using var api = DemoServer.Create(0, TimeProvider.System, database:feeds.Reader);
        await api.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(api.Urls.Single()));
        var path = $"products/{Id}?lang=en&market=DE&shipTo=FR&currency=EUR";
        async Task Check()
        {
            var detail = (await client.GetFromJsonAsync<JsonNode>(path,Cancel))!["data"]!;
            var sources = detail["identitySources"]!.AsArray();
            Assert.Equal(2,sources.Count);
            Assert.Equal((string?)route["manufacturer"],(string?)sources[0]!["url"]);
            Assert.True((bool)sources[0]!["manufacturer"]!);
            Assert.Equal((string?)route["store"],(string?)sources[1]!["url"]);
            Assert.Equal((string?)route["store"],(string?)detail["lowestOffer"]!["url"]);
            Assert.Equal("shop",(string?)detail["lowestOffer"]!["source"]);
        }
        await Check();
        await Due(admin,"shop");
        var old = Assert.IsType<FeedLease>(await feeds.Queue.Acquire(Cancel));
        await feeds.Grant("shop",2,FeedRights);
        Assert.Equal("stale",await feeds.Queue.Complete(old,new("busy"),Cancel));
        using var gone = await client.GetAsync(path,Cancel);
        Assert.Equal(System.Net.HttpStatusCode.NotFound,gone.StatusCode);
        await Execute(admin,"""
            INSERT INTO ingestion.feed(source,grant_version,endpoint,root_key,evidence_ref,manufacturer,brand,market,ship_to,currency,next_at)
            VALUES('shop',2,'https://shop.example/catalog','shop','test',false,'Sample','DE','FR','EUR','epoch')
            """);
        Assert.Null(await feeds.Queue.Acquire(Cancel));
        var other = (JsonObject)route.DeepClone();
        other["store"]="https://shop.example/other";
        await Denied("22023",()=>Bind(admin,other));
        await Bind(admin,route);
        await feeds.Import("shop",store);
        await Check();
    }

    [Fact]
    public async Task RegionalSourcesRequireTheEntireReviewedBatch()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var worker = await fixture.Connect(db,"test_ingestion");
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Register("shop",false);
        var route=Route();
        await Denied("42501",()=>Bind(worker,route));
        foreach(var field in new[]{"market","shipTo","currency","store","manufacturer"})
        {
            var bad=(JsonObject)route.DeepClone();
            bad[field]=field=="store" ? Source("shop").Endpoint : "wrong";
            await Denied("22023",()=>Bind(admin,bad));
        }
        await Bind(admin,route);
        route["variant"]!["Id"]="gtin-04010118474743";
        route["mpn"]="A2";
        route["store"]="https://shop.example/other";
        await Bind(admin,route);
        var doc=List(FeedTime,null);
        Product(doc)["url"]=route["manufacturer"]!.DeepClone();
        Assert.Equal("invalid",await feeds.Receive("maker",doc));
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.outbox"));
        var extra=Product(doc).DeepClone();
        extra["mpn"]="A2";
        extra["gtin"]="4010118474743";
        doc["itemListElement"]!.AsArray().Add(extra);
        doc["numberOfItems"]=2;
        await Due(admin,"maker");
        await feeds.Import("maker",doc);
        Assert.Equal(2L,await Scalar(admin,"SELECT count(*) FROM projection.claim WHERE source='maker'"));
    }

    [Fact]
    public async Task RegionalOffersNeedSeparateApprovedConditionLinks()
    {
        var db = await Published();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Register("shop",false);
        var route=Route();
        route["offers"]=new JsonObject { ["new"]="https://shop.example/new",["used"]="https://shop.example/used" };
        await Bind(admin,route);
        var time=FeedTime;
        var maker=List(time,null);
        Product(maker)["url"]=route["manufacturer"]!.DeepClone();
        await feeds.Import("maker",maker);
        var store=List(time);
        var product=Product(store);
        product["url"]=route["store"]!.DeepClone();
        var first=product["offers"]!.DeepClone();
        first["itemCondition"]="https://schema.org/NewCondition";
        first["url"]="https://shop.example/new";
        var used=first.DeepClone();
        used["itemCondition"]="https://schema.org/UsedCondition";
        used["url"]="https://shop.example/other";
        product["offers"]=new JsonArray(first,used);
        async Task Reject()
        {
            Assert.Equal("invalid",await feeds.Receive("shop",store));
            Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.outbox"));
            await Due(admin,"shop");
        }
        await Reject();
        used["url"]="https://shop.example/used";
        product.AsObject().Remove("url");
        await Reject();
        product["url"]=route["store"]!.DeepClone();
        product["mpn"]="A1-B";
        await Reject();
        product["mpn"]="A1";
        product["offers"]=new JsonArray(first.DeepClone());
        await Reject();
        product["offers"]=new JsonArray(used.DeepClone());
        await Reject();
        product["offers"]=new JsonArray(first.DeepClone(),used.DeepClone());
        await feeds.Import("shop",store);
        Assert.Equal(2L,await Scalar(admin,"SELECT count(*) FROM projection.claim WHERE source='shop'"));
        Assert.Equal(1L,await Scalar(admin,"SELECT count(*) FROM projection.claim WHERE state_key='used' AND quote->>'Url'='https://shop.example/used'"));
    }

    [Fact]
    public async Task SingleSalePageCannotReplaceTwoConditions()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Register("shop",false);
        await Bind(admin,Route());
        var maker=List(FeedTime,null);
        Product(maker)["url"]=Route()["manufacturer"]!.DeepClone();
        await feeds.Import("maker",maker);
        var store=List(FeedTime);
        Product(store)["url"]=Route()["store"]!.DeepClone();
        var doc=ProductFeed.Parse(Bytes(store), Source("shop"), DateTimeOffset.UtcNow);
        var item=doc.Items.Single();
        var multiple=new[] {"new","used"}.Select(state=>item with
            { Quote=item.Quote! with { Condition=state } }).ToArray();
        var job=Assert.IsType<FeedLease>(await feeds.Queue.Acquire(Cancel));
        Assert.Equal("invalid",await feeds.Queue.Complete(job,new("received",doc with { Items=multiple }),Cancel));
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.outbox"));
        await Due(admin,"shop");
        await feeds.Import("shop",store);
    }

    [Fact]
    public async Task RegionalPriorityHasABoundedHeadStart()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("alpha",false);
        await feeds.Register("turkey",false);
        await Execute(admin,"UPDATE ingestion.feed SET market='TR',ship_to='TR',currency='TRY' WHERE source='turkey'");
        foreach(var (delay,expected) in new[]{(59,"turkey"),(60,"alpha"),(61,"alpha")})
        {
            await Execute(admin,$"""
                UPDATE ingestion.feed SET lease=NULL,lease_end=NULL,next_at=timestamptz 'epoch' +
                    CASE WHEN source='turkey' THEN interval '{delay} seconds' ELSE interval '0' END
                """);
            Assert.Equal(expected,(await feeds.Queue.Acquire(Cancel))!.Feed.Source);
        }
        await Execute(admin,"UPDATE ingestion.feed SET lease=NULL,lease_end=NULL,next_at=now()+interval '30 seconds' WHERE source='turkey'");
        await Execute(admin,"UPDATE ingestion.feed SET lease=NULL,lease_end=NULL,next_at=now()-interval '10 seconds' WHERE source='alpha'");
        Assert.Equal("alpha",(await feeds.Queue.Acquire(Cancel))!.Feed.Source);
        Assert.Null(await feeds.Queue.Acquire(Cancel));
    }

    [Fact]
    public async Task RegionalQueueBreaksTiesByMarketBeforeSource()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        foreach (var (name,market) in new[]{("a","US"),("d","DE"),("e","TR"),("b","ZA"),("c","SG"),("g","GB"),("f","NL")})
        {
            await feeds.Register(name,false);
            await Execute(admin,$"UPDATE ingestion.feed SET market='{market}' WHERE source='{name}'");
        }
        var actual = new List<string>();
        while (await feeds.Queue.Acquire(Cancel) is { } job)
        {
            actual.Add(job.Feed.Destination.Market);
            Assert.True(actual.Count<=7);
        }
        Assert.Equal(["TR","DE","GB","NL","SG","ZA","US"],actual);
    }

    [Fact]
    public async Task RegionalExpansionOrdersDueFeedsAndLeavesUnknownMarketsLast()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        string[] markets = ["TR","DE","GB","NL","ES","IT","SG","ZA","US","BR","CA","AU","NZ"];
        for (var i = markets.Length - 1; i >= 0; i--)
        {
            var source = $"queue-{markets.Length - i:00}";
            await feeds.Register(source,false);
            await Execute(admin,$"UPDATE ingestion.feed SET market='{markets[i]}' WHERE source='{source}'");
        }
        foreach (var market in markets)
        {
            var next = Assert.IsType<FeedLease>(await feeds.Queue.Acquire(Cancel));
            Assert.Equal(market,next.Feed.Destination.Market);
        }
        Assert.Null(await feeds.Queue.Acquire(Cancel));
    }

    [Fact]
    public async Task RegionalDirectoryMatchesCannotPublishOrSurviveRevocation()
    {
        var db=await fixture.CreateDatabase();
        await using var feeds=new RefreshDb(fixture,db);
        await using var rights=await fixture.Connect(db,"test_rights");
        await feeds.Grant(DiscoverySources.Phone,1,DiscoveryRights);
        using var http=new HttpClient(new Transport(_=>DirectoryResponse(PhoneRow)));
        Assert.Equal("imported",await new DiscoverySources(http).Refresh(feeds.Collector,Cancel));
        const string query="""
            SELECT string_agg(reference->>'market',',' ORDER BY pos)
            FROM ingestion.directory_matches('[
             {"market":"US","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"ZA","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"AU","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"BR","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"IT","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"CA","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"ES","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"DE","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"SG","variant":{"Brand":"Example","Model":"Reference"}},
             {"market":"TR","variant":{"Brand":"example","Model":"Reference"}},
             {"market":"US","variant":{"Brand":"Example","Model":"Reference XL"}}]') WITH ORDINALITY
              AS r(reference,directory,external_id,checked_at,digest,pos)
            WHERE directory='phone-path' AND external_id='https://thephonepath.com/headphones/test/'
                AND checked_at IS NOT NULL AND length(digest)=64
            """;
        Assert.Equal("TR,DE,ES,IT,SG,ZA,US,BR,CA,AU",await Scalar(rights,query));
        await using var admin=await fixture.Connect(db);
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM read_model.variant_ids"));
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.feed"));
        await feeds.Grant(DiscoverySources.Phone,2,0);
        Assert.Equal(DBNull.Value,await Scalar(rights,query));
    }
}
