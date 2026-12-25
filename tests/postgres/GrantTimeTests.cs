using System.Text.Json;
using Catalog.Contracts;
using Catalog.PublicApi;
using Npgsql;
using Xunit;
using static Catalog.Tests.DatabaseFixture;
using static Catalog.Publication.PostgresPublisher;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    [Fact]
    public Task FieldRecoversAfterYearTenThousand() => RecoverField("10000-01-01 00:00:00+00");

    [Fact]
    public Task FieldRecoversAfterPositiveInfinity() => RecoverField("infinity");

    private async Task RecoverField(string legacy)
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var admin = await fixture.Connect(db);
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        var next = Claim("a", Weight, 2) with { ObservedAt = DateTimeOffset.FromUnixTimeSeconds(Now.ToUnixTimeSeconds() - 120) };
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("a", Weight with { Number = 26 }), Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("b", Weight), Cancel));
        await using var change = new NpgsqlCommand("""
            UPDATE projection.evidence SET observed_at=$1::text::timestamptz
            WHERE source='a' AND field='weight' AND sequence=1 RETURNING sequence
            """, admin);
        change.Parameters.AddWithValue(legacy);
        Assert.Equal(1L, await change.ExecuteScalarAsync(Cancel));
        Assert.Empty(await Fields(reader));
        Assert.Equal("forbidden", await RecordFieldAsync(writer, next with { FieldVersion = 2 }, Cancel));
        Assert.Equal("invalid", await RecordFieldAsync(writer, next with { ObservedAt = Now.AddDays(1) }, Cancel));
        Assert.Equal("conflict", await RecordFieldAsync(writer, next with { Sequence = 1 }, Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, next, Cancel));
        Assert.Equal("duplicate", await RecordFieldAsync(writer, next, Cancel));
        Assert.Equal("conflict", await RecordFieldAsync(writer, next with { Digest = new string('b', 64) }, Cancel));
        Assert.Equal("gap", await RecordFieldAsync(writer, next with { Sequence = 4 }, Cancel));
        Assert.Equal("older", await RecordFieldAsync(writer, next with { Sequence = 3, ObservedAt = next.ObservedAt.AddSeconds(-1) }, Cancel));

        async Task CurrentPair()
        {
            var field = Assert.Single(await Fields(reader));
            Assert.Equal(Weight, field.Value);
            Assert.Equal(new[] { "a", "b" }, field.Proofs.Select(p => p.Source));
            Assert.Equal(next.ObservedAt, field.Proofs[0].ObservedAt);
            await using var history = new NpgsqlCommand("""
                SELECT count(*) FROM projection.evidence e
                JOIN projection.field_cursor c USING(source,id,field)
                JOIN projection.evidence_head h USING(source,id,field)
                WHERE e.source='a' AND e.field='weight' AND c.sequence=2 AND h.sequence=2 AND
                     ((e.sequence=1 AND e.observed_at=$1::text::timestamptz AND e.body->>'Number'='26')
                      OR (e.sequence=2 AND e.body->>'Number'='25'))
                """, admin);
            history.Parameters.AddWithValue(legacy);
            Assert.Equal(2L, await history.ExecuteScalarAsync(Cancel));
        }
        await CurrentPair();
        var catalog = new PostgresCatalog(reader);
        foreach (var full in new[] { false, true })
        {
            await Execute(admin, "DELETE FROM projection.evidence_head WHERE field='weight'");
            Assert.Empty(await Fields(reader));
            var snapshot = await catalog.ReadAsync(Cancel);
            if (full) Assert.True(await Rebuild(writer, snapshot, Seed));
            else Assert.Equal(2L, await Scalar(writer,
                $"SELECT projection.rebuild_fields({snapshot.RightsVersion},{snapshot.PublicationVersion})"));
            await CurrentPair();
        }
    }

    [Fact]
    public async Task FieldRetainsTheLastValidObservationAcrossInvalidRows()
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var admin = await fixture.Connect(db);
        var first = Claim("a", Weight) with { ObservedAt = DateTimeOffset.FromUnixTimeSeconds(Now.ToUnixTimeSeconds() - 120) };
        for (var sequence = 1; sequence <= 3; sequence++)
            Assert.Equal("recorded", await RecordFieldAsync(writer, first with { Sequence = sequence }, Cancel));
        Assert.Equal(2L, await Scalar(admin, """
            WITH changed AS (
                UPDATE projection.evidence SET observed_at=CASE sequence
                    WHEN 2 THEN timestamptz '10000-01-01 00:00:00+00' ELSE 'infinity'::timestamptz END
                WHERE source='a' AND field='weight' AND sequence IN (2,3) RETURNING sequence
            ) SELECT count(*) FROM changed
            """));
        var next = first with { Sequence = 4 };
        Assert.Equal("older", await RecordFieldAsync(writer, next with { ObservedAt = first.ObservedAt.AddTicks(-10) }, Cancel));
        Assert.Equal("gap", await RecordFieldAsync(writer, next with { Sequence = 5 }, Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, next, Cancel));
        Assert.Equal(4L, await Scalar(admin, "SELECT count(*) FROM projection.evidence WHERE source='a' AND field='weight'"));
    }

    [Fact]
    public async Task RepresentableFieldDatesStillOrderObservations()
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var admin = await fixture.Connect(db);
        var first = Claim("a", Weight) with { ObservedAt = DateTimeOffset.FromUnixTimeSeconds(Now.ToUnixTimeSeconds() - 60) };
        Assert.Equal("recorded", await RecordFieldAsync(writer, first, Cancel));
        var next = first with { Sequence = 2 };
        Assert.Equal("older", await RecordFieldAsync(writer, next with { ObservedAt = first.ObservedAt.AddTicks(-10) }, Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, next, Cancel));
        Assert.Equal(2L, await Scalar(admin, """
            UPDATE projection.evidence SET observed_at=timestamptz '9999-12-31 23:59:59.999999+00'
            WHERE source='a' AND field='weight' AND sequence=2 RETURNING sequence
            """));
        Assert.Equal("older", await RecordFieldAsync(writer, next with { Sequence = 3 }, Cancel));
        Assert.Equal(2L, await Scalar(admin, "SELECT sequence FROM projection.field_cursor WHERE source='a' AND field='weight'"));
    }

    [Fact]
    public async Task FieldWriterRejectsDatesBeforeTheFirstUtcInstant()
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        var claim = Claim("a", Weight);
        async Task<object?> Write(string instant, long version = 1)
        {
            await using var cmd = new NpgsqlCommand(
                "SELECT projection.record_field(jsonb_set($1::jsonb,'{ObservedAt}',to_jsonb($2::text)))", writer);
            cmd.Parameters.AddWithValue(JsonSerializer.Serialize(claim with { FieldVersion = version }));
            cmd.Parameters.AddWithValue(instant);
            return await cmd.ExecuteScalarAsync(Cancel);
        }

        const string earlier = "0001-01-01 02:59:59.999999+03";
        Assert.Equal("forbidden", await Write(earlier, 2));
        Assert.Equal("invalid", await Write(earlier));
        Assert.Equal("invalid", await Write("infinity"));
        Assert.Equal("invalid", await Write("9999-12-31 00:00:00+00"));
        Assert.Equal("recorded", await Write("0001-01-01 03:00:00+03"));
        Assert.Equal("duplicate", await Write("0001-01-01 00:00:00+00"));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("b", Weight), Cancel));
        var proof = Assert.Single(Assert.Single(await Fields(reader)).Proofs, p => p.Source == "a");
        Assert.Equal(DateTimeOffset.MinValue, proof.ObservedAt);
        Assert.Equal(TimeSpan.Zero, proof.ObservedAt.Offset);
        Assert.Equal("recorded", await RecordFieldAsync(writer, claim with { Sequence = 2 }, Cancel));
    }

    [Fact]
    public async Task LegacyFieldTimeCannotSupplyOrSuppressIndependentProofs()
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var admin = await fixture.Connect(db);
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        foreach (var name in new[] { "a", "b" })
            Assert.Equal("recorded", await RecordFieldAsync(writer, Claim(name, Weight), Cancel));
        Assert.Equal(2, Assert.Single(await Fields(reader)).Proofs.Length);
        await Execute(admin, """
            UPDATE projection.evidence
            SET observed_at=timestamptz '0001-01-01 00:00:00+00' - interval '1 microsecond'
            WHERE source='a' AND field='weight'
            """);
        Assert.Empty(await Fields(reader));
        foreach (var stamp in new[] { "10000-01-01 00:00:00+00", "infinity", "-infinity", "0001-01-01 02:59:59.999999+03" })
        {
            await using var change = new NpgsqlCommand(
                "UPDATE projection.evidence SET observed_at=$1::text::timestamptz WHERE source='a' AND field='weight'", admin);
            change.Parameters.AddWithValue(stamp);
            Assert.Equal(1, await change.ExecuteNonQueryAsync(Cancel));
            Assert.Empty(await Fields(reader));
        }
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("c", Weight), Cancel));

        async Task CheckPair()
        {
            var field = Assert.Single(await Fields(reader));
            Assert.Equal(Weight, field.Value);
            Assert.Equal(new[] { "b", "c" }, field.Proofs.Select(p => p.Source));
            Assert.Equal(1L, await Scalar(admin, """
                SELECT count(*) FROM projection.evidence e
                JOIN projection.field_cursor c USING(id,field,source,sequence)
                WHERE source='a' AND field='weight' AND sequence=1
                  AND observed_at<timestamptz '0001-01-01 00:00:00+00'
                """));
        }
        await CheckPair();
        // An out-of-range row must not veto a healthy pair by disagreeing with it.
        Assert.Equal("26", await Scalar(admin, """
            UPDATE projection.evidence SET body=jsonb_set(body,'{Number}','26')
            WHERE source='a' AND field='weight'
            RETURNING body->>'Number'
            """));
        await CheckPair();
        var catalog = new PostgresCatalog(reader);
        foreach (var full in new[] { false, true })
        {
            await Execute(admin, "DELETE FROM projection.evidence_head WHERE field='weight'");
            Assert.Empty(await Fields(reader));
            var snapshot = await catalog.ReadAsync(Cancel);
            if (full) Assert.True(await Rebuild(writer, snapshot, Seed));
            else Assert.Equal(3L, await Scalar(writer,
                $"SELECT projection.rebuild_fields({snapshot.RightsVersion},{snapshot.PublicationVersion})"));
            await CheckPair();
        }
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("a", Weight, 2), Cancel));
        Assert.Equal(3, Assert.Single(await Fields(reader)).Proofs.Length);
    }

    private const string LastUtcText = "9999-12-31 23:59:59.999999+00";
    private static readonly DateTimeOffset LastUtc = DateTimeOffset.MaxValue.AddTicks(-9);
    private static readonly Destination GrantDestination = new("DE", "FR", "EUR");

    private static void CheckDeadline(DateTimeOffset value)
    {
        Assert.Equal(LastUtc, value);
        Assert.Equal(TimeSpan.Zero, value.Offset);
    }

    private static async Task<ReferenceRate?> Reference(NpgsqlDataSource reader)
    {
        var slice = new CatalogRead(["ananda-stealth"], GrantDestination, DisplayCurrency: "TRY");
        var snapshot = await new PostgresCatalog(reader).ReadAsync(slice, Cancel);
        return Assert.Single(snapshot.Listings, item => item.Source == "demo").Reference;
    }

    [Fact]
    public async Task ReferenceRateKeepsUtcOutsideTheSlice()
    {
        var db = await Published();
        await AllowRates(db);
        await using var admin = await fixture.Connect(db);
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        Assert.Equal("recorded", await Rate(writer, Instant(Boundary), Instant(Boundary.AddHours(1))));
        await Execute(admin, $"UPDATE rights.source SET expires_at='{LastUtcText}' WHERE source='rates'");
        var rate = Assert.IsType<ReferenceRate>(await Reference(reader));
        CheckDeadline(rate.ExpiresAt);
        Assert.Equal(TimeSpan.Zero, rate.PublishedAt.Offset);
        await Execute(admin, "UPDATE rights.source SET expires_at=now()+interval '1 day' WHERE source='rates'");
        Assert.Equal("recorded", await Rate(writer, Instant(Boundary.AddSeconds(1)), Instant(LastUtc)));
        CheckDeadline(Assert.IsType<ReferenceRate>(await Reference(reader)).ValidUntil);
        await Execute(admin, "UPDATE rights.source SET expires_at='infinity' WHERE source='rates'");
        Assert.Null(await Reference(reader));
    }

    [Fact]
    public async Task InvalidRateDeadlineKeepsOnlyTheOriginalOffer()
    {
        var db = await Published();
        await AllowRates(db);
        await using var admin = await fixture.Connect(db);
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        Assert.Equal("recorded", await Rate(writer, Instant(Boundary), Instant(Boundary.AddHours(1))));
        Assert.Equal("recorded", await Rate(writer, Instant(Boundary.AddSeconds(1)), Instant(Boundary.AddHours(2)), "3"));
        Assert.Equal(3m, Assert.IsType<ReferenceRate>(await Reference(reader)).Multiplier);
        // A damaged newest record must not revive its predecessor.
        foreach (var value in new[] { "infinity", "10000-01-01 00:00:00+00" })
        {
            await Execute(admin, $"UPDATE projection.rate SET valid_until='{value}' WHERE multiplier=3");
            Assert.Null(await Reference(reader));
        }
    }

    [Fact]
    public async Task EarliestRateDoesNotLeakHistoryOrHideTheCurrentOffer()
    {
        var db = await Published();
        await AllowRates(db);
        await using var admin = await fixture.Connect(db);
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        const string first = "timestamptz '0001-01-01 00:00:00+00'";
        const string earlier = first + " - interval '1 microsecond'";
        var until = Instant(Boundary.AddHours(1));
        Assert.Equal("invalid", await Rate(writer, earlier, until));
        Assert.Equal("recorded", await Rate(writer, first, until));
        var rate = Assert.IsType<ReferenceRate>(await Reference(reader));
        Assert.Equal(DateTimeOffset.MinValue, rate.PublishedAt);
        Assert.Equal(TimeSpan.Zero, rate.PublishedAt.Offset);

        // Simulate an old row that bypassed the rate writer.
        await Execute(admin, $"UPDATE projection.rate SET published_at={earlier} WHERE published_at={first}");
        Assert.Null(await Reference(reader));
        var history = new CatalogRead(["ananda-stealth"], GrantDestination, History: true, DisplayCurrency: "TRY");
        Assert.Empty((await new PostgresCatalog(reader).ReadAsync(history, Cancel)).History);
    }

    [Fact]
    public Task BrowseProofKeepsUtcOutsideTheSlice() => ReadCableDeadline(true);

    [Fact]
    public Task DetailProofKeepsUtcOutsideTheSlice() => ReadCableDeadline(false);

    private async Task ReadCableDeadline(bool browse)
    {
        const string id = "ananda-stealth";
        var db = await Published();
        await ConfigureReview(db);
        await AddConnections(db);
        await using var admin = await fixture.Connect(db);
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        await Execute(admin, $"""
            UPDATE rights.source SET expires_at='{LastUtcText}' WHERE source='desk';
            UPDATE rights.field_grant SET expires_at='{LastUtcText}' WHERE source='desk';
            """);
        var catalog = new PostgresCatalog(reader);
        foreach (var second in new[] { false, true })
        {
            var query = second ? "Ananda" : "";
            var page = new BrowseRequest("en", query, CatalogQuery.SearchTerm(query), [], [], [], [],
                null, null, false, false, 50, false, null);
            var request = browse ? new CatalogRead(null, GrantDestination, Browse: page) :
                new CatalogRead(second ? [id, Unit.Id] : [id], GrantDestination, Fields: true);
            var snapshot = await catalog.ReadAsync(request, Cancel);
            var fields = snapshot.Fields.Where(field => field.Variant.Id == id).ToArray();
            Assert.Equal(ConnectionSamples.Length, fields.Length);
            foreach (var field in fields)
                CheckDeadline(Assert.Single(field.Proofs, proof => proof.Source == "desk").ExpiresAt);
        }
        await Execute(admin, "UPDATE rights.source SET expires_at='infinity' WHERE source='desk'");
        var current = await catalog.ReadAsync(new([id], GrantDestination, Fields: true), Cancel);
        Assert.Single(current.Variants);
        Assert.Empty(current.Fields);
    }

    [Fact]
    public async Task DeviceProofUsesUtcWithinItsReviewWindow()
    {
        var db = await WithDevices();
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        await ConfirmDevice(writer, rights, CheckDevice("a"));
        await ConfirmDevice(writer, rights, CheckDevice("b"));
        var result = Assert.Single(await Findings(reader));
        Assert.Equal(2, result.Proofs.Length);
        Assert.All(result.Proofs, proof =>
        {
            Assert.Equal(TimeSpan.Zero, proof.ObservedAt.Offset);
            Assert.Equal(TimeSpan.Zero, proof.ExpiresAt.Offset);
            Assert.True(proof.ExpiresAt > proof.ObservedAt);
            Assert.True(proof.ExpiresAt <= proof.ObservedAt.AddHours(8760));
        });
    }

    [Fact]
    public async Task InvalidVideoSourceStaysInTheReviewCount()
    {
        var db = await Published();
        await ConfigureReview(db);
        await using var observer = await fixture.Connect(db, "test_observer");
        await using var admin = await fixture.Connect(db);
        await using var reader = IstanbulReader(db);
        await CheckOffset(reader);
        async Task Verify(int expected, bool visible)
        {
            Assert.Equal(expected, (int)(await Coverage(observer))["videoChecksDue"]!);
            var snapshot = await new PostgresCatalog(reader).ReadAsync(
                new(["ananda-stealth"], GrantDestination, Fields: true), Cancel);
            Assert.Equal(visible ? 1 : 0, snapshot.ReviewVideos.Length);
        }
        await Verify(0, true);
        foreach (var deadline in new[] { "10000-01-01 00:00:00+00", "infinity" })
        {
            await Execute(admin, $"UPDATE rights.source SET expires_at='{deadline}' WHERE source='clip'");
            await Verify(1, false);
            await Execute(admin, "UPDATE rights.source SET expires_at=now()+interval '1 hour' WHERE source='clip'");
            await Verify(0, true);
        }
        await Execute(admin, "UPDATE rights.source SET expires_at='infinity' WHERE source='clip'");
        await Execute(admin, "UPDATE projection.review_video SET withdrawn_at=now()");
        await Verify(0, false);
    }
}
