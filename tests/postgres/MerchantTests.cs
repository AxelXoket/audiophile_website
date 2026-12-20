using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Catalog.Ingestion;
using Xunit;
using static Catalog.Tests.DatabaseFixture;
using static FeedFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private static JsonObject MerchantReference()
    {
        var route = Route();
        route["sellerFormat"] = "merchant-rss";
        route["offers"] = new JsonObject { ["new"]="https://shop.example/new", ["used"]="https://shop.example/used" };
        return route;
    }

    private static string MerchantSnapshot(DateTimeOffset now)
    {
        string Offer(string condition, string price, string availability) => $"""
            <item><g:id>shop-{condition}</g:id><g:brand>Sample</g:brand><g:mpn>A1</g:mpn>
            <g:gtin>4006381333931</g:gtin><g:link>https://shop.example/{condition}</g:link>
            <g:condition>{condition}</g:condition><g:availability>{availability}</g:availability>
            <g:price>{price} EUR</g:price><pubDate>{now.AddMinutes(-2):R}</pubDate>
            <g:shipping><g:country>FR</g:country><g:price>10 EUR</g:price></g:shipping></item>
            """;
        return $"""
            <rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>
            <lastBuildDate>{now:R}</lastBuildDate>
            {Offer("new","190.41","in stock")}{Offer("used","140","out_of_stock")}
            </channel></rss>
            """;
    }

    private static HttpResponseMessage MerchantResponse(string xml) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(xml,Encoding.UTF8,"application/rss+xml"),
        Headers = { ETag = new("\"feed\"") }
    };

    [Fact]
    public async Task MerchantConditionsRefreshWithOriginalObservationTimes()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Register("shop",false);
        var route = MerchantReference();
        await Bind(admin,route);
        await Bind(admin,route);
        var maker = List(FeedTime,null);
        Product(maker)["url"] = route["manufacturer"]!.DeepClone();
        await feeds.Import("maker",maker);
        var at = FeedTime;
        var xml = MerchantSnapshot(at);
        int calls = 0;
        using var http = new HttpClient(new Transport(request =>
        {
            Assert.Equal(Source("shop").Endpoint,request.RequestUri!.AbsoluteUri);
            Assert.Contains(request.Headers.Accept,h=>h.MediaType=="application/rss+xml");
            Assert.Null(request.Headers.Authorization);
            if (++calls == 1) return MerchantResponse(xml);
            Assert.Equal("\"feed\"",request.Headers.IfNoneMatch.Single().Tag);
            return calls == 2 ? new(HttpStatusCode.NotModified) : MerchantResponse(xml.Replace("A1","A2"));
        }));
        var client = new FeedClient(http,TimeProvider.System);
        Assert.Equal("queued",await feeds.Queue.CollectNext(client,Cancel));
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(xml))),
            await Scalar(admin,"SELECT document->>'Digest' FROM ingestion.outbox"));
        Assert.Equal("published",await feeds.Publish());
        Assert.Equal(true,await Scalar(admin,"""
            SELECT next_at>statement_timestamp() AND next_at<=statement_timestamp()+interval '24 hours'
            FROM ingestion.feed WHERE source='shop'
            """));
        Assert.Equal("idle",await feeds.Queue.CollectNext(client,Cancel));
        const string offers = """
            SELECT * FROM projection.priced_quotes('{"Market":"DE","ShipTo":"FR","Currency":"EUR"}',1,NULL)
            WHERE source='shop'
            """;
        Assert.Equal(2L,await Scalar(admin,$"SELECT count(*) FROM ({offers}) q WHERE total IS NULL"));
        Assert.Equal(true,await Scalar(admin,$"""
            SELECT stock IS NULL AND quote->>'Url'='https://shop.example/new' AND (quote->>'Price')::numeric=190.41
                AND (quote->>'Shipping')::numeric=10 AND quote->'Tax'='null' AND NOT (quote->>'DeliveryConfirmed')::boolean
            FROM ({offers}) q WHERE quote->>'Condition'='new'
            """));
        Assert.Equal(true,await Scalar(admin,$"""
            SELECT stock=0 AND quote->>'Url'='https://shop.example/used' AND (quote->>'Price')::numeric=140
            FROM ({offers}) q WHERE quote->>'Condition'='used'
            """));
        var expected = at.AddMinutes(-2).ToUnixTimeSeconds();
        foreach (var status in new[]{"unchanged","invalid"})
        {
            await Due(admin,"shop");
            Assert.Equal(status,await feeds.Queue.CollectNext(client,Cancel));
            Assert.Equal(2L,await Scalar(admin,$"SELECT count(*) FROM ({offers}) q WHERE extract(epoch FROM seen)={expected}"));
            Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.outbox"));
        }
        await feeds.Grant("shop",2,0);
        Assert.Equal(0L,await Scalar(admin,$"SELECT count(*) FROM ({offers}) q"));
        Assert.Equal("idle",await feeds.Queue.CollectNext(client,Cancel));
        Assert.Equal(3,calls);
    }

    [Fact]
    public async Task MerchantPlanRequiresExplicitLinksAndAnActiveLease()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var worker = await fixture.Connect(db,"test_ingestion");
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Register("shop",false);
        var route = MerchantReference();
        route.Remove("offers");
        await Denied("22023",()=>Bind(admin,route));
        route=MerchantReference();
        await Bind(admin,route);
        var other = MerchantReference();
        other["variant"]!["Id"]="gtin-04010118474743";
        other["mpn"]="A2";
        other["store"]="https://shop.example/second";
        await Denied("22023",()=>Bind(admin,other));
        other["offers"]=new JsonObject { ["new"]="https://shop.example/another" };
        other.Remove("sellerFormat");
        await Denied("22023",()=>Bind(admin,other));
        route.Remove("sellerFormat");
        await Denied("22023",()=>Bind(admin,route));
        await Execute(admin,"UPDATE ingestion.feed SET next_at=now()+interval '1 hour' WHERE source='maker'");
        var job = Assert.IsType<FeedLease>(await feeds.Queue.Acquire(Cancel));
        var plan = $"SELECT jsonb_array_length(ingestion.feed_plan('shop','{job.Token}','{job.Feed.Endpoint}'))";
        Assert.Equal(1,await Scalar(worker,plan));
        Assert.Equal(DBNull.Value,await Scalar(worker,plan.Replace("catalog","other")));
        await feeds.Grant("shop",2,FeedRights);
        Assert.Equal(DBNull.Value,await Scalar(worker,plan));
        await Execute(admin,"""
            INSERT INTO ingestion.feed(source,grant_version,endpoint,root_key,evidence_ref,manufacturer,brand,market,ship_to,currency,next_at)
            VALUES ('shop',2,'https://shop.example/catalog','shop','test',false,'Sample','DE','FR','EUR','epoch')
            """);
        using var http = new HttpClient(new Transport(_ => throw new InvalidOperationException("No unbound request expected")));
        Assert.Equal("idle",await feeds.Queue.CollectNext(new(http,TimeProvider.System),Cancel));
    }

    [Fact]
    public async Task MerchantEnrollmentLimitsTheEntireSnapshotBeforePinning()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Register("shop",false);
        await Execute(admin,"""
            WITH codes AS (SELECT i,lpad(i::text,13,'0') AS prefix FROM generate_series(1,667) i),
            variants AS (
                SELECT i,prefix||((10-(SELECT sum(substr(prefix,j,1)::int *
                    CASE WHEN j%2=1 THEN 3 ELSE 1 END) FROM generate_series(1,13) j)%10)%10)::text AS code
                FROM codes)
            SELECT ingestion.bind_route('maker','shop',jsonb_build_object(
                'variant',jsonb_build_object('Id','gtin-'||code,'Brand','Sample','Model','Studio '||i,'Form','over-ear'),
                'mpn','ST-'||i, 'manufacturer','https://maker.example/manual',
                'store','https://shop.example/p/'||i, 'market','DE','shipTo','FR','currency','EUR',
                'sellerFormat','merchant-rss',
                'offers',jsonb_build_object('new','https://shop.example/n/'||i,'used','https://shop.example/u/'||i) ||
                    CASE WHEN i<667 THEN jsonb_build_object('refurbished','https://shop.example/r/'||i)
                         ELSE '{}'::jsonb END))
            FROM variants
            """);
        const string count = """
            SELECT count(*) FROM ingestion.feed_scope f, jsonb_object_keys(f.offers)
            WHERE f.source='shop'
            """;
        Assert.Equal(2000L,await Scalar(admin,count));
        var extra = MerchantReference();
        extra["offers"] = new JsonObject { ["new"]="https://shop.example/new" };
        await Denied("22023",()=>Bind(admin,extra));
        Assert.Equal(2000L,await Scalar(admin,count));
        Assert.Equal(1334L,await Scalar(admin,"SELECT count(*) FROM ingestion.route_pin"));
        Assert.Equal(1334L,await Scalar(admin,"SELECT count(*) FROM ingestion.feed_scope"));
        Assert.Equal(true,await Scalar(admin,"SELECT ingestion.bound('maker') AND ingestion.bound('shop')"));
    }

    private sealed class MerchantClock(DateTimeOffset time) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => time;
    }

    [Fact]
    public async Task MerchantSnapshotsRejectIncompleteOrUnrelatedItems()
    {
        var route = MerchantReference();
        var source = Source("shop");
        MerchantRoute[] plan = [new(new(Id,"Sample","Aurora 1","over-ear"),"A1",(string)route["store"]!,
            new() { ["new"]="https://shop.example/new", ["used"]="https://shop.example/used" })];
        var now = FeedTime;
        var original = MerchantSnapshot(now);
        string xml = original;
        using var http = new HttpClient(new Transport(_=>MerchantResponse(xml)));
        var client = new FeedClient(http,TimeProvider.System);
        Assert.Equal("invalid",(await client.Fetch(source,null,Cancel)).Status);
        var reversed = source with { Destination=source.Destination with { ShipTo="TR" } };
        foreach (var target in new[]{reversed,source,source,reversed})
            Assert.Equal(target==source ? "received" : "invalid",(await client.Fetch(target,null,plan,Cancel)).Status);
        var cut = original.LastIndexOf("<item>",StringComparison.Ordinal);
        var point = DateTimeOffset.FromUnixTimeSeconds(now.ToUnixTimeSeconds());
        var pinned = new FeedClient(http,new MerchantClock(point));
        xml=MerchantSnapshot(point.AddMinutes(-28));
        Assert.Equal("invalid",(await pinned.Fetch(source,null,plan,Cancel)).Status);
        xml=MerchantSnapshot(point.AddMinutes(-28).AddSeconds(1));
        Assert.Equal("received",(await pinned.Fetch(source,null,plan,Cancel)).Status);
        foreach (var malformed in new[]{
            original.Replace("4006381333931","4010118474743"),original.Replace("4006381333931","4006381333932"),
            original.Replace("g:mpn","mpn"),original.Replace("g:availability","stock"),
            original.Replace("g:price","cost"),original.Replace("shop-used","shop-new"),
            original.Replace("Sample","Unknown"),original.Replace("A1","A2"),original.Replace("EUR","TRY"),
            original.Replace("/new","/used"),original.Replace("g:condition","condition"),
            original.Replace("shop.example","other.example"),original.Replace("/new","/new?tag=x"),
            original.Replace("190.41","0"),original.Replace("190.41","1e3"),original.Replace("used","new"),
            original.Replace("in stock","preorder"),original.Replace("g:price","g:sale_price"),
            original.Replace("pubDate","date"),original.Replace("g:gtin","gtin"),
            original.Replace("</item>","<g:price>1 EUR</g:price></item>"),
            original.Replace("</item>","<g:sale_price>1 EUR</g:sale_price></item>"),
            original[..cut]+"</channel></rss>",original[..cut],
            "<!DOCTYPE rss>"+original,MerchantSnapshot(now.AddHours(1)),MerchantSnapshot(now.AddHours(-1))
        })
        {
            Assert.NotEqual(original,malformed);
            xml=malformed;
            Assert.Equal("invalid",(await client.Fetch(source,null,plan,Cancel)).Status);
        }
        foreach (var code in new[]{HttpStatusCode.TooManyRequests,HttpStatusCode.ServiceUnavailable})
        {
            using var busy = new HttpClient(new Transport(_=>new(code){Headers={ RetryAfter=new(TimeSpan.FromMinutes(8)) }}));
            var response = await new FeedClient(busy,TimeProvider.System).Fetch(source,null,plan,Cancel);
            Assert.Equal("busy",response.Status);
            Assert.Equal(480,response.RetrySeconds);
        }
    }
}
