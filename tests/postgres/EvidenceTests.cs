using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Catalog.Contracts;
using Catalog.PublicApi;
using Npgsql;
using Xunit;
using static Catalog.Tests.DatabaseFixture;
using static Catalog.Publication.PostgresPublisher;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private static readonly Variant Unit = SampleModel("s12-pro");
    private const Usage FieldAccess = Usage.Read | Usage.Store | Usage.Display | Usage.Commercial;
    private static readonly FieldValue Weight = new("v1", "weight", "g", 25);
    private static readonly FieldValue Response = new("v1", "frequency-response", "dB", Curve:
        new("sweep", "3", "coupler", "cal-1", "1", "sealed", "mean", "raw", null,
            [new(20, 0), new(100, -1.3m)]));

    private FieldEvent Claim(string name, FieldValue value, long sequence = 1) =>
        new(Unit, 1, value, name, 1, 1, sequence, $"https://{name}.invalid/product", new(name[0], 64), Now.AddMinutes(-1));

    private static async Task Permit(NpgsqlConnection rights, string name, string kind,
        long version = 1, Usage flags = FieldAccess, string? root = null, string expiry = "1 day",
        string? host = null)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT rights.set_field($1,$2,1,$3,$4,$5,$6,'license-v1',clock_timestamp()+$7::interval)
            """, rights);
        foreach (var value in new object[] { name, kind, version, (int)flags, root ?? name, host ?? name + ".invalid", expiry })
            cmd.Parameters.AddWithValue(value);
        await cmd.ExecuteNonQueryAsync(Cancel);
    }

    private async Task<string> WithEvidence()
    {
        var db = await Published();
        await using var rights = await fixture.Connect(db, "test_rights");
        await Execute(rights, $"SELECT rights.bind_hardware('{JsonSerializer.Serialize(Unit)}',1,'v1')");
        foreach (string name in new[] { "a", "b", "c" })
        {
            await ChangeGrantAsync(rights, name, new(1, FieldAccess, Now.AddDays(1)), Cancel);
            await Permit(rights, name, Weight.Kind);
            await Permit(rights, name, Response.Kind);
        }
        return db;
    }

    private static async Task<VerifiedField[]> Fields(NpgsqlDataSource reader) =>
        [.. (await new PostgresCatalog(reader).ReadAsync(new([Unit.Id], null, Fields: true), Cancel)).Fields];

    [Theory]
    [InlineData("same-root")]
    [InlineData("same-document")]
    [InlineData("disagreement")]
    [InlineData("different-field")]
    public async Task EvidenceNeedsIndependentAgreement(string problem)
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        var first = Claim("a", Weight);
        Assert.Equal("recorded", await RecordFieldAsync(writer, first, Cancel));
        Assert.Empty(await Fields(reader));
        var other = Claim("b", Weight);
        switch (problem)
        {
            case "same-root":
                await Permit(rights, "b", Weight.Kind, 2, root: "a");
                other = other with { FieldVersion = 2 };
                break;
            case "same-document": other = other with { Digest = first.Digest }; break;
            case "disagreement": other = other with { Value = Weight with { Number = 30 } }; break;
            case "different-field": other = other with { Value = Response }; break;
        }
        Assert.Equal("recorded", await RecordFieldAsync(writer, other, Cancel));
        Assert.Empty(await Fields(reader));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("c", Weight), Cancel));
        if (problem == "disagreement")
        {
            Assert.Empty(await Fields(reader));
            Assert.Equal(true, await Scalar(rights, $"SELECT rights.decide_field('s12-pro','weight','b',1,'{other.Digest}',false)"));
        }
        var current = Assert.Single(await Fields(reader));
        Assert.Equal(Weight, current.Value);
        Assert.Contains(current.Proofs, p => p.Source == "c");
    }

    [Fact]
    public async Task OneReviewedDocumentShowsItsValueUntilAnotherSourceDisagrees()
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        static string Publish(FieldEvent entry) => $"SELECT rights.publish_field('{JsonSerializer.Serialize(entry)}')";
        // Only the rights desk may do it, and only for a source, a page and a hardware that it approved.
        await Denied("42501", () => Execute(writer, Publish(Claim("a", Weight))));
        foreach (var refused in new[] { Claim("d", Weight), Claim("a", Weight) with { FieldVersion = 2 }, Claim("a", Weight) with { Url = "https://b.invalid/product" },
            Claim("a", Weight) with { HardwareVersion = 2 }, Claim("a", Weight with { Number = 0 }), Claim("a", Weight) with { ObservedAt = DateTimeOffset.UtcNow.AddHours(1) } })
            await Denied("P1004", () => Execute(rights, Publish(refused)));
        Assert.Empty(await Fields(reader));

        // The place in the stream of the source comes from the database, so the desk names none.
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("a", Weight), Cancel));
        Assert.Empty(await Fields(reader));
        await Execute(rights, Publish(Claim("a", Weight with { Number = 26 }, 0)));
        var shown = Assert.Single(await Fields(reader));
        Assert.Equal((26m, "a"), (shown.Value.Number, Assert.Single(shown.Proofs).Source));
        Assert.Equal("gap", await RecordFieldAsync(writer, Claim("a", Weight, 4), Cancel));

        // Another value hides both until the desk decides. A copy of a reviewed document is a second proof only after its own review.
        var other = Claim("b", Weight with { Number = 30 });
        Assert.Equal("recorded", await RecordFieldAsync(writer, other, Cancel));
        Assert.Empty(await Fields(reader));
        Assert.Equal(true, await Scalar(rights, $"SELECT rights.decide_field('s12-pro','weight','b',1,'{other.Digest}',false)"));
        Assert.Equal(26m, Assert.Single(await Fields(reader)).Value.Number);
        await Permit(rights, "c", Weight.Kind, 2, root: "a");
        var copy = Claim("c", Weight with { Number = 26 }) with { FieldVersion = 2 };
        Assert.Equal("recorded", await RecordFieldAsync(writer, copy, Cancel));
        Assert.Equal("a", Assert.Single(Assert.Single(await Fields(reader)).Proofs).Source);
        Assert.Equal(true, await Scalar(rights, $"SELECT rights.decide_field('s12-pro','weight','c',1,'{copy.Digest}',true)"));
        Assert.Equal(["a", "c"], Assert.Single(await Fields(reader)).Proofs.Select(proof => proof.Source));

        // The next grant takes the value down, and the next document follows the last one.
        await Permit(rights, "a", Weight.Kind, 2);
        Assert.Equal("c", Assert.Single(Assert.Single(await Fields(reader)).Proofs).Source);
        await Execute(rights, Publish(Claim("a", Weight with { Number = 26 }) with { FieldVersion = 2 }));
        Assert.Equal(["a", "c"], Assert.Single(await Fields(reader)).Proofs.Select(proof => proof.Source));
        Assert.Equal("duplicate", await RecordFieldAsync(writer, Claim("a", Weight with { Number = 26 }, 3) with { FieldVersion = 2 }, Cancel));
    }

    [Fact]
    public async Task TheSameNumberInAnotherUnitIsAnotherSensitivity()
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        foreach (var name in new[] { "a", "b", "c" }) await Permit(rights, name, "sensitivity");
        static FieldValue Loud(string unit) => new("v1", "sensitivity", unit, 96);
        // A loudness for a milliwatt, for a volt and without a reference are three statements, so none of them confirms another.
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("a", Loud("dB/mW")), Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("b", Loud("dB/V")), Cancel));
        Assert.Empty(await Fields(reader));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("b", Loud("dB"), 2) with { Digest = new('d', 64) }, Cancel));
        Assert.Empty(await Fields(reader));
        await Execute(rights, $"SELECT rights.publish_field('{JsonSerializer.Serialize(Claim("c", Loud("dB")))}')");
        Assert.Empty(await Fields(reader));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("b", Loud("dB/mW"), 3) with { Digest = new('e', 64) }, Cancel));
        Assert.Empty(await Fields(reader));
        // The one who said something else takes it back, and the two of the same unit agree.
        await Permit(rights, "c", "sensitivity", 2);
        Assert.Equal(("dB/mW", 96m, 2), Assert.Single((await Fields(reader)).Select(field => (field.Value.Unit, field.Value.Number!.Value, field.Proofs.Length))));
    }

    [Fact]
    public async Task OnlyTheRightsDeskMayPublishAField()
    {
        await using var admin = await fixture.Connect(await fixture.CreateDatabase());
        Assert.Equal("catalog_migration,catalog_rights,test_rights", await Scalar(admin, """
            SELECT string_agg(rolname,',' ORDER BY rolname) FROM pg_roles
            WHERE rolname ~ '^(catalog|test)_' AND has_function_privilege(rolname,'rights.publish_field(jsonb)','EXECUTE')
            """));
        Assert.True((long)(await Scalar(admin, "SELECT count(*) FROM pg_roles WHERE rolname ~ '^(catalog|test)_'"))! > 15);
    }

    [Fact]
    public async Task TheProgramAndTheDatabaseTakeTheSameValues()
    {
        await using var admin = await fixture.Connect(await fixture.CreateDatabase());
        static FieldValue Number(string kind, string unit, decimal? number) => new("r1", kind, unit, number);
        static FieldValue Word(string kind, string unit, string? label) => new("r1", kind, unit, Label: label);
        var taken = new[] { Number("sensitivity", "dB", 96), Number("sensitivity", "dB", 300), Number("sensitivity", "dB/mW", 96), Number("sensitivity", "dB/V", 96), Number("driver-size", "mm", 0.1m), Number("driver-size", "mm", 200),
            Number("cable", "m", 1.25m), Number("cable", "m", 100), Number("battery", "h", 30), Number("battery", "h", 1000), Word("frequency-range", "Hz", "5-40000"), Word("frequency-range", "Hz", "0-1000"),
            Word("frequency-range", "Hz", "4.5-999999"), Word("frequency-range", "Hz", "999.99-1000"), Word("bluetooth", "version", "5.3"), Word("codecs", "category", "sbc"),
            Word("codecs", "category", "aac+aptx+aptx-adaptive+aptx-hd+lc3+sbc"), Word("codecs", "category", "aptx-ll+ldac"), Word("wireless", "category", "bluetooth"), Number("weight", "g", 250) };
        var refused = new[] { Number("sensitivity", "dB", 300.1m), Number("sensitivity", "dB", null), Number("sensitivity", "dB/K", 96), Number("driver-size", "mm", 200.1m), Number("driver-size", "cm", 4), Number("driver-size", "mm", 0),
            Number("cable", "m", 100.1m), Number("cable", "m", -1), Number("battery", "h", 1000.1m), Number("battery", "min", 30), Number("battery", "h", 30) with { Label = "30" }, Word("frequency-range", "kHz", "5-40000"),
            Word("frequency-range", "Hz", "5-999"), Word("frequency-range", "Hz", "1000-40000"), Word("frequency-range", "Hz", "05-40000"), Word("frequency-range", "Hz", "5"), Word("frequency-range", "Hz", "5-40000\n"),
            Word("frequency-range", "Hz", "5-40000") with { Number = 5 }, Word("frequency-range", "Hz", null), Word("bluetooth", "version", "5"), Word("bluetooth", "version", "0.3"), Word("bluetooth", "version", "5.33"),
            Word("bluetooth", "version", "5.3") with { Number = 5 }, Word("bluetooth", "category", "5.3"), Word("codecs", "category", "sbc+aac"), Word("codecs", "category", "aac+aac"), Word("codecs", "category", "mp3"), Word("codecs", "category", ""),
            Word("codecs", "category", null), Word("codecs", "category", "aac+aptx+aptx-adaptive+aptx-hd+aptx-ll+lc3+ldac"), Word("codecs", "version", "sbc"), Word("codecs", "category", "sbc") with { Number = 1 },
            Number("cable", "m", 1) with { Curve = Response.Curve }, Number("cable", "m", 1) with { Revision = "r 1" } };
        foreach (var (value, sound) in taken.Select(value => (value, true)).Concat(refused.Select(value => (value, false))))
        {
            // A name of a revision may hold a space in the program. Only the database refuses it.
            if (value.Revision == "r1") Assert.True(sound == value.Valid(), value.ToString());
            Assert.Equal((value, sound), (value, (bool)(await Scalar(admin, $"SELECT projection.valid_value('{JsonSerializer.Serialize(value).Replace("'", "''")}')"))!));
        }
    }

    [Fact]
    public async Task FieldWithdrawalCannotBeReplayedOrRebuilt()
    {
        var db = await WithEvidence();
        await using var admin = await fixture.Connect(db);
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var restricted = await reader.OpenConnectionAsync(Cancel);
        foreach (string sql in new[] { "SELECT body FROM projection.evidence", "SELECT * FROM rights.pending_field",
            "SELECT * FROM projection.verified_fields(ARRAY['s12-pro'],0)", "SELECT projection.record_field('{}')" })
            await Denied("42501", () => Execute(restricted, sql));
        var entry = Claim("a", Response);
        Assert.Equal("recorded", await RecordFieldAsync(writer, entry, Cancel));
        Assert.Equal("duplicate", await RecordFieldAsync(writer, entry, Cancel));
        Assert.Equal("gap", await RecordFieldAsync(writer, entry with { Sequence = 3 }, Cancel));
        Assert.Equal("conflict", await RecordFieldAsync(writer, entry with { Digest = new string('f',64) }, Cancel));
        Assert.Empty(await Fields(reader));
        Assert.Equal(false, await Scalar(rights, $"SELECT rights.decide_field('s12-pro','frequency-response','a',1,'bad',true)"));
        Assert.Equal(true, await Scalar(rights, $"SELECT rights.decide_field('s12-pro','frequency-response','a',1,'{entry.Digest}',true)"));
        Assert.Equal(0m, Assert.Single(await Fields(reader)).Value.Curve!.Points[0].Value);
        foreach (string name in new[] { "a", "b" })
            Assert.Equal("recorded", await RecordFieldAsync(writer, Claim(name, Weight), Cancel));

        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        const string path = "products/s12-pro";
        const string query = "?lang=en&market=DE&shipTo=TR&currency=EUR";
        async Task<JsonArray> Curves() =>
            (await client.GetFromJsonAsync<JsonNode>(path+"/measurements"+query, Cancel))!["data"]!.AsArray();
        Assert.Single(await Curves());
        var snapshot = await new PostgresCatalog(reader).ReadAsync(Cancel);
        await Permit(rights, "a", Response.Kind, 2, Usage.None);
        Assert.Empty(await Curves());
        Assert.Equal(Weight, Assert.Single(await Fields(reader)).Value);
        var item = (await client.GetFromJsonAsync<JsonNode>(path+query, Cancel))!["data"]!;
        Assert.Equal("weight", (string)Assert.Single(item["fields"]!.AsArray())!["value"]!["kind"]!);
        Assert.Equal("forbidden", await RecordFieldAsync(writer, entry, Cancel));
        await Denied("P1002", () => Execute(writer,
            $"SELECT projection.rebuild_fields({snapshot.RightsVersion},{snapshot.PublicationVersion})"));
        await Permit(rights, "a", Response.Kind, 3);
        Assert.Equal("forbidden", await RecordFieldAsync(writer, entry with { Sequence = 2 }, Cancel));
        var fresh = await new PostgresCatalog(reader).ReadAsync(Cancel);
        await Execute(admin,"DELETE FROM projection.evidence_head WHERE field='weight'");
        Assert.Empty(await Fields(reader));
        Assert.Equal(2L, await Scalar(writer,
            $"SELECT projection.rebuild_fields({fresh.RightsVersion},{fresh.PublicationVersion})"));
        Assert.Equal(Weight, Assert.Single(await Fields(reader)).Value);
        Assert.Empty(await Curves());
        await Execute(rights, $"SELECT rights.bind_hardware('{JsonSerializer.Serialize(Unit)}',2,'v2')");
        Assert.Empty(await Fields(reader));
        Assert.Equal("invalid", await RecordFieldAsync(writer, Claim("a", Weight, 2), Cancel));
        await app.StopAsync(Cancel);
    }

    [Fact]
    public async Task WithdrawnEvidenceLeavesOnlyItsSequence()
    {
        var db = await WithEvidence();
        await using var admin = await fixture.Connect(db);
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        var entry = Claim("a", Response);
        foreach (var e in new[] { entry, Claim("a", Weight), Claim("b", Weight), Claim("c", Weight) })
            Assert.Equal("recorded", await RecordFieldAsync(writer, e, Cancel));
        Assert.Equal(true, await Scalar(rights, $"SELECT rights.decide_field('s12-pro','frequency-response','a',1,'{entry.Digest}',true)"));
        await Permit(rights, "a", Response.Kind, 2, FieldAccess & ~Usage.Store);
        Assert.Equal(0L, await Scalar(admin,"SELECT count(*) FROM projection.evidence WHERE field='frequency-response'"));
        Assert.Equal(0L, await Scalar(admin,"SELECT count(*) FROM projection.review"));
        Assert.Equal(3L, await Scalar(admin,"SELECT count(*) FROM projection.evidence"));
        await Permit(rights, "a", Response.Kind, 3);
        Assert.Equal("older", await RecordFieldAsync(writer, entry with { FieldVersion = 3 }, Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, entry with { FieldVersion = 3, Sequence = 2 }, Cancel));
        await ChangeGrantAsync(rights, "a", new(2, FieldAccess & ~Usage.Store, Now.AddDays(1)), Cancel);
        Assert.Equal(0L, await Scalar(admin,"SELECT count(*) FROM projection.evidence WHERE source='a'"));
        await Execute(admin, "UPDATE rights.field_grant SET expires_at=clock_timestamp()-interval '1 minute' WHERE source='c'");
        using var expiry = new WorkerProcess("expire", fixture.Connection(db, "test_projection"), true);
        Assert.Equal("expired", await expiry.Output());
        await expiry.Completed();
        Assert.Equal(0L, await Scalar(writer,"SELECT projection.expire_fields()"));
        Assert.Equal("b", await Scalar(admin,"SELECT string_agg(source,',') FROM projection.evidence"));
        await Permit(rights, "c", Weight.Kind, 2);
        Assert.Equal("older", await RecordFieldAsync(writer, Claim("c", Weight) with { FieldVersion = 2 }, Cancel));
    }

    [Fact]
    public async Task EachFieldUseRequiresTwoExplicitGrants()
    {
        var db = await WithEvidence();
        await using var admin = await fixture.Connect(db);
        await using var rights = await fixture.Connect(db, "test_rights");
        var checkpoint = await Scalar(admin, "SELECT rights FROM projection.checkpoint");
        async Task Unchanged()
        {
            Assert.Equal(checkpoint, await Scalar(admin, "SELECT rights FROM projection.checkpoint"));
            Assert.Equal(true, await Scalar(admin, $"""
                SELECT source_version=1 AND version=1 AND allowed={(int)FieldAccess}
                FROM rights.active_field WHERE source='a' AND field='weight'
                """));
        }

        // Only photo originals can grant editing. A field cannot inherit or request it.
        await Denied("23514", () => ChangeGrantAsync(rights, "a",
            new(2, FieldAccess | Usage.EditMedia, Now.AddDays(1)), Cancel));
        await Unchanged();
        await Denied("23514", () => Permit(rights, "a", Weight.Kind, 2, FieldAccess | Usage.EditMedia));
        await Unchanged();

        var uses = Enum.GetValues<Usage>().Where(v => v is not (Usage.None or Usage.EditMedia)).ToArray();
        var all = uses.Aggregate(Usage.None, (mask, use) => mask | use);
        long rev = 1;
        foreach (var denied in uses)
        {
            foreach (var level in new[] { "source", "field", "neither" })
            {
                var sourceFlags = level == "source" ? all & ~denied : all;
                var fieldFlags = level == "field" ? all & ~denied : all;
                await ChangeGrantAsync(rights, "a", new(++rev, sourceFlags, Now.AddDays(1)), Cancel);
                await Execute(rights, $"""
                    SELECT rights.set_field('a','weight',{rev},{rev},{(int)fieldFlags},'a','a.invalid','test',now()+interval '1 hour')
                    """);
                var granted = await Scalar(admin, "SELECT allowed FROM rights.active_field WHERE source='a' AND field='weight'");
                Assert.Equal((int)(level == "neither" ? all : all & ~denied), granted);
            }
        }
    }

    [Fact]
    public async Task FiveProductsCompareOnlyMatchingMeasurementSetups()
    {
        var db = await WithEvidence();
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        var products = Seed.Variants.OrderByDescending(v => v == Unit).ToArray();
        async Task Curve(int index, string source, string rig)
        {
            var v = products[index];
            var item = Claim(source, Response with { Curve = Response.Curve! with { Rig = rig } }) with { Variant = v };
            Assert.Equal("recorded", await RecordFieldAsync(writer, item, Cancel));
            Assert.Equal(true, await Scalar(rights, $"SELECT rights.decide_field('{v.Id}','frequency-response','{source}',1,'{item.Digest}',true)"));
        }
        foreach (var v in products.Skip(1).Take(2))
            await Execute(rights, $"SELECT rights.bind_hardware('{JsonSerializer.Serialize(v)}',1,'v1')");
        await Curve(0, "a", "first");
        await Curve(0, "b", "second");
        await Curve(1, "a", "second");
        await Curve(2, "c", "third");
        Assert.Equal(2, (await Fields(reader)).Length);
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        var ids = products.Select(v => v.Id).ToArray();
        using var response = await client.PostAsJsonAsync("comparisons?lang=en&market=DE&shipTo=TR&currency=EUR", new { ids }, Cancel);
        response.EnsureSuccessStatusCode();
        var data = (await response.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["data"]!.AsArray();
        Assert.Equal(ids, data.Select(row => (string)row!["variant"]!["id"]!));
        var limits = data[1]!["fields"]![0]!["incompatibleWith"]!.AsArray();
        Assert.DoesNotContain(limits, x => (string)x!["variantId"]! == ids[0]);
        Assert.Contains(limits, x => (string)x!["variantId"]! == ids[2] && (string)x!["reason"]! == "rig");
        Assert.Equal(2, limits.Count(x => (string)x!["reason"]! == "missing"));
        await app.StopAsync(Cancel);
    }

    [Fact]
    public async Task InvalidEvidenceDoesNotAdvanceTheFieldSequence()
    {
        var db = await WithEvidence();
        await using var writer = await fixture.Connect(db, "test_projection");
        var entry = Claim("a", Weight);
        var timestamp = new DateTimeOffset((DateTime)(await Scalar(writer, "SELECT clock_timestamp()"))!);
        Assert.Equal("invalid", await RecordFieldAsync(writer, entry with { ObservedAt = timestamp.AddHours(1) }, Cancel));
        Assert.Equal("invalid", await RecordFieldAsync(writer, entry with { HardwareVersion = 2 }, Cancel));
        Assert.Equal("invalid", await RecordFieldAsync(writer, entry with { Digest = "bad" }, Cancel));
        Assert.Equal("invalid", await RecordFieldAsync(writer, entry with { Variant = Unit with { Model = "Other" } }, Cancel));
        foreach (var malformed in new[] {
            entry with { Value = Weight with { Number = -1 } },
            Claim("a", Response with { Curve = Response.Curve! with { Calibration = "" } }),
            Claim("a", Response with { Curve = Response.Curve! with { Points = [new(200, 1), new(20, 0)] } }) })
        {
            await using var cmd = new NpgsqlCommand("SELECT projection.record_field($1)",writer);
            cmd.Parameters.AddWithValue(NpgsqlTypes.NpgsqlDbType.Jsonb, JsonSerializer.Serialize(malformed));
            Assert.Equal("invalid", await cmd.ExecuteScalarAsync(Cancel));
        }
        Assert.Equal("recorded", await RecordFieldAsync(writer, entry with { ObservedAt = timestamp }, Cancel));
        Assert.Equal("older", await RecordFieldAsync(writer, entry with { Sequence = 2, ObservedAt = timestamp.AddSeconds(-1) }, Cancel));
    }

    [Fact]
    public async Task ExpiredOrUnlicensedEvidenceIsExcluded()
    {
        var db = await WithEvidence();
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await Permit(rights, "a", Weight.Kind, 2, Usage.Display);
        var entry = Claim("a", Weight) with { FieldVersion = 2 };
        Assert.Equal("forbidden", await RecordFieldAsync(writer, entry, Cancel));
        await Permit(rights, "a", Weight.Kind, 3, expiry: "-1 minute");
        Assert.Equal("forbidden", await RecordFieldAsync(writer, entry with { FieldVersion = 3 }, Cancel));
        await Permit(rights, "a", Weight.Kind, 4, Usage.Store | Usage.Read);
        Assert.Equal("recorded", await RecordFieldAsync(writer, entry with { FieldVersion = 4 }, Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("b", Weight), Cancel));
        Assert.Empty(await Fields(reader));
        Assert.Equal("forbidden", await RecordFieldAsync(writer,
            Claim("c", Weight) with { Url = "https://other.invalid/product" }, Cancel));
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("c", Weight), Cancel));
        Assert.Equal(Weight, Assert.Single(await Fields(reader)).Value);
        await ChangeGrantAsync(rights, "b", new(2, FieldAccess, Now.AddDays(1)), Cancel);
        Assert.Empty(await Fields(reader));
    }

    private static readonly FieldValue[] ConnectionSamples =
    [
        new("v1", "device-plug", "category", Label: "3.5mm+4.4mm"),
        new("v1", "headphone-plug", "category", Label: "dual-a2dc"),
        new("v1", "wireless", "category", Label: "bluetooth")
    ];

    private async Task AddConnections(string db)
    {
        var variant = Seed.Variants.Single(v => v.Id == "ananda-stealth");
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        // Two channels use the same document. Only the third provides independent confirmation.
        foreach (var source in new[] { "cable", "copy", "desk" })
        {
            await ChangeGrantAsync(rights, source, new(1, TextAccess, Now.AddDays(1)), Cancel);
            foreach (var value in ConnectionSamples)
            {
                if (source == "copy" && value.Kind != "device-plug") continue;
                await Permit(rights, source, value.Kind, flags: TextAccess);
                var entry = Claim(source, value) with { Variant = variant };
                Assert.Equal("recorded", await RecordFieldAsync(writer, entry, Cancel));
            }
        }
    }

    [Fact]
    public async Task CableProofFollowsThePublishedRevision()
    {
        const string id = "ananda-stealth";
        var db = await Published();
        await ConfigureReview(db);
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task Check(string[] list, string[] detail)
        {
            async Task<JsonNode> Data(string path, string query = "") => (await client.GetFromJsonAsync<JsonNode>(
                path + DestinationQuery + query, Cancel))!["data"]!;
            void Verify(JsonNode item, string[] expected)
            {
                Assert.Equal(id, (string?)item["variant"]!["id"]);
                var fields = item["fields"]!.AsArray();
                Assert.Equal(expected, fields.Select(f => (string)f!["value"]!["kind"]!).ToArray());
                foreach (var f in fields)
                {
                    var value = f!["value"]!;
                    Assert.Equal("v1", (string?)value["revision"]);
                    Assert.Equal(ConnectionSamples.Single(x => x.Kind == (string?)value["kind"]).Label, (string?)value["label"]);
                    string[] urls = (string?)value["kind"] == "device-plug"
                        ? ["https://cable.invalid/product", "https://copy.invalid/product", "https://desk.invalid/product"]
                        : ["https://cable.invalid/product", "https://desk.invalid/product"];
                    Assert.Equal(urls,
                        f["proofs"]!.AsArray().Select(p => (string)p!["url"]!).ToArray());
                }
            }
            Verify((await Data("products")).AsArray().Single(p => (string?)p!["variant"]!["id"] == id)!, list);
            Verify((await Data("search", "&q=ananda")).AsArray().Single()!, list);
            Verify(await Data("products/" + id), detail);
            using var response = await client.PostAsJsonAsync("comparisons" + DestinationQuery, new { ids = new[] { id, Unit.Id } }, Cancel);
            var items = (await response.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["data"]!.AsArray();
            Verify(items[0]!, detail);
            Assert.Empty(items[1]!["fields"]!.AsArray());
        }
        await Check([], []);
        await AddConnections(db);
        string[] all = ["device-plug", "headphone-plug", "wireless"];
        await Check(all, all);
        Assert.False((ConnectionSamples[0] with { Revision = "v 1" }).Valid());
        Assert.True((ConnectionSamples[0] with { Revision = "r1.a-b_2" }).Valid());
        var variant = Seed.Variants.Single(v => v.Id == id);
        foreach (var label in new[] { "", "3.5mm+3.5mm", "4.4mm+3.5mm", "3.5mm+", "bluetooth", "usb-c ", "3.5mm\n" })
        {
            var bad = Claim("desk", ConnectionSamples[0] with { Label = label }, 2) with { Variant = variant };
            Assert.Equal("invalid", await RecordFieldAsync(writer, bad, Cancel));
            await using var cmd = new NpgsqlCommand("SELECT projection.record_field($1::jsonb)", writer);
            cmd.Parameters.AddWithValue(JsonSerializer.Serialize(bad));
            Assert.Equal("invalid", await cmd.ExecuteScalarAsync(Cancel));
        }
        await Check(all, all);
        await Permit(rights, "desk", "wireless", 2, FieldAccess);
        string[] wired = ["device-plug", "headphone-plug"];
        await Check(wired, wired);
        var radio = Claim("desk", ConnectionSamples[2], 2) with { Variant = variant, FieldVersion = 2 };
        Assert.Equal("recorded", await RecordFieldAsync(writer, radio, Cancel));
        await Check(wired, all);
        await Permit(rights, "desk", "headphone-plug", 2, TextAccess, expiry: "-1 second");
        await Check(["device-plug"], ["device-plug", "wireless"]);
        await Execute(rights, $"SELECT rights.bind_hardware('{JsonSerializer.Serialize(variant)}',2,'v2')");
        await Check([], []);
        Assert.Equal("invalid", await RecordFieldAsync(writer, radio with { Sequence = 3 }, Cancel));
    }

    [Fact]
    public async Task ReviewQueuesUseOnlyTheReviewRole()
    {
        var db = await WithOpinions();
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var writer = await fixture.Connect(db, "test_projection");
        await using var reader = await fixture.Connect(db, "test_reader");
        await Execute(rights, $"SELECT rights.bind_hardware('{JsonSerializer.Serialize(Earbuds)}',1,'r1')");
        await Permit(rights, "a", DeviceField);
        Assert.Equal("recorded", await RecordFieldAsync(writer, Claim("a", Weight), Cancel));
        Assert.NotNull(await Opinion(writer, "board", 'a'));
        Assert.NotNull(await RecordCompatibilityAsync(writer, CheckDevice("a"), Cancel));

        await Execute(rights, "SET ROLE catalog_rights");
        Assert.Equal("catalog_rights", await Scalar(rights, "SELECT current_user::text"));
        foreach (var table in new[] { "source", "field_grant" })
        {
            await Denied("42501", () => Scalar(rights, $"SELECT * FROM rights.{table}"));
            foreach (var role in new[] { "catalog_rights", "catalog_reader" })
                Assert.Equal(false, await Scalar(rights,
                    $"SELECT has_any_column_privilege('{role}', 'rights.{table}', 'SELECT')"));
        }
        var queues = new[] { "pending_field", "pending_opinion", "compatibility_checks" };
        var results = new List<string>();
        foreach (var queue in queues)
        {
            var sql = $"SELECT count(*) FROM rights.{queue}";
            await Denied("42501", () => Scalar(reader, sql));
            try { results.Add($"{queue}={await Scalar(rights, sql)}"); }
            catch (PostgresException error) { results.Add($"{queue}={error.SqlState}:{error.MessageText}"); }
        }
        Assert.True(results.SequenceEqual(queues.Select(queue => $"{queue}=1")), string.Join(", ", results));
        Assert.Equal(false, await Scalar(rights,
            "SELECT has_function_privilege(current_user,'rights.displayable_connection(text,bigint,bigint,text)','EXECUTE')"));
        foreach (var helper in new[] { "has_text(text)", "displayable_connection(text,bigint,bigint,text)" })
            Assert.Equal(false, await Scalar(rights,
                $"SELECT has_function_privilege('catalog_reader','rights.{helper}','EXECUTE')"));
    }

    [Fact]
    public async Task LegacyBlankSourceCanBeWithdrawnButCannotSupplyFields()
    {
        var db = "sources_" + Guid.NewGuid().ToString("N");
        await using var bootstrap = await fixture.Connect("postgres");
        await Execute(bootstrap, $"CREATE DATABASE {db} TEMPLATE template0");
        await using var admin = await fixture.Connect(db);
        var assembly = typeof(LocalPostgres).Assembly;
        var migrations = assembly.GetManifestResourceNames()
            .Where(name => name.EndsWith(".sql")).Order(StringComparer.Ordinal).ToList();
        var cut = migrations.FindIndex(name => name.EndsWith("056_connection_rebuild.sql"));
        Assert.True(cut > 0 && migrations[cut - 1].EndsWith("055_connection_queue.sql"));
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
        await ChangeGrantAsync(rights, "demo", Original, Cancel);
        Assert.True(await PublishAsync(writer, Seed, Cancel));
        foreach (var name in new[] { "   ", "valid" })
        {
            await Execute(rights, $"""
                SELECT rights.change_grant('{name}',1,229,now()+interval '1 day');
                SELECT rights.set_field('{name}','wireless',1,1,192,'example','demo.example','catalog',now()+interval '1 day');
                """);
        }
        await using var feeds = new RefreshDb(fixture, db);
        await StartFeeds(feeds, FeedTime);
        await Execute(admin, """
            INSERT INTO projection.listing(source,grant_version,variant_id,destination,observed_at,history,body)
            SELECT '   ',grant_version,variant_id,destination,observed_at,history,
                jsonb_set(body,'{Source}','"   "') || jsonb_build_object('Quote',jsonb_set(body->'Quote','{Price}','1'))
            FROM projection.listing WHERE source='demo' AND variant_id='s12-pro';
            INSERT INTO ingestion.feed(source,grant_version,endpoint,root_key,evidence_ref,
                manufacturer,brand,market,ship_to,currency,checked_at,content_key)
            SELECT '   ',1,'https://old.invalid/feed','old','test',false,brand,market,ship_to,currency,checked_at,content_key
            FROM ingestion.feed WHERE source='shop';
            INSERT INTO projection.claim(source,id,variant,mpn,quote,product_url)
            SELECT '   ',id,variant,mpn,jsonb_set(quote,'{Price}','1'),product_url
            FROM projection.claim WHERE source='shop';
            """);
        const string cheap = """
            SELECT count(*) FROM projection.priced_quotes('{"Market":"DE","ShipTo":"FR","Currency":"EUR"}',1,NULL)
            WHERE source='   '
            """;
        Assert.Equal(2L, await Scalar(admin, cheap));
        await Execute(rights, """
            SELECT rights.change_grant('large',9007199254740992,192,now()+interval '1 day');
            SELECT rights.set_field('large','weight',9007199254740992,1,192,'example','demo.example','text',now()+interval '1 day');
            SELECT rights.set_field('valid','weight',1,9007199254740991,192,'example','demo.example','text',now()+interval '1 day');
            SELECT rights.set_field('valid','impedance',1,9007199254740992,192,'example','demo.example','text',now()+interval '1 day');
            SELECT rights.set_field('valid','driver',1,1,192,'example','demo.example',U&'\FEFF',now()+interval '1 day');
            """);
        const string metadata = "SELECT count(*) FROM rights.active_field WHERE source IN ('valid','large') AND field<>'wireless'";
        Assert.Equal(4L, await Scalar(admin, metadata));
        const string active = "SELECT count(*) FROM rights.active_field WHERE field='wireless'";
        Assert.Equal(2L,await Scalar(admin,active));
        foreach (var name in migrations.Skip(cut)) await Migrate(name);
        Assert.Equal(1L,await Scalar(admin,active));
        Assert.Equal("valid",await Scalar(admin,"SELECT source FROM rights.active_field WHERE field='wireless'"));
        await using var catalog = await fixture.Connect(db, "test_reader");
        var slice = JsonNode.Parse((string)(await Scalar(catalog, """
            SELECT read_model.slice(NULL,'{"Market":"DE","ShipTo":"FR","Currency":"EUR"}',false)::text
            """))!)!;
        // A missing grant also hides a quote in the HTTP layer. Check the reader boundary directly.
        var listings = slice["Listings"]!.AsArray();
        Assert.DoesNotContain(listings, item => string.IsNullOrWhiteSpace((string?)item!["Source"]));
        Assert.Contains(listings, item => (string?)item!["Source"] == "demo"
            && (string?)item["Quote"]!["VariantId"] == Unit.Id);
        Assert.Contains(listings, item => (string?)item!["Source"] == "shop"
            && (string?)item["Quote"]!["VariantId"] == FeedFixture.Id);
        await using var app = DemoServer.Create(0, TimeProvider.System, database: feeds.Reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task<JsonArray> Rows(string path) =>
            (await client.GetFromJsonAsync<JsonNode>(path, Cancel))!["data"]!.AsArray();
        var cards = await Rows("products" + DestinationQuery);
        JsonNode Card(string id) => cards.Single(row => (string?)row!["variant"]!["id"] == id)!;
        Assert.Equal("demo", (string?)Card(Unit.Id)["lowestOffer"]!["source"]);
        Assert.Equal("demo", (string?)Card("ananda-stealth")["lowestOffer"]!["source"]);
        var feed = Card(FeedFixture.Id);
        Assert.Equal("shop", (string?)feed["lowestOffer"]!["source"]);
        Assert.Equal(new[] { "maker", "shop" }, feed["identitySources"]!.AsArray().Select(s => (string?)s!["source"]));
        foreach (var id in new[] { Unit.Id, FeedFixture.Id })
        {
            var offer = Assert.Single(await Rows("products/" + id + "/offers" + DestinationQuery));
            Assert.Equal(id, (string?)offer!["quote"]!["variantId"]);
            Assert.Equal(id == Unit.Id ? "demo" : "shop", (string?)offer["source"]);
            Assert.Empty(await Rows("products/" + id + "/price-history" + DestinationQuery));
        }
        var sorted = await Rows("products" + DestinationQuery + "&sort=price-asc&limit=3");
        Assert.Equal(new[] { Unit.Id, "ananda-stealth", FeedFixture.Id },
            sorted.Select(item => (string?)item!["variant"]!["id"]));
        Assert.Equal(new decimal[] { 135, 515, 515 }, sorted.Select(item => (decimal)item!["lowestTotal"]!));
        Assert.Empty(await Rows("products" + DestinationQuery + "&maxTotal=100"));
        Assert.Equal(0L, await Scalar(admin, cheap));
        Assert.Equal(1L, await Scalar(admin, metadata));
        Assert.Equal("weight", await Scalar(admin,
            "SELECT field FROM rights.active_field WHERE source='valid' AND field<>'wireless'"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM projection.listing WHERE source='   '"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM projection.claim WHERE source='   '"));
        await using var collector = await fixture.Connect(db, "test_ingestion");
        var token = Guid.NewGuid();
        await Execute(admin, $"UPDATE ingestion.feed SET lease='{token}',lease_end=now()+interval '1 minute' WHERE source IN ('   ','shop')");
        var target = await Scalar(admin, "SELECT endpoint FROM ingestion.feed WHERE source='shop'");
        Assert.Equal(true, await Scalar(collector, $"SELECT ingestion.dispatch_allowed('shop','{token}','{target}')"));
        Assert.Equal(false, await Scalar(collector,
            $"SELECT ingestion.dispatch_allowed('   ','{token}','https://old.invalid/feed')"));
        Assert.Equal(true, await Scalar(collector, $"SELECT ingestion.feed_plan('   ','{token}','https://old.invalid/feed') IS NULL"));
        Assert.Equal("stale", await Scalar(collector,
            $"SELECT ingestion.complete('   ','{token}',1,'busy',0,NULL,NULL)"));
        var full = await feeds.Read();
        Assert.Contains(full.Listings, l => l.Source == "demo");
        Assert.Contains(full.Listings, l => l.Source == "shop");
        Assert.DoesNotContain(full.Listings, l => l.Source == "   ");
        Assert.False(full.Grants.ContainsKey("   "));
        await using var account = await fixture.Connect(db, "test_account");
        var selected = $"SELECT count(*) FROM read_model.variant_ids WHERE id='{FeedFixture.Id}'";
        Assert.Equal(1L, await Scalar(account, selected));
        Assert.Equal(1L, await Scalar(writer, "SELECT count(*) FROM projection.feed_health"));
        await Execute(rights, "SELECT rights.change_grant('shop',2,0,now()+interval '1 day')");
        // The maker and the old unlabeled store still agree. Only the maker is eligible.
        Assert.Equal(0L, await Scalar(account, selected));
        Assert.DoesNotContain((await feeds.Read()).Variants, v => v.Id == FeedFixture.Id);
        Assert.DoesNotContain(await Rows("products" + DestinationQuery), r => (string?)r!["variant"]!["id"] == FeedFixture.Id);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM projection.claim WHERE source='   '"));
        await app.StopAsync(Cancel);
        await Execute(rights,"SELECT rights.change_grant('   ',2,0,now()+interval '1 day')");
        Assert.Equal(0,await Scalar(admin,"SELECT allowed FROM rights.source WHERE source='   '"));
        Assert.Equal(1L,await Scalar(admin,active));
    }

    [Fact]
    public async Task ConnectionLicensesProtectOtherCards()
    {
        var db = await Published();
        await ConfigureReview(db);
        await AddConnections(db);
        await using var rights = await fixture.Connect(db, "test_rights");
        await using var admin = await fixture.Connect(db);
        await using var reader = NpgsqlDataSource.Create(fixture.Connection(db, "test_reader"));
        await using var app = DemoServer.Create(0, TimeProvider.System, database: reader);
        await app.StartAsync(Cancel);
        using var client = LoopbackClient.Create(new Uri(app.Urls.Single()));
        async Task Visible()
        {
            var page = await client.GetFromJsonAsync<JsonNode>("products" + DestinationQuery, Cancel);
            var entries = page!["data"]!.AsArray();
            Assert.Contains(entries, item => (string?)item!["variant"]!["id"] == Unit.Id);
            var row = entries.Single(item => (string?)item!["variant"]!["id"] == "ananda-stealth");
            Assert.Equal(3, row!["fields"]!.AsArray().Count);
        }
        await Visible();
        async Task Reject(string value, long number, long parent = 1)
        {
            await using var cmd = new NpgsqlCommand("""
                SELECT rights.set_field('desk','headphone-plug',$1,$2,$3,'desk','desk.invalid',$4,now()+interval '1 day')
                """, rights);
            foreach (var item in new object[] { parent, number, (int)TextAccess, value })
                cmd.Parameters.AddWithValue(item);
            var error = await Assert.ThrowsAsync<PostgresException>(() => cmd.ExecuteNonQueryAsync(Cancel));
            Assert.Equal("23514", error.SqlState);
        }
        foreach (var blank in new[] { " ", "\t\u00a0\u2003\ufeff" })
        {
            await using var invalid = new NpgsqlCommand("SELECT rights.change_grant($1,1,$2,now()+interval '1 day')",rights);
            invalid.Parameters.AddWithValue(blank);
            invalid.Parameters.AddWithValue((int)TextAccess);
            var rejected = await Assert.ThrowsAsync<PostgresException>(() => invalid.ExecuteNonQueryAsync(Cancel));
            Assert.Equal("23514",rejected.SqlState);
        }
        await Visible();
        await Reject(" ", 2);
        await Reject("\t\n\u00a0\u2003\ufeff", 2);
        await Reject("reference", 9007199254740992);
        await Visible();
        await Permit(rights, "desk", "wireless", 9007199254740991, TextAccess);
        await ChangeGrantAsync(rights, "desk", new(9007199254740992, TextAccess, Now.AddDays(1)), Cancel);
        await Reject("source", 3, 9007199254740992);
        foreach (var code in new[] { "mini-xlr", "mini-xlr-3", "dual-mini-xlr-4", "lemo", "dual-3.5mm-lock", "2pin-0.78mm", "2pin-0.78mm-recessed", "ath-im-2pin", "sennheiser-ie-pro", "sennheiser-ie40-pro", "sony-ex-screw", "dual-sennheiser-2pin", "odu", "dual-2.5mm-lock" })
        {
            var value = ConnectionSamples[1] with { Label = code };
            Assert.True(value.Valid(),code);
            Assert.False((value with { Kind = "device-plug" }).Valid(),code);
            Assert.Equal(true,await Scalar(admin,$"SELECT projection.valid_value('{JsonSerializer.Serialize(value)}')"));
            var wrong = value with { Kind = "device-plug" };
            Assert.Equal(false,await Scalar(admin,$"SELECT projection.valid_value('{JsonSerializer.Serialize(wrong)}')"));
        }
        var walkman = ConnectionSamples[0] with { Label = "walkman-5pole" };
        Assert.True(walkman.Valid());
        Assert.Equal(true,await Scalar(admin,$"SELECT projection.valid_value('{JsonSerializer.Serialize(walkman)}')"));

        await Permit(rights, "cable", "wireless", 9007199254740992, Usage.None);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM rights.active_field WHERE source='cable' AND field='wireless'"));
    }
}
