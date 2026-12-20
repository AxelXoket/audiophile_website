using System.Net;
using System.Text.Json.Nodes;
using Catalog.Contracts;
using Catalog.Ingestion;
using Npgsql;
using Xunit;
using static Catalog.Publication.PostgresPublisher;
using static Catalog.Tests.DatabaseFixture;
using static FeedFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    [Fact]
    public async Task ContinuousStagesKeepCollectingWhileMediaWaits()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var monitor = await fixture.Connect(db);
        await using var hold = await admin.BeginTransactionAsync(Cancel);
        await Execute(admin,"LOCK TABLE ingestion.media_target IN ACCESS EXCLUSIVE MODE");
        await using var gate = await fixture.Connect(db);
        await using var first = await gate.BeginTransactionAsync(Cancel);
        const string stopFeed = "LOCK TABLE ingestion.feed IN ACCESS EXCLUSIVE MODE";
        await Execute(gate,stopFeed);
        using var worker = new WorkerProcess("intake",fixture.Connection(db,"test_ingestion"));
        async Task<DateTime> BlockedFeed()
        {
            var deadline = System.Diagnostics.Stopwatch.StartNew();
            while (deadline.Elapsed < TimeSpan.FromSeconds(5))
            {
                var start = await Scalar(monitor,$"""
                    SELECT query_start FROM pg_stat_activity
                    WHERE datname=current_database() AND usename='test_ingestion'
                        AND query LIKE '%ingestion.acquire(%' AND {gate.ProcessID}=ANY(pg_blocking_pids(pid))
                        AND EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
                            AND usename='test_ingestion' AND {admin.ProcessID}=ANY(pg_blocking_pids(pid))
                            AND query LIKE '%ingestion.next_media(%') LIMIT 1
                    """);
                if (start is DateTime time) return time;
                await Task.Delay(25,Cancel);
            }
            Assert.Fail("Expected a feed acquisition while the media check was blocked.");
            return default;
        }
        var before = await BlockedFeed();
        await first.CommitAsync(Cancel);
        // The next exclusive lock waits for the first acquisition to release its lock.
        await using var second = await gate.BeginTransactionAsync(Cancel);
        await Execute(gate,stopFeed);
        var after = await BlockedFeed();
        Assert.True(after>before);
        await second.CommitAsync(Cancel);
        await hold.CommitAsync(Cancel);
    }

    [Fact]
    public async Task CoverageWatchReportsAnEmptyInventoryOnStartup()
    {
        var db = await fixture.CreateDatabase();
        var command = WorkerProcess.Command();
        command.ArgumentList.Add(WorkerProcess.Executable("coverage"));
        command.ArgumentList.Add("coverage");
        command.ArgumentList.Add("--watch");
        command.Environment["CATALOG_OBSERVER_DATABASE"] = fixture.Connection(db,"test_observer");
        using var watcher = new WorkerProcess(command);
        var body = JsonNode.Parse(await watcher.Output())!;
        Assert.Equal(0,(int)body["feeds"]!);
        Assert.Equal(0,(int)body["turkeyOffers"]!);
        Assert.Equal("Catalog coverage requires attention.",await watcher.ErrorLine());
    }

    [Fact]
    public async Task AuthorizedResourceExpiresBeforeDispatchWithoutAnHttpRequest()
    {
        await CheckDispatch("media");
    }

    [Theory]
    [InlineData("directory")]
    [InlineData("feed")]
    public Task CoverageDispatchChecksLockedSources(string kind) => CheckDispatch(kind);

    [Theory]
    [InlineData("directory")]
    [InlineData("feed")]
    public Task CoverageChecksGrantWhenSavingTheReply(string kind) => CheckDispatch(kind, true);

    [Theory]
    [InlineData("feed")]
    [InlineData("directory")]
    public async Task CoverageDirectReplyChecksGrantAfterWaiting(string kind)
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var admin = await fixture.Connect(db);
        await using var worker = await fixture.Connect(db,"test_ingestion");
        await using var monitor = await fixture.Connect(db);
        var source = kind=="feed" ? "probe" : DiscoverySources.Phone;
        if (kind=="feed") await feeds.Register(source,false);
        else await feeds.Grant(source,1,DiscoveryRights);
        var table = "ingestion."+kind;
        await Execute(admin,$"UPDATE {table} SET next_at='epoch'");
        var lease = Assert.IsType<Guid>(await Scalar(worker,kind=="feed"
            ? "SELECT token FROM ingestion.acquire()" : "SELECT token FROM ingestion.next_directory()"));
        var reply = kind=="feed"
            ? $"SELECT ingestion.complete('{source}','{lease}',1,'busy',0,NULL,NULL)"
            : $"SELECT ingestion.finish_directory('{source}','{lease}','busy',NULL,NULL,NULL,0)";
        await using var hold = await admin.BeginTransactionAsync(Cancel);
        await Execute(admin,$"UPDATE rights.source SET expires_at=now()-interval '1 hour' WHERE source='{source}'");
        var pending = Scalar(worker,reply);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (!pending.IsCompleted && clock.Elapsed<TimeSpan.FromSeconds(5) &&
            await Scalar(monitor,$"SELECT {admin.ProcessID}=ANY(pg_blocking_pids({worker.ProcessID}))") is not true)
            await Task.Delay(10,Cancel);
        var waited = await Scalar(monitor,$"SELECT {admin.ProcessID}=ANY(pg_blocking_pids({worker.ProcessID}))");
        await hold.CommitAsync(Cancel);
        Assert.Equal("stale",await pending);
        Assert.Equal(true,waited);
        Assert.Equal(true,await Scalar(admin,$"SELECT checked_at IS NULL AND status='ready' FROM {table}"));
        Assert.Equal(0L,await Scalar(worker,"""
            SELECT count(*) FROM pg_proc WHERE pronamespace='ingestion'::regnamespace
              AND proname IN ('save_feed','finish_lease','save_directory')
              AND has_function_privilege(oid,'EXECUTE')
            """));
        await Execute(admin,$"UPDATE rights.source SET expires_at=now()+interval '1 hour' WHERE source='{source}'");
        Assert.Equal("busy",await Scalar(worker,reply));
    }

    private async Task CheckDispatch(string kind, bool during=false)
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var admin = await fixture.Connect(db);
        await using var monitor = await fixture.Connect(db);
        var source = kind=="directory" ? DiscoverySources.Phone : "probe";
        if (kind=="feed") await feeds.Register(source,false);
        else if (kind=="directory") await feeds.Grant(source,1,DiscoveryRights);
        else
        {
            await feeds.Grant(source,1,FeedRights | Usage.Embed);
            await Execute(admin,"""
                INSERT INTO ingestion.media_target(source,grant_version,kind,variant,market,reference,endpoint,next_at)
                VALUES ('probe',1,'video','unit','TR','clip','https://fixture.example/status','epoch');
                """);
        }
        var expire = $"UPDATE rights.source SET expires_at=now()-interval '1 minute' WHERE source='{source}'";
        var sent=0;
        using var http = new HttpClient(new Transport(_ =>
        {
            if (Interlocked.Increment(ref sent)==1 && during)
            {
                // Pause the final database check after HTTP has already started.
                using var update = new NpgsqlCommand(expire,admin);
                Assert.Equal(1,update.ExecuteNonQuery());
            }
            return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
        }));
        Task<string> Run() => kind switch
        {
            "feed" => feeds.Queue.CollectNext(new FeedClient(http,TimeProvider.System),Cancel),
            "directory" => new DiscoverySources(http).Refresh(feeds.Collector,Cancel),
            _ => new MediaChecks(http,feeds.Collector,TimeProvider.System).Next(Cancel)
        };
        var table = kind=="media" ? "media_target" : kind;
        await Execute(admin,$"UPDATE ingestion.{table} SET next_at='epoch'");
        await using var hold = await admin.BeginTransactionAsync(Cancel);
        if (!during) await Execute(admin,expire);
        var pending = Run();
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var waiting = false;
        while (!pending.IsCompleted && clock.Elapsed < TimeSpan.FromSeconds(5))
        {
            waiting = (bool)(await Scalar(monitor,$"""
                SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
                    AND usename='test_ingestion' AND {admin.ProcessID}=ANY(pg_blocking_pids(pid)))
                """))!;
            if (waiting) break;
            await Task.Delay(10,Cancel);
        }
        await hold.CommitAsync(Cancel);
        var status = await pending;
        Assert.Equal(during ? 1 : 0,sent);
        Assert.True(waiting);
        Assert.Equal("stale",status);
        Assert.Equal(true,await Scalar(admin,$"SELECT checked_at IS NULL AND status='ready' FROM ingestion.{table}"));
        if (kind=="media") Assert.Equal(true,await Scalar(admin,"SELECT observed_at IS NULL FROM ingestion.media_target"));
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.outbox"));
        // With the same endpoint and a valid, unclaimed job, exactly one request is expected.
        await Execute(admin,$"UPDATE rights.source SET expires_at=now()+interval '1 hour' WHERE source='{source}'");
        await Execute(admin,$"UPDATE ingestion.{table} SET lease_end='epoch'");
        Assert.Equal("busy",await Run());
        Assert.Equal(during ? 2 : 1,sent);
    }

    [Fact]
    public async Task DailyMediaChecksKeepTheLastSecondsOfTheWindow()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var admin = await fixture.Connect(db);
        await feeds.Grant("probe",1,FeedRights | Usage.Embed);
        await Execute(admin,"""
            INSERT INTO ingestion.media_target(source,grant_version,kind,variant,market,reference,endpoint,next_at)
            VALUES ('probe',1,'video','unit','TR','clip','https://fixture.example/status','epoch');
            """);
        var task = await Scalar(admin,"SELECT task FROM ingestion.next_media()");
        var token = await Scalar(admin,"SELECT lease FROM ingestion.media_target");
        Assert.Equal("available",await Scalar(admin,$"""
            SELECT ingestion.finish_media('{task}','{token}','available',clock_timestamp()-interval '23 hours 59 minutes 50 seconds',0)
            """));
        Assert.Equal(true,await Scalar(admin,"SELECT next_at=observed_at+interval '24 hours' FROM ingestion.media_target"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task MediaRevocationAndCompletionUseOneLockOrder(bool revokeFirst)
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var admin = await fixture.Connect(db);
        await using var rights = await fixture.Connect(db,"test_rights");
        await using var ingest = await fixture.Connect(db,"test_ingestion");
        await feeds.Grant("probe",1,FeedRights | Usage.Embed);
        await Execute(admin,"""
            INSERT INTO ingestion.media_target(source,grant_version,kind,variant,market,reference,endpoint,next_at)
            VALUES ('probe',1,'video','unit','TR','clip','https://fixture.example/status','epoch');
            """);
        var task = await Scalar(ingest,"SELECT task FROM ingestion.next_media()");
        var token = await Scalar(admin,"SELECT lease FROM ingestion.media_target");
        var finish = $"SELECT ingestion.finish_media('{task}','{token}','available',now(),0)";
        async Task Revoke() => await ChangeGrantAsync(rights,"probe",new(2,Usage.Display,DateTimeOffset.UtcNow.AddHours(1)),Cancel);
        if (revokeFirst)
        {
            await using var hold = await admin.BeginTransactionAsync(Cancel);
            await Execute(admin,"SELECT FROM rights.source WHERE source='probe' FOR UPDATE");
            var pending = Scalar(ingest,finish);
            await using var monitor = await fixture.Connect(db);
            await WaitForBlock(monitor,admin,ingest);
            await Execute(admin,"UPDATE rights.source SET version=2 WHERE source='probe'");
            await hold.CommitAsync(Cancel);
            Assert.Equal("stale",await pending);
        }
        else
        {
            await using var hold = await ingest.BeginTransactionAsync(Cancel);
            Assert.Equal("available",await Scalar(ingest,finish));
            var revoke = Revoke();
            await WaitForBlock(admin,ingest,rights);
            await hold.CommitAsync(Cancel);
            await revoke;
        }
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.media_target"));
        Assert.Equal("stale",await Scalar(ingest,finish));
        using var once = new WorkerProcess("media",fixture.Connection(db,"test_ingestion"),once:true);
        Assert.Equal("idle",await once.Output());
        await once.Completed();
    }

    private static async Task<JsonObject> Coverage(NpgsqlConnection observer) =>
        JsonNode.Parse((string)(await Scalar(observer, "SELECT operations.coverage()::text"))!)!.AsObject();

    [Theory]
    [InlineData("intake", "test_ingestion", "ingestion.acquire", "ingestion.next_directory")]
    [InlineData("project", "test_projection", "projection.apply_next", "projection.expire_fields")]
    public async Task ContinuousStagesStartIndependently(string mode, string login, string first, string second)
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        await using var monitor = await fixture.Connect(db);
        await using var hold = await admin.BeginTransactionAsync(Cancel);
        await Execute(admin, "LOCK TABLE rights.source IN ACCESS EXCLUSIVE MODE");
        using var worker = new WorkerProcess(mode, fixture.Connection(db, login));
        var deadline = System.Diagnostics.Stopwatch.StartNew();
        var count = 0L;
        while (deadline.Elapsed < TimeSpan.FromSeconds(10))
        {
            count = (long)(await Scalar(monitor, $"""
                SELECT count(DISTINCT query) FROM pg_stat_activity
                WHERE datname=current_database() AND usename='{login}' AND {admin.ProcessID}=ANY(pg_blocking_pids(pid))
                    AND (query LIKE '%{first}(%' OR query LIKE '%{second}(%' OR query LIKE '%ingestion.next_media(%')
                """))!;
            if (count == (mode == "intake" ? 3 : 2)) break;
            await Task.Delay(25, Cancel);
        }
        Assert.Equal(mode == "intake" ? 3L : 2L,count);
        await hold.CommitAsync(Cancel);
    }

    [Fact]
    public async Task CoverageCannotLoseAWithdrawnFeedOrHideAnEmptyCatalog()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture, db);
        await using var observer = await fixture.Connect(db, "test_observer");
        async Task Snapshot(int code)
        {
            var expected = await Coverage(observer);
            using var process = new WorkerProcess("coverage","",observer:fixture.Connection(db,"test_observer"));
            var line = await process.Summary(code);
            Assert.DoesNotContain('\n',line);
            Assert.True(JsonNode.DeepEquals(expected,JsonNode.Parse(line)));
            Assert.All(expected, p => Assert.True((long)p.Value! >= 0));
        }
        Assert.Equal(0,(int)(await Coverage(observer))["feeds"]!);
        await Snapshot(3);
        await feeds.Register("maker",true);
        Assert.Equal(1,(int)(await Coverage(observer))["unchecked"]!);
        await feeds.Import("maker",List(FeedTime,null));
        Assert.Equal(1,(int)(await Coverage(observer))["fresh"]!);
        Assert.Equal(0,(int)(await Coverage(observer))["publicVariants"]!);
        await Snapshot(3);
        await feeds.Grant("maker",2,Usage.Display);
        var withdrawn = await Coverage(observer);
        Assert.Equal(1,(int)withdrawn["feeds"]!);
        Assert.Equal(1,(int)withdrawn["missing"]!);
        Assert.Equal(0,(int)withdrawn["fresh"]!);
        await Snapshot(3);
    }

    [Fact]
    public async Task DailyCoverageSeparatesConfirmationFromOfferAgeAndFailures()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await feeds.Register("maker",true);
        await feeds.Import("maker",List(FeedTime,null));
        await feeds.Register("shop",false);
        await feeds.Import("shop",List(FeedTime));
        Assert.Equal(1,(int)(await Coverage(observer))["verifiedVariants"]!);
        Assert.Equal(0,(int)(await Coverage(observer))["turkeyOffers"]!);
        Assert.Equal(0,(int)(await Coverage(observer))["expiredOffers"]!);
        await Execute(admin, """
            UPDATE ingestion.feed SET checked_at=now()-interval '25 hours', next_at='epoch' WHERE source='shop';
            UPDATE projection.claim SET quote=jsonb_set(quote,'{ObservedAt}',to_jsonb(now()-interval '31 minutes'))
                WHERE source='shop';
            """);
        Assert.Equal(1,(int)(await Coverage(observer))["late"]!);
        using var http = new HttpClient(new Transport(request =>
        {
            Assert.NotEmpty(request.Headers.IfNoneMatch);
            return new HttpResponseMessage(HttpStatusCode.NotModified);
        }));
        Assert.Equal("unchanged",await feeds.Queue.CollectNext(new FeedClient(http,TimeProvider.System),Cancel));
        var current = await Coverage(observer);
        Assert.Equal(2,(int)current["fresh"]!);
        Assert.Equal(0,(int)current["late"]!);
        Assert.Equal(1,(int)current["expiredOffers"]!);
        await Due(admin,"shop");
        var lease = Assert.IsType<FeedLease>(await feeds.Queue.Acquire(Cancel));
        Assert.Equal("busy",await feeds.Queue.Complete(lease,new("busy",RetrySeconds:3600),Cancel));
        Assert.Equal(1,(int)(await Coverage(observer))["failing"]!);
        Assert.Null(await feeds.Queue.Acquire(Cancel));
    }

    [Fact]
    public async Task CoverageTracksDailyDirectoriesAndClockBoundaries()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await feeds.Grant(DiscoverySources.Phone,1,DiscoveryRights);
        using var http = new HttpClient(new Transport(_ => DirectoryResponse(PhoneRow)));
        Assert.Equal("imported",await new DiscoverySources(http).Refresh(feeds.Collector,Cancel));
        Assert.Equal(1,(int)(await Coverage(observer))["directories"]!);
        foreach (var (age,state) in new[]{(23,"fresh"),(24,"late"),(25,"late"),(-1,"invalid")})
        {
            await Execute(admin,$"UPDATE ingestion.directory SET checked_at=now()-interval '{age} hours'");
            Assert.Equal(1,(int)(await Coverage(observer))[state]!);
        }
        await feeds.Grant(DiscoverySources.Phone,2,Usage.Display);
        Assert.Equal(1,(int)(await Coverage(observer))["missing"]!);
        await feeds.Grant(DiscoverySources.Phone,3,DiscoveryRights);
        var reset = await Coverage(observer);
        Assert.Equal(1,(int)reset["directories"]!);
        Assert.Equal(0,(int)reset["missing"]!);
        Assert.Equal(1,(int)reset["unchecked"]!);
    }

    [Fact]
    public async Task CoverageExposesBlockedRevisionsAndLostReceipts()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await feeds.Register("maker",true);
        Assert.Equal("queued",await feeds.Receive("maker",List(FeedTime,null)));
        Assert.Equal(1,(int)(await Coverage(observer))["pending"]!);
        await Execute(admin,"UPDATE ingestion.outbox SET revision=2");
        Assert.Equal("idle",await feeds.Publish());
        Assert.Equal(1,(int)(await Coverage(observer))["blocked"]!);
        await Execute(admin,"UPDATE ingestion.outbox SET revision=1");
        using (var publisher = new WorkerProcess("project",fixture.Connection(db,"test_projection")))
            Assert.EndsWith(" publish published",await publisher.Output());
        Assert.Equal(0,(int)(await Coverage(observer))["missingReceipts"]!);
        await Execute(admin,"DELETE FROM projection.feed_receipt WHERE source='maker'");
        Assert.Equal(1,(int)(await Coverage(observer))["missingReceipts"]!);
        Assert.Equal(0,(int)(await Coverage(observer))["pending"]!);
    }

    [Fact]
    public async Task CoverageOnlyCountsExpiredCurrentListings()
    {
        var db = await Published();
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Import("maker",List(FeedTime,null));
        await Execute(admin,"""
            UPDATE projection.listing SET observed_at=observed_at-interval '2 hours' WHERE history;
            UPDATE projection.listing SET observed_at=now()-interval '29 minutes' WHERE NOT history;
            """);
        var count = (long)(await Scalar(admin,"SELECT count(*) FROM projection.listing WHERE NOT history"))!;
        Assert.True(count > 0);
        Assert.True((long)(await Scalar(admin,"SELECT count(*) FROM projection.listing WHERE history"))! > 0);
        Assert.Equal(true,await Scalar(admin,"SELECT bool_and(observed_at<now()-interval '1 hour') FROM projection.listing WHERE history"));
        Assert.Equal(0,(long)(await Coverage(observer))["expiredOffers"]!);
        await Execute(admin,"UPDATE projection.listing SET observed_at=now()-interval '31 minutes' WHERE NOT history");
        Assert.Equal(count,(long)(await Coverage(observer))["expiredOffers"]!);
        await Execute(admin,"UPDATE rights.source SET expires_at=now()-interval '1 hour' WHERE source='demo'");
        Assert.Equal(0,(long)(await Coverage(observer))["expiredOffers"]!);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CoverageRejectsAnObserverWithIngestionPower(bool inherited)
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        var login = fixture.Connection(db,"test_observer");
        using (var initial = new WorkerProcess("coverage","",observer:login))
            Assert.NotEmpty(await initial.Summary(3));
        try
        {
            await Execute(admin,inherited
                ? "GRANT catalog_ingestion TO catalog_observer"
                : "GRANT USAGE ON SCHEMA ingestion TO test_observer; GRANT EXECUTE ON FUNCTION ingestion.acquire() TO test_observer");
            await using var observer = await fixture.Connect(db,"test_observer");
            Assert.Equal(true,await Scalar(observer,"SELECT has_function_privilege('ingestion.acquire()','EXECUTE')"));
            using var process = new WorkerProcess("coverage","",observer:login);
            Assert.Empty(await process.Summary(1,"Operation summary unavailable."));
        }
        finally
        {
            if (inherited) await Execute(admin,"REVOKE catalog_ingestion FROM catalog_observer");
        }
    }

    [Fact]
    public async Task InterruptedCollectionRecoversWithASinglePublicationReceipt()
    {
        var db = await fixture.CreateDatabase();
        await using var admin = await fixture.Connect(db);
        FeedLease original;
        await using (var first = new RefreshDb(fixture,db))
        {
            await first.Register("maker",true);
            original = Assert.IsType<FeedLease>(await first.Queue.Acquire(Cancel));
        }
        await using var restarted = new RefreshDb(fixture,db);
        Assert.Null(await restarted.Queue.Acquire(Cancel));
        await Execute(admin,"UPDATE ingestion.feed SET lease_end=now()-interval '1 minute'");
        var time = FeedTime;
        var late = ProductFeed.Parse(Bytes(List(time,null)),original.Feed,DateTimeOffset.UtcNow);
        await restarted.Import("maker",List(time,null));
        Assert.Equal("stale",await restarted.Queue.Complete(original,new("received",late),Cancel));
        Assert.Equal("idle",await restarted.Publish());
        Assert.Equal(1L,await Scalar(admin,"SELECT count(*) FROM projection.feed_receipt"));
        Assert.Equal(1L,await Scalar(admin,"SELECT published FROM ingestion.feed"));
    }

    [Fact]
    public async Task IndependentFeedsAndAvailableTurkishStockAreSeparate()
    {
        var db = await Published();
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await using var feeds = new RefreshDb(fixture,db);
        await feeds.Register("maker",true);
        await feeds.Import("maker",List(FeedTime,null));
        await Execute(admin,"""
            UPDATE projection.listing SET observed_at=now()-interval '1 minute' WHERE NOT history;
            UPDATE projection.listing SET destination='{"Market":"TR","ShipTo":"TR","Currency":"TRY"}',
                body=jsonb_set(body,'{Quote,Destination}','{"Market":"TR","ShipTo":"TR","Currency":"TRY"}')
                WHERE ctid=(SELECT ctid FROM projection.listing WHERE NOT history AND
                    (body#>>'{Quote,Stock}')::integer>0 AND (body#>>'{Quote,DeliveryConfirmed}')::boolean LIMIT 1);
            """);
        using var process = new WorkerProcess("coverage","",observer:fixture.Connection(db,"test_observer"));
        var answer = JsonNode.Parse(await process.Summary(0))!;
        Assert.Equal(1,(int)answer["turkeyOffers"]!);
        Assert.True((int)answer["publicVariants"]! > 0);
        Assert.Equal(0,(int)answer["verifiedVariants"]!);
        await Execute(admin,"UPDATE projection.listing SET body=jsonb_set(body,'{Quote,Stock}','0') WHERE NOT history");
        Assert.Equal(0,(int)(await Coverage(observer))["turkeyOffers"]!);
    }

    [Theory]
    [InlineData("photo")]
    [InlineData("product")]
    [InlineData("video")]
    public async Task AuthorizedResourceChecksRetryAndNeverApproveContent(string kind)
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await feeds.Grant("probe",1,FeedRights | Usage.Media | Usage.Embed);
        await Execute(admin,$"""
            INSERT INTO ingestion.media_target(source,grant_version,kind,variant,market,reference,endpoint)
            VALUES ('probe',1,'{kind}','unit','TR','clip','https://fixture.example/status');
            """);
        async Task DueNow() => await Execute(admin,"UPDATE ingestion.media_target SET next_at='epoch'");
        var calls = 0;
        var scenario = "good";
        using var http = new HttpClient(new Transport(request =>
        {
            Assert.Equal("https://fixture.example/status",request.RequestUri!.AbsoluteUri);
            calls++;
            if (scenario is "busy" or "down")
                return new HttpResponseMessage(scenario=="busy" ? HttpStatusCode.TooManyRequests : HttpStatusCode.ServiceUnavailable)
                {
                    Headers = { RetryAfter = new(TimeSpan.FromHours(2)), CacheControl = new() { NoStore=true } }
                };
            var body = System.Text.Json.JsonSerializer.Serialize(new
            {
                Kind=kind, Product="unit", Market=scenario=="region" ? "DE" : "TR",
                Reference=scenario=="ref" ? "other" : "clip", Available=scenario!="removed",
                ObservedAt=DateTimeOffset.UtcNow.AddMinutes(scenario=="old" ? -1500 : -1)
                    .ToString(scenario=="local" ? "yyyy-MM-dd'T'HH:mm:ss" : "O",System.Globalization.CultureInfo.InvariantCulture)
            });
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(body,System.Text.Encoding.UTF8,"application/json"),
                Headers = { CacheControl=new() { NoStore=scenario=="withdraw" } }
            };
        }));
        Task<string> Run() => new MediaChecks(http,feeds.Collector,TimeProvider.System).Next(Cancel);
        await DueNow();
        Assert.Equal(1,(int)(await Coverage(observer))["mediaDue"]!);
        Assert.Equal("available",await Run());
        Assert.Equal("idle",await Run());
        Assert.Equal(1,calls);
        Assert.Equal(0,(int)(await Coverage(observer))["mediaDue"]!);
        Assert.Equal(true,await Scalar(admin,"SELECT next_at-observed_at BETWEEN interval '23 hours 59 minutes' AND interval '24 hours 1 minute' FROM ingestion.media_target"));
        var valid = await Scalar(admin,"SELECT checked_at FROM ingestion.media_target");
        foreach(var failure in new[]{"region","ref","old","local","busy","down"})
        {
            scenario=failure;
            await DueNow();
            Assert.Equal(failure is "busy" or "down" ? "busy" : "invalid",await Run());
            Assert.Equal(valid,await Scalar(admin,"SELECT checked_at FROM ingestion.media_target"));
            Assert.Equal(1,(int)(await Coverage(observer))["mediaFailed"]!);
            Assert.Equal("idle",await Run());
        }
        Assert.Equal(true,await Scalar(admin,"SELECT next_at>now()+interval '115 minutes' FROM ingestion.media_target"));
        await DueNow();
        scenario="removed";
        Assert.Equal("unavailable",await Run());
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM projection.review_video"));
        scenario="withdraw";
        await DueNow();
        Assert.Equal("withdrawn",await Run());
        Assert.Equal(1,(int)(await Coverage(observer))["mediaMissing"]!);
        Assert.Equal("idle",await Run());
        Assert.Equal(9,calls);
    }

    [Fact]
    public async Task MediaRevocationWinsAgainstAnInFlightResponse()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var admin = await fixture.Connect(db);
        await feeds.Grant("probe",1,FeedRights | Usage.Embed);
        await Execute(admin,"""
            INSERT INTO ingestion.media_target(source,grant_version,kind,variant,market,reference,endpoint,next_at)
            VALUES ('probe',1,'video','unit','TR','clip','https://fixture.example/status','epoch');
            """);
        var id = (Guid)(await Scalar(admin,"SELECT task FROM ingestion.next_media()"))!;
        Assert.Null(await Scalar(admin,"SELECT task FROM ingestion.next_media()"));
        var lease = (Guid)(await Scalar(admin,"SELECT lease FROM ingestion.media_target"))!;
        await feeds.Grant("probe",2,Usage.Display);
        Assert.Equal("stale",await Scalar(admin,$"SELECT ingestion.finish_media('{id}','{lease}','available',now(),0)"));
        Assert.Equal(0L,await Scalar(admin,"SELECT count(*) FROM ingestion.media_target"));
        await using var observer = await fixture.Connect(db,"test_observer");
        Assert.Equal(1,(int)(await Coverage(observer))["mediaMissing"]!);
        Assert.Null(await Scalar(admin,"SELECT task FROM ingestion.next_media()"));
    }

    [Fact]
    public async Task CoverageFollowsAReapprovedResourceAcrossTaskIds()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        async Task<Guid> Register(int grant, string route, string reference)
        {
            await feeds.Grant("probe",grant,FeedRights | Usage.Embed);
            return Assert.IsType<Guid>(await Scalar(admin,$"""
                INSERT INTO ingestion.media_target(source,grant_version,kind,variant,market,reference,endpoint)
                VALUES ('probe',{grant},'video','unit','TR','{reference}','https://fixture.example/{route}')
                RETURNING id
                """));
        }
        async Task Check(int expected,int missing,int due)
        {
            var summary = await Coverage(observer);
            Assert.Equal(expected,(int)summary["mediaExpected"]!);
            Assert.Equal(missing,(int)summary["mediaMissing"]!);
            Assert.Equal(due,(int)summary["mediaDue"]!);
        }
        var first = await Register(1,"status","clip");
        var original = Assert.IsType<byte[]>(await Scalar(admin,"SELECT key FROM operations.refresh_target WHERE kind='media'"));
        await Check(1,0,1);
        await feeds.Grant("probe",2,Usage.None);
        await Check(1,1,0);
        Assert.NotEqual(first,await Register(3,"status","clip"));
        await Check(1,0,1);
        await Register(4,"another","clip");
        await Check(2,1,1);
        await Register(5,"another","replacement");
        await Check(3,2,1);
        // Explicit retirement clears only the reviewed obligation.
        await using var retire = new NpgsqlCommand("DELETE FROM operations.refresh_target WHERE kind='media' AND key=$1",admin);
        retire.Parameters.AddWithValue(original);
        Assert.Equal(1,await retire.ExecuteNonQueryAsync(Cancel));
        await Check(2,1,1);
        await Execute(admin,"UPDATE ingestion.media_target SET endpoint='https://fixture.example/new'");
        await Check(3,2,1);
    }

    [Fact]
    public async Task CoverageExpiredMediaLeaseCannotCommitBeforeOrAfterReassignment()
    {
        var db = await fixture.CreateDatabase();
        await using var feeds = new RefreshDb(fixture,db);
        await using var admin = await fixture.Connect(db);
        await using var ingest = await fixture.Connect(db,"test_ingestion");
        await feeds.Grant("probe",1,FeedRights | Usage.Embed);
        await Execute(admin,"""
            INSERT INTO ingestion.media_target(source,grant_version,kind,variant,market,reference,endpoint,next_at)
            VALUES ('probe',1,'video','unit','TR','clip','https://fixture.example/status','epoch');
            """);
        var id = Assert.IsType<Guid>(await Scalar(ingest,"SELECT task FROM ingestion.next_media()"));
        var old = Assert.IsType<Guid>(await Scalar(admin,"SELECT lease FROM ingestion.media_target"));
        var canSend = $"SELECT ingestion.media_allowed('{id}','{old}')";
        var finish = $"SELECT ingestion.finish_media('{id}','{old}','available',now(),0)";
        Assert.Equal(true,await Scalar(ingest,canSend));
        await Execute(admin,"UPDATE ingestion.media_target SET lease_end=now()-interval '1 minute'");
        Assert.Equal(false,await Scalar(ingest,canSend));
        Assert.Equal("stale",await Scalar(ingest,finish));
        var token = Assert.IsType<Guid>(await Scalar(ingest,"SELECT token FROM ingestion.next_media()"));
        Assert.NotEqual(old,token);
        Assert.Equal("stale",await Scalar(ingest,finish));
        Assert.Equal("available",await Scalar(ingest,$"SELECT ingestion.finish_media('{id}','{token}','available',now(),0)"));
        Assert.Equal("stale",await Scalar(ingest,finish));
        Assert.Null(await Scalar(ingest,"SELECT task FROM ingestion.next_media()"));
    }

    [Fact]
    public async Task CoverageKeepsThousandsOfSourcesDistinctAcrossARecheck()
    {
        var db = await fixture.CreateDatabase();
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await Execute(admin,"""
            INSERT INTO rights.source(source,version,allowed,expires_at)
                SELECT 'batch-'||i,1,229,now()+interval '1 day' FROM generate_series(1,2000) i;
            INSERT INTO ingestion.feed(source,grant_version,endpoint,root_key,evidence_ref,manufacturer,brand,
                market,ship_to,currency,checked_at,next_at)
            SELECT source,version,'https://'||source||'.example/catalog',source,'sample',true,'Sample','TR','TR','TRY',
                CASE WHEN source='batch-1' THEN now()-interval '25 hours' ELSE now()-interval '1 hour' END,
                CASE WHEN source='batch-1' THEN 'epoch'::timestamptz ELSE now()+interval '1 hour' END
            FROM rights.source WHERE source LIKE 'batch-%';
            """);
        var before = await Coverage(observer);
        Assert.Equal(2000,(int)before["feeds"]!);
        Assert.Equal(1999,(int)before["fresh"]!);
        Assert.Equal(1,(int)before["late"]!);
        await using var feeds = new RefreshDb(fixture,db);
        Assert.Equal("queued",await feeds.Receive("batch-1",List(FeedTime,null)));
        Assert.Equal("published",await feeds.Publish());
        Assert.Equal(2000,(int)(await Coverage(observer))["fresh"]!);
        Assert.Null(await feeds.Queue.Acquire(Cancel));
    }

    [Fact]
    public async Task DailyMediaReviewDoesNotRenewOrPublish()
    {
        var db = await Published();
        await using var observer = await fixture.Connect(db,"test_observer");
        await using var admin = await fixture.Connect(db);
        await ConfigureReview(db);
        var original = await Coverage(observer);
        Assert.Equal(0,(int)original["videoChecksDue"]!);
        await Execute(admin,"""
            UPDATE projection.review_video SET checked_at=now()-interval '25 hours';
            INSERT INTO rights.source VALUES ('photo:'||repeat('a',64),1,241,now()+interval '23 hours');
            """);
        var previous = await Scalar(admin,"SELECT checked_at FROM projection.review_video");
        for (var pass=0;pass<2;pass++)
        {
            var due = await Coverage(observer);
            Assert.Equal(1,(int)due["videoChecksDue"]!);
            Assert.Equal(1+(int)original["photoGrantsDue"]!,(int)due["photoGrantsDue"]!);
            Assert.Equal(previous,await Scalar(admin,"SELECT checked_at FROM projection.review_video"));
        }
        await Execute(admin,"UPDATE projection.review_video SET withdrawn_at=now()");
        Assert.Equal(0,(int)(await Coverage(observer))["videoChecksDue"]!);
    }
}
