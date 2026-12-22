using Catalog.Contracts;
using Npgsql;
using Xunit;
using static Catalog.Tests.DatabaseFixture;
using static Catalog.Publication.PostgresPublisher;
using static FeedFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    [Fact]
    public async Task StoreReplacesAmountsWithoutLeavingAPriceTrail()
    {
        var db = await Published();
        await using var feeds = new RefreshDb(fixture, db);
        await using var admin = await fixture.Connect(db);
        await using var writer = await fixture.Connect(db, "test_projection");
        var time = FeedTime;
        await StartFeeds(feeds, time);
        await feeds.Register("other", false);
        await feeds.Import("other", List(time, 633, "other"));
        await Due(admin, "shop");
        await feeds.Import("shop", List(time.AddMinutes(1), 471));
        async Task CheckCurrent()
        {
            var result = await feeds.Read();
            Assert.Equal(471, result.Listings.Single(x => x.Source == "shop").Quote.Price);
            Assert.Equal(633, result.Listings.Single(x => x.Source == "other").Quote.Price);
            Assert.Empty(result.History);
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM projection.price_sample"));
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM projection.listing WHERE history"));
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM ingestion.outbox"));
            Assert.Equal(471m, await Scalar(admin, "SELECT (items#>>'{0,Quote,Price}')::numeric FROM ingestion.current_input WHERE source='shop'"));
        }
        await CheckCurrent();
        await Execute(admin, "DELETE FROM projection.claim WHERE source='shop'");
        Assert.True(await Rebuild(writer, await feeds.Read(), Seed));
        await CheckCurrent();
        await Due(admin, "shop");
        Assert.Equal("older", await feeds.Receive("shop", List(time, 500)));
        await CheckCurrent();
    }

    [Fact]
    public async Task HistoricalRowsAreRejectedEvenWithAnOldGrant()
    {
        var db = await Published();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var feeds = new RefreshDb(fixture, db);
        var before = await feeds.Read();
        var legacy = Seed with { History = [Seed.Listings[0]], PublicationVersion = Seed.PublicationVersion + 1 };
        await Denied("23514", () => PublishAsync(writer, legacy, Cancel));
        await Denied("P1003", () => Rebuild(writer, before, legacy));
        var after = await feeds.Read();
        Assert.Equal(before.PublicationVersion, after.PublicationVersion);
        Assert.Equal(before.Listings, after.Listings);
        Assert.Empty(after.History);
    }

    [Fact]
    public async Task LegacyPricesArePurgedBeforeTheNextCleanRebuild()
    {
        var db = "prices_" + Guid.NewGuid().ToString("N");
        await using var bootstrap = await fixture.Connect("postgres");
        await Execute(bootstrap, $"CREATE DATABASE {db} TEMPLATE template0");
        await using var admin = await fixture.Connect(db);
        var assembly = typeof(LocalPostgres).Assembly;
        var migrations = assembly.GetManifestResourceNames()
            .Where(name => name.EndsWith(".sql")).Order(StringComparer.Ordinal).ToList();
        var cut = migrations.FindIndex(name => name.EndsWith("049_current_prices.sql"));
        Assert.True(cut > 0 && migrations[cut - 1].EndsWith("048_market_order.sql"));
        async Task Migrate(string name)
        {
            using var input = new StreamReader(assembly.GetManifestResourceStream(name)!);
            var script = await input.ReadToEndAsync(Cancel);
            await Execute(admin, string.Join('\n', script.Split('\n')
                .Where(line => !line.StartsWith("CREATE ROLE ", StringComparison.Ordinal))));
        }
        foreach (var name in migrations.Take(cut)) await Migrate(name);
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var feeds = new RefreshDb(fixture, db);
        await ChangeGrantAsync(rights, "demo", Original, Cancel);
        var first = Seed.Listings[0];
        var old = first with { Quote = first.Quote with { Price = 931 } };
        var legacy = Seed with { History = [old] };
        Assert.True(await PublishAsync(writer, legacy, Cancel));
        var time = FeedTime;
        await StartFeeds(feeds, time);
        await Due(admin, "shop");
        await feeds.Import("shop", List(time.AddMinutes(1), 471));
        const string samples = "SELECT count(*) FROM projection.price_sample";
        const string archived = "SELECT count(*) FROM projection.listing WHERE history";
        Assert.Equal(2L, await Scalar(admin, samples));
        Assert.Equal(1L, await Scalar(admin, archived));
        // An older installation can already contain the same offer on both paths.
        var live = await feeds.Read();
        var shop = live.Listings.Single(l => l.Source == "shop");
        var manual = shop with { Quote = shop.Quote with { Price = 722, Url = null } };
        var overlap = legacy with
        {
            PublicationVersion = legacy.PublicationVersion + 1, RightsVersion = live.RightsVersion,
            Variants = Seed.Variants.Add(live.Variants.Single(v => v.Id == Id)),
            Listings = Seed.Listings.Add(manual)
        };
        Assert.True(await PublishAsync(writer, overlap, Cancel));
        await Denied("23514", () => Migrate(migrations[cut]));
        await Execute(admin, "ROLLBACK");
        Assert.Equal(2L, await Scalar(admin, samples));
        Assert.Equal(1L, await Scalar(admin, archived));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM projection.listing WHERE source='shop'"));

        legacy = legacy with { PublicationVersion = overlap.PublicationVersion + 1, RightsVersion = live.RightsVersion };
        Assert.True(await PublishAsync(writer, legacy, Cancel));
        var previous = await feeds.Read();
        await Migrate(migrations[cut]);
        var migrated = await feeds.Read();
        Assert.Equal(previous.PublicationVersion + 1, migrated.PublicationVersion);
        Assert.Equal(0L, await Scalar(admin, samples));
        Assert.Equal(0L, await Scalar(admin, archived));
        Assert.Empty(migrated.History);
        Assert.Equal(previous.Listings, migrated.Listings);
        // Keep the old digest binding until an authorized clean revision replaces it.
        await Denied("P1003", () => Rebuild(writer, migrated, legacy with { History = [] }));
        await Denied("23514", () => Rebuild(writer, migrated, legacy));
        var clean = Seed with { PublicationVersion = legacy.PublicationVersion + 1, RightsVersion = migrated.RightsVersion };
        Assert.True(await PublishAsync(writer, clean, Cancel));
        await Execute(admin, "DELETE FROM projection.listing");
        Assert.True(await Rebuild(writer, await feeds.Read(), clean));
        var rebuilt = await feeds.Read();
        Assert.Equal(previous.Listings, rebuilt.Listings);
        Assert.Empty(rebuilt.History);
        Assert.Equal(0L, await Scalar(admin, samples));
        Assert.Equal(0L, await Scalar(admin, archived));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task OneSellerCannotPublishTheSamePriceKeyThroughTwoPaths(bool feedFirst)
    {
        var db = await Published();
        await using var feeds = new RefreshDb(fixture, db);
        await using var admin = await fixture.Connect(db);
        await using var writer = await fixture.Connect(db, "test_projection");
        var time = FeedTime;
        await feeds.Register("maker", true);
        await feeds.Import("maker", List(time, null));
        await feeds.Register("shop", false);
        if (feedFirst) await feeds.Import("shop", List(time));
        var state = await feeds.Read();
        var manual = new Listing("shop", 1, new Quote(Id, new("DE", "FR", "EUR"), 722, 0, 0, 2, true, time));
        var next = Seed with
        {
            Variants = Seed.Variants.Add(new Variant(Id, "Sample", "Headphones", "in-ear")),
            Listings = Seed.Listings.Add(manual), RightsVersion = state.RightsVersion,
            PublicationVersion = Seed.PublicationVersion + 1
        };
        if (feedFirst)
        {
            await Denied("23514", () => PublishAsync(writer, next, Cancel));
            Assert.Equal(500, (await feeds.Read()).Listings.Single(l => l.Source == "shop").Quote.Price);
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM projection.listing WHERE source='shop'"));
        }
        else
        {
            Assert.True(await PublishAsync(writer, next, Cancel));
            Assert.Equal("queued", await feeds.Receive("shop", List(time.AddMinutes(1), 471)));
            Assert.Equal("rejected", await feeds.Publish());
            Assert.Equal(722, (await feeds.Read()).Listings.Single(l => l.Source == "shop").Quote.Price);
            Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM ingestion.current_input WHERE source='shop'"));
        }
    }
}
