using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Xunit;
using static Catalog.Tests.DatabaseFixture;

namespace Catalog.Tests;

public sealed partial class CatalogTests
{
    private const string Comments = "comments/he1000se";
    private const string PrivateComments = "member-comments/he1000se";

    private static async Task<JsonNode> Discuss(HttpClient client, string path, string? csrf, object body,
        int code = 201)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(body) };
        if (csrf != null) request.Headers.Add("X-CSRF-Token", csrf);
        using var response = await client.SendAsync(request, Cancel);
        var bytes = await response.Content.ReadAsByteArrayAsync(Cancel);
        Assert.Equal(code, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(code >= 400 ? "application/problem+json" : "application/json",
            response.Content.Headers.ContentType?.MediaType);
        return JsonNode.Parse(bytes)!;
    }

    private static void AssertRemoved(JsonNode row, string id, int replies)
    {
        Assert.Equal(id, (string?)row["id"]);
        Assert.Null(row["text"]);
        Assert.Equal(0, (int)row["likes"]!);
        Assert.Equal(replies, (int)row["replies"]!);
    }

    [Fact]
    public async Task GuestsReadAnonymousThreadsAndMembersReplyAndLike()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var guest = await host.Client();
        using var a = await host.Client();
        using var b = await host.Client();
        var first = await SignIn(host, a, "101");
        var second = await SignIn(host, b, "102");
        var post = new { name = "Reader One", text = "Open sound" };
        await Discuss(guest, Comments, null, post, 401);
        await Discuss(a, Comments, null, post, 403);
        await Request(guest, HttpMethod.Get, PrivateComments, 401);
        await Discuss(a, "comments/absent", first.Token, post, 404);
        var id = (string)(await Discuss(a, Comments, first.Token, post))["id"]!;
        var reply = new { name = "Reader Two", text = "Comfort?", parent = id };
        await Discuss(b, "comments/s12-pro", second.Token, reply, 404);
        await Discuss(b, Comments, second.Token, post, 409);
        var child = (string)(await Discuss(b, Comments, second.Token, reply))["id"]!;
        await Discuss(a, Comments, first.Token, new { text = "Yes", parent = child });
        foreach (var key in new[] { id, child })
        {
            var path = Comments + "/" + key + "/like";
            await Request(guest, HttpMethod.Put, path, 401);
            await Request(a, HttpMethod.Put, path, 403);
            await Task.WhenAll(Request(a, HttpMethod.Put, path, 204, first.Token),
                Request(a, HttpMethod.Put, path, 204, first.Token));
            await Request(b, HttpMethod.Put, path, 204, second.Token);
            var suffix = key == id ? "" : "?parent=" + id;
            var page = (await Request(guest, HttpMethod.Get, Comments + suffix, 200))!;
            var row = Assert.Single(page["items"]!.AsArray())!.AsObject();
            Assert.Equal(["createdAt","id","likes","parent","replies","text"], row.Select(x => x.Key).Order().ToArray());
            Assert.Equal(key == id ? post.text : reply.text, (string?)row["text"]);
            Assert.Equal(2, (int)row["likes"]!);
            Assert.Equal(1, (int)row["replies"]!);
            Assert.DoesNotContain("Reader", page.ToJsonString());
            Assert.Equal(page.ToJsonString(), (await Request(a, HttpMethod.Get, Comments + suffix, 200))!.ToJsonString());
            var item = (await Request(a, HttpMethod.Get, PrivateComments + suffix, 200))!["items"]![0]!;
            Assert.Equal(key == id ? post.name : reply.name, (string?)item["name"]);
            Assert.True((bool)item["liked"]!);
            Assert.Equal(key == id, (bool)item["mine"]!);
            await Request(b, HttpMethod.Delete, path, 204, second.Token);
            await Request(b, HttpMethod.Delete, path, 204, second.Token);
            Assert.Equal(1,(int)(await Request(guest,HttpMethod.Get,Comments+suffix,200))!["items"]![0]!["likes"]!);
        }
        await Request(b, HttpMethod.Delete, Comments + "/" + id, 404, second.Token);
        var own = await Discuss(b, "export", second.Token, new { section = "comments" }, 200);
        Assert.Equal(child, (string?)Assert.Single(own["items"]!.AsArray())!["id"]);
        Assert.DoesNotContain(post.text, own.ToJsonString());
        var likes = await Discuss(a, "export", first.Token, new { section = "likes" }, 200);
        Assert.Equal(2, likes["items"]!.AsArray().Count);
        await Request(a, HttpMethod.Delete, "me", 204, first.Token);
        AssertRemoved(Assert.Single((await Request(guest, HttpMethod.Get, Comments, 200))!["items"]!.AsArray())!, id, 1);
        var survivor = Assert.Single((await Request(guest, HttpMethod.Get, Comments + "?parent=" + id, 200))!["items"]!.AsArray())!;
        Assert.Equal(child, (string?)survivor["id"]);
        Assert.Equal(id, (string?)survivor["parent"]);
        Assert.Equal(0, (int)survivor["likes"]!);
        Assert.Equal(0, (int)survivor["replies"]!);
        await Request(a, HttpMethod.Get, PrivateComments, 401);
    }

    [Fact]
    public async Task CommentsRespectPagesVisibilityAndAccountBoundaries()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var a = await host.Client();
        var auth = await SignIn(host, a, "103");
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "UPDATE accounts.member SET premium_until=now()+interval '1 hour'");
        await Discuss(a, Comments, auth.Token, new { text = " ", name = "Fixture" },422);
        await Discuss(a, Comments, auth.Token, new { text = "Fixture", name = "not@valid" },422);
        await Discuss(a, Comments, auth.Token, new { text = "Fixture", name = "Demo", author = "1" },422);
        for (int i = 0; i < 26; i++)
            await Discuss(a, Comments, auth.Token, new { text = "Product " + i, name = "Fixture" });
        var page = (await Request(a, HttpMethod.Get, PrivateComments, 200))!;
        Assert.Equal(25, page["items"]!.AsArray().Count);
        var cursor = (string)page["next"]!;
        var more = (await Request(a, HttpMethod.Get, Comments + "?after=" + cursor, 200))!;
        Assert.Equal("Product 0", (string?)Assert.Single(more["items"]!.AsArray())!["text"]);
        await Request(a, HttpMethod.Delete, Comments + "/" + cursor, 204, auth.Token);
        await Request(a, HttpMethod.Get, Comments + "?after=" + cursor, 409);
        await Execute(admin,"UPDATE accounts.session SET issued_at=now()-interval '6 minutes'");
        await Discuss(a, "export", auth.Token, new { section = "comments" }, 403);
        await Request(a, HttpMethod.Post, "logout", 204, auth.Token);
        await Request(a, HttpMethod.Get, PrivateComments, 401);
        var publicPage = await Request(a, HttpMethod.Get, Comments, 200);
        Assert.DoesNotContain("Fixture",publicPage!.ToJsonString());
    }

    [Fact]
    public async Task ExpiredDiscussionSessionCannotFinishABlockedReply()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var client = await host.Client();
        var auth = await SignIn(host, client, "104");
        var id = (string)(await Discuss(client, Comments, auth.Token, new { name = "Wait", text = "Root" }))["id"]!;
        await using var monitor = await fixture.Connect(db);
        await using var locker = await fixture.Connect(db);
        await using var tx = await locker.BeginTransactionAsync(Cancel);
        Assert.NotNull(await Scalar(locker,"SELECT id FROM accounts.comment FOR UPDATE"));
        var reply = Discuss(client, Comments, auth.Token, new { parent = id, text = "Late" }, 401);
        await AwaitSessionWaiters(monitor, locker, 1);
        await Execute(monitor, "UPDATE accounts.session SET issued_at=now()-interval '3 hours',expires_at=now()-interval '1 hour'");
        await tx.CommitAsync(Cancel);
        await reply;
        Assert.Equal(1L, await Scalar(monitor, "SELECT count(*) FROM accounts.comment"));
    }

    [Fact]
    public async Task RepeatedRepliesAndADeletedParentLeaveOneVisibleReply()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var guest = await host.Client();
        using var a = await host.Client();
        using var b = await host.Client();
        var first = await SignIn(host, a, "401");
        var second = await SignIn(host, b, "402");

        async Task<int> Reply(string parent, string text)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, Comments)
                { Content = JsonContent.Create(new { name = "Reader Two", text, parent }) };
            request.Headers.Add("X-CSRF-Token", second.Token);
            using var response = await b.SendAsync(request, Cancel);
            return (int)response.StatusCode;
        }

        // A double press sends the same reply twice at once.
        var root = (string)(await Discuss(a, Comments, first.Token, new { name = "Reader One", text = "Root" }))["id"]!;
        Assert.Equal([201, 429], (await Task.WhenAll(Reply(root, "Same words"), Reply(root, "Same words"))).Order());
        Assert.Single((await Request(guest, HttpMethod.Get, Comments + "?parent=" + root, 200))!["items"]!.AsArray());

        // The reply stays where it was and nothing can be attached to the deleted comment.
        await Request(b, HttpMethod.Put, Comments + "/" + root + "/like", 204, second.Token);
        await Request(b, HttpMethod.Put, Comments + "/" + root + "/report", 204, second.Token);
        await Request(a, HttpMethod.Delete, Comments + "/" + root, 204, first.Token);
        await Request(a, HttpMethod.Delete, Comments + "/" + root, 404, first.Token);
        Assert.Equal(404, await Reply(root, "Late"));
        foreach (var action in new[] { "/like", "/report" })
            await Request(b, HttpMethod.Put, Comments + "/" + root + action, 404, second.Token);
        var page = (await Request(guest, HttpMethod.Get, Comments, 200))!;
        AssertRemoved(Assert.Single(page["items"]!.AsArray())!, root, 1);
        var survivor = Assert.Single((await Request(guest, HttpMethod.Get, Comments + "?parent=" + root, 200))!["items"]!.AsArray())!;
        Assert.Equal("Same words", (string?)survivor["text"]);
        Assert.Equal(root, (string?)survivor["parent"]);

        // Neither the words nor the name remain in any answer or table.
        var row = Assert.Single((await Request(a, HttpMethod.Get, PrivateComments, 200))!["items"]!.AsArray())!;
        AssertRemoved(row, root, 1);
        Assert.Null(row["name"]);
        Assert.False((bool)row["mine"]!);
        Assert.False((bool)row["liked"]!);
        Assert.Empty((await Discuss(a, "export", first.Token, new { section = "comments" }, 200))["items"]!.AsArray());
        Assert.Empty((await Discuss(b, "export", second.Token, new { section = "likes" }, 200))["items"]!.AsArray());
        await using var admin = await fixture.Connect(db);
        Assert.Equal(1L, await Scalar(admin, $"SELECT count(*) FROM accounts.comment WHERE id='{root}' AND body IS NULL AND author IS NULL"));
        Assert.Equal(0L, await Scalar(admin, "SELECT (SELECT count(*) FROM accounts.comment_like)+(SELECT count(*) FROM accounts.comment_report)"));

        // Whichever request wins, a stored reply stays under its own parent.
        var answers = new List<int>();
        for (int i = 0; i < 8; i++)
        {
            var parent = (string)(await Discuss(a, Comments, first.Token, new { text = "Race " + i }))["id"]!;
            var reply = Reply(parent, "Answer " + i);
            // The first reply is stored before the deletion starts, so at least one place always has to remain.
            if (i == 0) await reply;
            await Task.WhenAll(reply, Request(a, HttpMethod.Delete, Comments + "/" + parent, 204, first.Token));
            Assert.Contains(await reply, new[] { 201, 404 });
            answers.Add(await reply);
            await Request(guest, HttpMethod.Get, Comments + "?parent=" + parent, await reply == 201 ? 200 : 404);
        }
        Assert.Equal(201, answers[0]);
        var places = (await Request(guest, HttpMethod.Get, Comments, 200))!["items"]!.AsArray();
        Assert.Equal(answers.Count(code => code == 201) + 1, places.Count);
        Assert.All(places, item => AssertRemoved(item!, (string)item!["id"]!, 1));
        Assert.Equal(places.Count * 2L, await Scalar(admin, "SELECT count(*) FROM accounts.comment"));
    }

    [Fact]
    public async Task AnEmptyPlaceLeavesWithItsLastVisibleReply()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var guest = await host.Client();
        using var a = await host.Client();
        using var b = await host.Client();
        var first = await SignIn(host, a, "501");
        var second = await SignIn(host, b, "502");
        await using var admin = await fixture.Connect(db);
        async Task<string> Post(HttpClient client, string token, object body) =>
            (string)(await Discuss(client, Comments, token, body))["id"]!;
        Task<string> One(string text, string? parent = null) => Post(a, first.Token, new { name = "Reader One", text, parent });
        Task<string> Two(string text, string? parent = null) => Post(b, second.Token, new { name = "Reader Two", text, parent });
        Task Drop(HttpClient client, string token, string id) => Request(client, HttpMethod.Delete, Comments + "/" + id, 204, token);
        Task<object?> Stored() => Scalar(admin, "SELECT count(*) FROM accounts.comment");

        // The middle of a chain goes first, then the top. Both places leave with the last reply.
        var top = await One("Top");
        var middle = await One("Middle", top);
        var last = await Two("Last", middle);
        await Drop(a, first.Token, middle);
        Assert.Equal("Top", (string?)(await Request(guest, HttpMethod.Get, Comments, 200))!["items"]![0]!["text"]);
        AssertRemoved((await Request(guest, HttpMethod.Get, Comments + "?parent=" + top, 200))!["items"]![0]!, middle, 1);
        await Drop(a, first.Token, top);
        Assert.Equal(3L, await Stored());
        await Drop(b, second.Token, last);
        Assert.Equal(0L, await Stored());

        // A comment that still has its text never leaves with a reply.
        var kept = await One("Kept");
        await Drop(b, second.Token, await Two("Short answer", kept));
        Assert.Equal("Kept", (string?)Assert.Single((await Request(guest, HttpMethod.Get, Comments, 200))!["items"]!.AsArray())!["text"]);
        await Drop(a, first.Token, kept);

        // Two last replies leave at once. One of them has to see the other go.
        for (int i = 0; i < 6; i++)
        {
            var place = await One("Pair " + i);
            var left = await One("Left " + i, place);
            var right = await Two("Right " + i, place);
            await Drop(a, first.Token, place);
            await Task.WhenAll(Drop(a, first.Token, left), Drop(b, second.Token, right));
            Assert.Equal(0L, await Stored());
        }

        // The comment itself leaves while its last reply does. The reply waits, then takes the empty place along.
        var parent = await One("Parent");
        last = await Two("Last answer", parent);
        await using (var other = await fixture.Connect(db))
        {
            await using var step = await other.BeginTransactionAsync(Cancel);
            await Execute(other, $"DELETE FROM accounts.comment WHERE id='{parent}'");
            var drop = Drop(b, second.Token, last);
            while (!(bool)(await Scalar(admin, "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock')"))!)
            {
                Assert.False(drop.IsCompleted);
                await Task.Delay(20, Cancel);
            }
            await step.CommitAsync(Cancel);
            await drop;
        }
        Assert.Equal(0L, await Stored());

        // A hidden reply holds no place, so its deletion never waits for the comment above it.
        parent = await One("Busy");
        last = await Two("Hidden answer", parent);
        await Execute(admin, $"UPDATE accounts.comment SET hidden=true WHERE id='{last}'");
        await using (var other = await fixture.Connect(db))
        {
            await using var step = await other.BeginTransactionAsync(Cancel);
            await Execute(other, $"SELECT FROM accounts.comment WHERE id='{parent}' FOR UPDATE");
            await Execute(admin, $"SET lock_timeout='2s'; DELETE FROM accounts.comment WHERE id='{last}'; RESET lock_timeout");
        }
        await Drop(a, first.Token, parent);
        Assert.Equal(0L, await Stored());

        // A very long chain must not exhaust the stack of the last deletion.
        top = await One("Long");
        await Execute(admin, $$"""
            DO $$
            DECLARE above uuid:='{{top}}'; writer uuid; step uuid;
            BEGIN
                SELECT member_id INTO writer FROM accounts.pen_name WHERE label='Reader One';
                FOR i IN 1..3000 LOOP
                    INSERT INTO accounts.comment(variant,author,parent,body)
                        VALUES('he1000se',writer,above,'Step '||i) RETURNING id INTO step;
                    above:=step;
                END LOOP;
            END $$
            """);
        last = await Two("End", (string)(await Scalar(admin, "SELECT id::text FROM accounts.comment ORDER BY id DESC LIMIT 1"))!);
        await Request(a, HttpMethod.Delete, "me", 204, first.Token);
        Assert.Equal(3002L, await Stored());
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.comment WHERE body IS NOT NULL"));
        await Drop(b, second.Token, last);
        Assert.Equal(0L, await Stored());
    }

    [Fact]
    public async Task ModeratorsRemoveTextButKeepTheRepliesInPlace()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var a = await host.Client();
        using var b = await host.Client();
        var one = await SignIn(host, a, "601");
        var two = await SignIn(host, b, "602");
        var id = (string)(await Discuss(a, Comments, one.Token, new { name = "Hidden name", text = "Hidden words" }))["id"]!;
        var child = (string)(await Discuss(b, Comments, two.Token, new { name = "Reader B", text = "An answer", parent = id }))["id"]!;
        await Request(b, HttpMethod.Put, Comments + "/" + id + "/report", 204, two.Token);
        await Request(b, HttpMethod.Put, Comments + "/" + id + "/like", 204, two.Token);
        await using var admin = await fixture.Connect(db);
        async Task<object?> Resolve(string target)
        {
            await Execute(admin, "SET ROLE catalog_moderation");
            try { return await Scalar(admin, $"SELECT accounts.resolve_report('{target}',true)"); }
            finally { await Execute(admin, "RESET ROLE"); }
        }
        Assert.Equal(true, await Resolve(id));
        foreach (var path in new[] { Comments, PrivateComments })
        {
            var page = (await Request(b, HttpMethod.Get, path, 200))!;
            AssertRemoved(Assert.Single(page["items"]!.AsArray())!, id, 1);
            Assert.DoesNotContain("Hidden", page.ToJsonString());
            var answer = Assert.Single((await Request(b, HttpMethod.Get, path + "?parent=" + id, 200))!["items"]!.AsArray())!;
            Assert.Equal(id, (string?)answer["parent"]);
        }
        Assert.Empty((await Discuss(a, "export", one.Token, new { section = "comments" }, 200))["items"]!.AsArray());
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.comment WHERE body IS NOT NULL"));
        Assert.Equal(false, await Resolve(id));

        // Hiding the only answer leaves nothing to keep the empty place for.
        await Request(a, HttpMethod.Put, Comments + "/" + child + "/report", 204, one.Token);
        Assert.Equal(true, await Resolve(child));
        Assert.Empty((await Request(b, HttpMethod.Get, Comments, 200))!["items"]!.AsArray());
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.comment WHERE body IS NULL"));
    }

    [Fact]
    public async Task EarlierCommentsKeepTheirPlaceAfterTheUpgrade()
    {
        var db = "comments_" + Guid.NewGuid().ToString("N");
        await using var bootstrap = await fixture.Connect("postgres");
        await Execute(bootstrap, $"CREATE DATABASE {db} TEMPLATE template0");
        await using var admin = await fixture.Connect(db);
        var assembly = typeof(LocalPostgres).Assembly;
        var migrations = assembly.GetManifestResourceNames().Where(name => name.EndsWith(".sql")).Order(StringComparer.Ordinal).ToList();
        var cut = migrations.FindIndex(name => name.EndsWith("064_removed_comments.sql"));
        Assert.True(cut > 0 && migrations[cut - 1].EndsWith("063_field_recovery.sql"));
        async Task Migrate(string name)
        {
            using var input = new StreamReader(assembly.GetManifestResourceStream(name)!);
            // Cluster roles are shared with the test template.
            await Execute(admin, string.Join('\n', (await input.ReadToEndAsync(Cancel)).Split('\n')
                .Where(line => !line.StartsWith("CREATE ROLE ", StringComparison.Ordinal))));
        }
        foreach (var name in migrations.Take(cut)) await Migrate(name);
        await Execute(admin, """
            INSERT INTO accounts.member(id,google_key) VALUES
                ('00000000-0000-7000-8000-000000000001',decode(repeat('01',32),'hex')),
                ('00000000-0000-7000-8000-000000000002',decode(repeat('02',32),'hex'));
            INSERT INTO accounts.pen_name VALUES
                ('00000000-0000-7000-8000-000000000001','Early One'),('00000000-0000-7000-8000-000000000002','Early Two');
            INSERT INTO accounts.comment(id,variant,author,parent,body,hidden) VALUES
                ('00000000-0000-7000-8000-0000000000a1','he1000se','00000000-0000-7000-8000-000000000001',NULL,'Old root',false),
                ('00000000-0000-7000-8000-0000000000a2','he1000se','00000000-0000-7000-8000-000000000002','00000000-0000-7000-8000-0000000000a1','Old answer',false),
                ('00000000-0000-7000-8000-0000000000a3','he1000se','00000000-0000-7000-8000-000000000001','00000000-0000-7000-8000-0000000000a1','Old hidden answer',true);
            INSERT INTO accounts.comment_like(target,voter) VALUES
                ('00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-000000000002');
            """);
        const string content = "SELECT jsonb_agg(to_jsonb(c) ORDER BY id)::text||(SELECT count(*) FROM accounts.comment_like) FROM accounts.comment c";
        var before = await Scalar(admin, content);
        Assert.Contains("Old hidden answer", (string)before!);
        await Migrate(migrations[cut]);
        Assert.Equal(before, await Scalar(admin, content));

        const string places = "SELECT coalesce(string_agg(right(id::text,2)||':'||coalesce(right(parent::text,2),'-')||':'||coalesce(body,'removed'),' ' ORDER BY id),'none') FROM accounts.comment";
        await Execute(admin, "DELETE FROM accounts.member WHERE id='00000000-0000-7000-8000-000000000001'");
        Assert.Equal("a1:-:removed a2:a1:Old answer", await Scalar(admin, places));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.comment_like"));
        await Execute(admin, "DELETE FROM accounts.member WHERE id='00000000-0000-7000-8000-000000000002'");
        Assert.Equal("none", await Scalar(admin, places));
    }

    [Fact]
    public async Task MembersCanReportOnceAndModeratorsCanHideReportedText()
    {
        var db = await Published();
        await using var host = new AccountHost(fixture.Connection(db, "test_account"));
        using var a = await host.Client();
        using var b = await host.Client();
        var one = await SignIn(host, a, "301");
        var two = await SignIn(host, b, "302");
        var post = new { name = "Reader A", text = "Sample" };
        var id = (string)(await Discuss(a, Comments, one.Token, post))["id"]!;
        var path = Comments + "/" + id + "/report";
        await Discuss(a, Comments, one.Token, post, 429);
        await Request(a, HttpMethod.Put, path, 422, one.Token);
        await Request(b, HttpMethod.Put, path, 403);
        await Request(b, HttpMethod.Put, path, 204, two.Token);
        await Request(b, HttpMethod.Put, path, 204, two.Token);
        var member = await Request(b, HttpMethod.Get, PrivateComments, 200);
        Assert.InRange((int)member!["remainingMs"]!, 1, 60000);
        Assert.Single(member["items"]!.AsArray());
        await using var restricted = await fixture.Connect(db, "test_account");
        await Denied("42501", () => Execute(restricted, $"SELECT accounts.resolve_report('{id}',true)"));
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "SET ROLE catalog_moderation");
        Assert.Equal(1L, await Scalar(admin, "SELECT reports FROM accounts.reported_comments"));
        Assert.Equal(true, await Scalar(admin, $"SELECT accounts.resolve_report('{id}',true)"));
        Assert.Empty((await Request(b, HttpMethod.Get, Comments, 200))!["items"]!.AsArray());
        await Request(b, HttpMethod.Put, path, 404, two.Token);
    }
}
