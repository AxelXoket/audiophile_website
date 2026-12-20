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
        var survivor = Assert.Single((await Request(guest, HttpMethod.Get, Comments, 200))!["items"]!.AsArray())!;
        Assert.Equal(child, (string?)survivor["id"]);
        Assert.Null(survivor["parent"]);
        Assert.Equal(0, (int)survivor["likes"]!);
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
