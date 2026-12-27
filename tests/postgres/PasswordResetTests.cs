using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Microsoft.AspNetCore.Builder;
using Npgsql;
using Xunit;
using static Catalog.Tests.DatabaseFixture;

namespace Catalog.Tests;

// Password reset and a new registration code. Mail and the challenge are the local stand-ins of AccessTests.
public sealed partial class CatalogTests
{
    private const string Listener = "listener@example.invalid";
    private const string Next = "Another synthetic phrase 58!";
    private static readonly object Other =
        new { username = "other", email = "other@example.invalid", password = Pass, confirmation = Pass, adult = true };

    // One account service with its local stand-ins, and a privileged connection to its database.
    private sealed record Stage(string Db, LocalAccess Provider, AccountHost Host, NpgsqlConnection Admin) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            await Admin.DisposeAsync();
            await Host.DisposeAsync();
            Provider.Dispose();
        }
    }

    private async Task<Stage> Opened(bool edge = false, Action<WebApplication>? routes = null, bool risk = false)
    {
        var db = await Published();
        var provider = new LocalAccess { Edge = edge, Risk = risk };
        return new(db, provider, new AccountHost(fixture.Connection(db, "test_account"), 3, provider.Configure, routes: routes),
            await fixture.Connect(db));
    }

    // A browser without a session. A named network stands for a visitor behind the trusted edge.
    private static async Task<HttpClient> Guest(AccountHost host, string? network = null, int patience = 5)
    {
        var client = await host.Client();
        client.Timeout = TimeSpan.FromSeconds(patience);
        if (network != null)
        {
            client.DefaultRequestHeaders.Add(WebGateway.AddressHeader, network);
            client.DefaultRequestHeaders.Add("X-Network-Risk", "clear");
        }
        await RefreshToken(client);
        return client;
    }

    // A browser that sends a copy of an old cookie beside a token of its own.
    private static async Task<HttpClient> Copy(AccountHost host, string cookie)
    {
        using var probe = await host.Client();
        using var page = await probe.GetAsync("/auth/session", Cancel);
        var client = await host.Client();
        client.DefaultRequestHeaders.Add("Cookie", Assert.Single(page.Headers.GetValues("Set-Cookie")).Split(';')[0] + "; " + cookie);
        client.DefaultRequestHeaders.Add("X-CSRF-Token", (string)(await page.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["csrfToken"]!);
        return client;
    }

    private static Task<HttpResponseMessage> Enter(HttpClient client, int status, string password = Pass,
        string identifier = "listener") => Post(client, "/auth/login", new { identifier, password }, status);

    private static Task<HttpResponseMessage> Forgot(HttpClient client, int status, string email = Listener,
        string? captcha = null, string language = "en") =>
        Post(client, "/auth/password/forgot", new { email, language, captcha }, status);

    private static Task<HttpResponseMessage> ChangePassword(HttpClient client, int status, string code,
        string password = Next, string? confirmation = null) =>
        Post(client, "/auth/password/reset", new { code, password, confirmation = confirmation ?? password }, status);

    private static async Task<HttpResponseMessage> Resend(HttpClient client, int status)
    {
        var response = await client.PostAsync("/auth/register/resend", null, Cancel);
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        return response;
    }

    private static void Later(LocalAccess provider, int seconds = 60) =>
        provider.Clock.Now = provider.Clock.Now.AddSeconds(seconds);

    // The code of a new message, asked for a minute after the last one.
    private static async Task<string> NextCode(LocalAccess provider, HttpClient client)
    {
        Later(provider);
        using (await Resend(client, 202)) { }
        return await provider.ReadCode();
    }

    // A code that differs from the right one in its first character.
    private static string Wrong(string code) => (code[0] == '2' ? '3' : '2') + code[1..];

    private static string To(JsonNode mail) => (string)mail["to"]![0]!;

    // The reason that an answer names.
    private static async Task<string?> Said(HttpResponseMessage response) =>
        (string?)(await response.Content.ReadFromJsonAsync<JsonNode>(Cancel))!["code"];

    // What the headers of an answer show: every value but the date, and how many cookies it sets.
    private static string Fixed(HttpResponseMessage response) =>
        string.Join(',', response.Headers.Where(header => header.Key is not ("Date" or "Set-Cookie"))
            .Select(header => header.Key + "=" + string.Join("|", header.Value)).Order()) +
        " " + (response.Headers.TryGetValues("Set-Cookie", out var cookies) ? cookies.Count() : 0);

    // Starts every count again and keeps the minute between two messages of an address.
    private static Task Quiet(NpgsqlConnection admin) =>
        Execute(admin, "UPDATE accounts.throttle SET expires_at=now() WHERE hits>0");

    // The only row of a table has more than a minute less than `minutes` left, and no more than `minutes`.
    private static async Task Lives(NpgsqlConnection admin, string table, string column, int minutes) =>
        Assert.Equal(true, await Scalar(admin, $"SELECT {column}-statement_timestamp() BETWEEN " +
            $"interval '{minutes - 1} minutes' AND interval '{minutes} minutes' FROM accounts.{table}"));

    // A reset code of a known value, planted for the only member or for nobody, and what the database answers to it.
    private static Task Plant(NpgsqlConnection admin, bool member = true) => Execute(admin,
        "INSERT INTO accounts.reset SELECT sha256('ticket')," + (member ? "(SELECT id FROM accounts.member)" : "NULL") +
        ",sha256('code'),0,now()+interval '5 minutes'");

    private static Task<object?> Redeem(NpgsqlConnection account, string values = "'replaced',sha256('u'),sha256('e')",
        string code = "code") =>
        Scalar(account, $"SELECT accounts.reset_password(sha256('ticket'),sha256('{code}'),{values})");

    [Fact]
    public async Task AResetRequestSaysThatAnAddressHasNoAccount()
    {
        await using var stage = await Opened();
        var (db, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        // A Google account keeps no address, so its address is as unknown as any other.
        using var google = await host.Client();
        await SignIn(host, google, "961");
        Later(provider);
        foreach (var email in new[] { "nobody@example.invalid", "google@example.invalid" })
        {
            using var guest = await Guest(host);
            using var answer = await Forgot(guest, 404, email);
            Assert.Equal("account_not_found", await Said(answer));
            Assert.False(answer.Headers.Contains("Set-Cookie"));
        }
        // Nothing is kept for them and nobody was mailed.
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.reset"));
        Assert.Single(provider.Mails);
        await Quiet(admin);
        using var holder = await Guest(host);
        using var sent = await Forgot(holder, 202);
        // The receipt is kept from scripts and from other sites, and is sent over HTTPS alone.
        var terms = Assert.Single(sent.Headers.GetValues("Set-Cookie"), value => value.StartsWith("__Host-reset="));
        foreach (var term in new[] { "; max-age=600;", "; secure", "; samesite=strict", "; httponly" }) Assert.Contains(term, terms);
        await provider.ReadCode();
        Assert.Equal(new[] { Listener, Listener }, provider.Mails.Select(To));
        // Even the right code changes nothing on a row whose member is gone.
        await using var account = await fixture.Connect(db, "test_account");
        await Plant(admin, member: false);
        Assert.Equal("invalid", await Redeem(account));
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset WHERE ticket=sha256('ticket')"));
    }

    [Theory]
    [InlineData("second.listener", Listener, "email_taken")]
    [InlineData("listener", "other@example.invalid", "username_taken")]
    [InlineData("Listener", Listener, "email_taken")]
    public async Task APendingRegistrationIsToldWhatSomebodyElseConfirmed(string username, string email, string said)
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        var start = provider.Clock.Now;
        using var none = await Guest(host);
        using (var missing = await Resend(none, 401)) Assert.False(missing.Headers.Contains("Set-Cookie"));
        using var late = await Guest(host);
        using var sent = await Post(late, "/auth/register",
            new { username, email, password = Next, confirmation = Next, adult = true }, 202);
        var code = await provider.ReadCode();
        Later(provider);
        using var first = await Guest(host);
        await Signup(first, provider);
        // Neither the right code nor a new one helps. Both answers name the reason and take the receipt back.
        async Task Refused(Task<HttpResponseMessage> asked)
        {
            using var refused = await asked;
            Assert.Equal(said, await Said(refused));
            Assert.StartsWith("__Host-registration=;", Assert.Single(refused.Headers.GetValues("Set-Cookie")));
        }
        await Refused(Post(late, "/auth/verify-email", new { code }, 409));
        using (await Resend(late, 401)) { }
        // A copy of the receipt counts for its thirty minutes and no longer.
        await Quiet(admin);
        foreach (var (seconds, status) in new[] { (120, 409), (1799, 409), (1800, 401) })
        {
            provider.Clock.Now = start.AddSeconds(seconds);
            using var copy = await Copy(host, Receipt(sent));
            if (status == 409) await Refused(Resend(copy, 409));
            else using (await Resend(copy, 401)) { }
        }
        Assert.Equal(2, provider.Mails.Count);
    }

    [Fact]
    public async Task ANewCodeReplacesTheOldOneAndKeepsTheThirtyMinutes()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        using var client = await Guest(host);
        using (var sent = await Post(client, "/auth/register", RegistrationBody(), 202))
            Assert.Contains(sent.Headers.GetValues("Set-Cookie"),
                value => value.StartsWith("__Host-registration=") && value.Contains("; max-age=1800;"));
        var first = await provider.ReadCode();
        // A registration code stays eight digits.
        Assert.Matches("^[0-9]{8}$", first);
        await Post(client, "/auth/verify-email", new { code = Wrong(first) }, 401);
        var ends = await Scalar(admin, "SELECT expires_at FROM accounts.registration");
        await Lives(admin, "registration", "expires_at", 30);
        await Lives(admin, "registration", "code_expires_at", 10);
        // A second message waits out the minute of the first, to the second.
        using (var early = await Resend(client, 429)) Assert.Equal("60", Wait(early));
        Later(provider, 59);
        using (var early = await Resend(client, 429)) Assert.Equal("1", Wait(early));
        Later(provider, 1);
        using (var renewed = await Resend(client, 202))
            Assert.Contains("max-age=1740", Assert.Single(renewed.Headers.GetValues("Set-Cookie")));
        // The new receipt counts its minute from the new code.
        using (var early = await Resend(client, 429)) Assert.Equal("60", Wait(early));
        var second = await provider.ReadCode();
        Assert.Matches("^[0-9]{8}$", second);
        // The new code has its own ten minutes and all of its tries. The registration ends when it did before.
        Assert.Equal(0, await Scalar(admin, "SELECT attempts FROM accounts.registration"));
        Assert.Equal(ends, await Scalar(admin, "SELECT expires_at FROM accounts.registration"));
        await Lives(admin, "registration", "code_expires_at", 10);
        await Post(client, "/auth/verify-email", new { code = first }, 401);
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.registration"));
        // A code that ran out fails without a try. The next one is cut to the life of its registration.
        await Execute(admin, "UPDATE accounts.registration SET code_expires_at=now()");
        await Post(client, "/auth/verify-email", new { code = second }, 401);
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.registration"));
        await Execute(admin, "UPDATE accounts.registration SET expires_at=now()+interval '3 minutes'");
        var third = await NextCode(provider, client);
        Assert.Equal(true, await Scalar(admin, "SELECT code_expires_at=expires_at FROM accounts.registration"));
        await Post(client, "/auth/verify-email", new { code = third }, 204);
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
    }

    [Fact]
    public async Task AnotherNameForAPendingAddressWaitsOutItsMinute()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        const string rows = "SELECT count(*) FROM accounts.registration", last = "A third synthetic phrase 21!",
            final = "A fourth synthetic phrase 34!";
        using var client = await Guest(host);
        await Post(client, "/auth/register", RegistrationBody(), 202);
        var first = await provider.ReadCode();
        object Renamed(string password) =>
            new { username = "second.listener", email = Listener, password, confirmation = password, adult = true };
        // The message for the new name could not leave yet, and the code that left belongs to the first name.
        using (var early = await Post(client, "/auth/register", Renamed(Next), 429)) Assert.Equal("60", Wait(early));
        Later(provider);
        await Post(client, "/auth/register", Renamed(Next), 202);
        var second = await provider.ReadCode();
        // The new name waits in a row of its own, beside the first.
        Assert.Equal(2L, await Scalar(admin, rows));
        // The same name sent once more keeps its row. A minute later its form brings a new code.
        await Quiet(admin);
        Later(provider);
        await Post(client, "/auth/register", Renamed(last), 202);
        var third = await provider.ReadCode();
        // Sent again inside that minute it brings no message and keeps its code, but takes the newest password.
        var replaced = await Scalar(admin, "SELECT password_hash FROM accounts.registration ORDER BY expires_at DESC LIMIT 1");
        await Post(client, "/auth/register", Renamed(final), 202);
        Assert.Equal(0L, await Scalar(admin, $"SELECT count(*) FROM accounts.registration WHERE password_hash='{replaced}'"));
        Assert.Equal(2L, await Scalar(admin, rows));
        Assert.Equal(3, provider.Mails.Count);
        foreach (var code in new[] { first, second }) await Post(client, "/auth/verify-email", new { code }, 401);
        await Post(client, "/auth/verify-email", new { code = third }, 204);
        // The account has the last name and the last password, and none of the earlier ones.
        await Enter(client, 401);
        foreach (var earlier in new[] { Next, last }) await Enter(client, 401, earlier, "second.listener");
        await Enter(client, 204, final, "second.listener");
    }

    [Fact]
    public async Task TwoBrowsersWaitingForOneAddressDoNotDisturbEachOther()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        const string rows = "SELECT count(*) FROM accounts.registration";
        using var a = await Guest(host);
        using var b = await Guest(host);
        object Second(string? captcha = null) =>
            new { username = "second.listener", email = Listener, password = Next, confirmation = Next, captcha, adult = true };
        await Post(a, "/auth/register", RegistrationBody(), 202);
        var first = await provider.ReadCode();
        // The second browser asks inside the minute of the address. It is told to wait and gets no receipt.
        using (var early = await Post(b, "/auth/register", Second(), 429))
        {
            Assert.Equal("60", Wait(early));
            Assert.False(early.Headers.Contains("Set-Cookie"));
        }
        Assert.Single(provider.Mails);
        // A minute later it gets a code of its own, and another minute later its next form brings a new one.
        Later(provider);
        await Post(b, "/auth/register", Second("register-second"), 202);
        var second = await provider.ReadCode();
        Later(provider);
        await Post(b, "/auth/register", Second("register-third"), 202);
        var third = await provider.ReadCode();
        // Each code belongs to its browser, and nothing the second browser did touched the code of the first.
        foreach (var code in new[] { first, second, first, second, first }) await Post(b, "/auth/verify-email", new { code }, 401);
        await Post(a, "/auth/verify-email", new { code = third }, 401);
        await Post(a, "/auth/verify-email", new { code = first }, 204);
        // The first to confirm gets the account, and the row of the other ends with it. The second browser
        // had used up its own tries and none of the first.
        Assert.Equal(0L, await Scalar(admin, rows));
        using (var late = await Post(b, "/auth/verify-email", new { code = third }, 409)) Assert.Equal("email_taken", await Said(late));
        await Enter(b, 401, Next, "second.listener");
        await Enter(a, 204);
    }

    [Fact]
    public async Task TwoBrowsersThatConfirmOneAddressAtOnceTakeTurns()
    {
        await using var stage = await Opened();
        var (db, _, _, admin) = stage;
        await using var first = await fixture.Connect(db, "test_account");
        await using var second = await fixture.Connect(db, "test_account");
        await using var locker = await fixture.Connect(db);
        foreach (var (ticket, at) in new[] { ("a", 1), ("b", 61) })
            Assert.Equal(true, await Scalar(first, "SELECT accounts.reserve_registration(" +
                $"sha256('{ticket}'),sha256('u{ticket}'),sha256('e'),'p',sha256('c'),{at})"));
        Task<object?> Confirm(NpgsqlConnection account, string ticket) =>
            Scalar(account, $"SELECT accounts.verify_registration(sha256('{ticket}'),sha256('c'))");
        // Both wait behind a lock on one of the two rows. The one that asked first goes first, and the other
        // finds its row gone. Neither is stopped by a deadlock.
        await using (var held = await locker.BeginTransactionAsync(Cancel))
        {
            await Execute(locker, "SELECT 1 FROM accounts.registration WHERE ticket=sha256('a') FOR UPDATE");
            var one = Confirm(first, "a");
            await AwaitSessionWaiters(admin, locker, 1);
            var two = Confirm(second, "b");
            await AwaitSessionWaiters(admin, locker, 2);
            await held.CommitAsync(Cancel);
            Assert.Equal(true, await one);
            Assert.Equal(false, await two);
        }
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member WHERE login_key=sha256('ua')"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
    }

    [Fact]
    public async Task AFormSentAgainInsideItsMinuteGivesNoNewTries()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        using var client = await Guest(host);
        await Post(client, "/auth/register", RegistrationBody(), 202);
        var code = await provider.ReadCode();
        for (int tried = 1; tried <= 5; tried++) await Post(client, "/auth/verify-email", new { code = Wrong(code) }, 401);
        var replaced = await Scalar(admin, "SELECT password_hash FROM accounts.registration");
        await Post(client, "/auth/register", new { username = "Listener", email = Listener, password = Next, confirmation = Next, adult = true }, 202);
        Assert.Equal(0L, await Scalar(admin, $"SELECT count(*) FROM accounts.registration WHERE password_hash='{replaced}'"));
        // The form brought a new password and nothing else. The code is still the one that used up its tries.
        await Post(client, "/auth/verify-email", new { code }, 401);
        Assert.Equal(5, await Scalar(admin, "SELECT attempts FROM accounts.registration"));
        Assert.Single(provider.Mails);
    }

    // A form sent again inside its minute brings no message and keeps the start of its registration. From the
    // minute on it brings one and is a registration of its own.
    [Theory]
    [InlineData(59, 0)]
    [InlineData(60, 60)]
    public async Task OnlyAFormThatBringsAMessageStartsTheThirtyMinutesAgain(int after, int start)
    {
        await using var stage = await Opened();
        var (_, provider, host, _) = stage;
        var sent = provider.Clock.Now;
        using var client = await Guest(host);
        await Post(client, "/auth/register", RegistrationBody(), 202);
        await provider.ReadCode();
        Later(provider, after);
        using (await Post(client, "/auth/register", RegistrationBody(), 202)) { }
        if (start != 0) await provider.ReadCode();
        provider.Clock.Now = sent.AddSeconds(start + 1799);
        using (await Resend(client, 202)) { }
        provider.Clock.Now = sent.AddSeconds(start + 1800);
        using (await Resend(client, 401)) { }
    }

    [Fact]
    public async Task OneAddressGetsAtMostOneMessageAMinuteFromAnyBrowser()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        // The registration message was the first of this address. A reset in the same minute has to wait.
        using var hasty = await Guest(host);
        using (var early = await Forgot(hasty, 429)) Assert.Equal("60", Wait(early));
        Assert.Single(provider.Mails);
        await Quiet(admin);
        Later(provider);
        using var a = await Guest(host);
        await Forgot(a, 202);
        var first = await provider.ReadCode();
        // The browser that asked is told how long to wait, to the second. Another address starts at once.
        using (var early = await Forgot(a, 429)) Assert.Equal("60", Wait(early));
        Later(provider, 59);
        using (var early = await Forgot(a, 429)) Assert.Equal("1", Wait(early));
        await Quiet(admin);
        await Forgot(a, 404, "nobody@example.invalid");
        // Another browser has no cookie to count from and is told to wait as well.
        using var b = await Guest(host);
        using (var early = await Forgot(b, 429))
        {
            Assert.Equal("60", Wait(early));
            Assert.False(early.Headers.Contains("Set-Cookie"));
        }
        Assert.Equal(2, provider.Mails.Count);
        // A minute after the last message the next one leaves.
        await Quiet(admin);
        Later(provider, 1);
        using var c = await Guest(host);
        await Forgot(c, 202);
        var second = await provider.ReadCode();
        Assert.Equal(new[] { Listener, Listener, Listener }, provider.Mails.Select(To));
        // Each code belongs to the browser that asked for it.
        await ChangePassword(b, 401, second);
        await ChangePassword(c, 401, first);
        await ChangePassword(c, 204, second);
    }

    [Fact]
    public async Task TheMinuteOfAnAddressIsKeptInTheDatabaseOnEveryRoute()
    {
        await using var stage = await Opened();
        var (db, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        var address = Convert.ToHexString((byte[])(await Scalar(admin, "SELECT mail_key FROM accounts.member"))!);
        await using var account = await fixture.Connect(db, "test_account");
        // The service second of each asking, far from the clock of this test.
        const long at = 4102444800;
        async Task Answers(string call, params (long At, bool Sent)[] askings)
        {
            foreach (var (second, sent) in askings)
                Assert.Equal(sent, await Scalar(account, "SELECT accounts." + string.Format(call, second)));
        }
        // A registration, the same address in a second browser, and their new codes share one minute.
        const string renew = "renew_registration(sha256('{0}'),sha256('n'),{{0}})",
            reserve = "reserve_registration(sha256('{0}'),sha256('{1}'),sha256('{2}'),'p',sha256('c'),{{0}})";
        string one = string.Format(renew, at), two = string.Format(renew, at + 59), late = string.Format(renew, "late");
        await Answers("reserve_registration(sha256('{0}'),sha256('u{0}'),sha256('e'),'p',sha256('c'),{0})",
            (at, true), (at + 59, false));
        await Answers(one, (at + 59, false), (at + 60, true), (at + 119, false));
        // The second browser got no message, but it has a row and can ask for its first code.
        await Answers(two, (at + 119, false), (at + 120, true));
        // Once one of them has confirmed, the row of the other is gone, and neither the address nor the name
        // can be registered again. A registration of another address is left alone.
        await Answers(string.Format(reserve, "apart", "ua", "ea"), (at, true));
        Assert.Equal(true, await Scalar(account, $"SELECT accounts.verify_registration(sha256('{at}'),sha256('n'))"));
        await Answers(two, (at + 600, false));
        // An address or a name with an account still gets a row, like any other. No message leaves for it, not
        // for a new code either. A wrong code costs it a try, and not even its own code confirms it.
        var members = await Scalar(admin, "SELECT count(*) FROM accounts.member");
        await Answers(string.Format(reserve, "x", "ux", "e"), (at + 600, false));
        await Answers(string.Format(reserve, "y", "u" + at, "ey"), (at + 600, false));
        Assert.Equal(3L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
        foreach (var taken in new[] { "x", "y" })
        {
            await Answers(string.Format(renew, taken), (at + 1200, false));
            foreach (var (code, tries) in new[] { ("wrong", (object?)1), ("c", null) })
            {
                Assert.Equal(false, await Scalar(account, $"SELECT accounts.verify_registration(sha256('{taken}'),sha256('{code}'))"));
                Assert.Equal(tries, await Scalar(admin, $"SELECT attempts FROM accounts.registration WHERE ticket=sha256('{taken}')"));
            }
        }
        Assert.Equal(members, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
        Assert.Equal(true, await Scalar(account, "SELECT accounts.verify_registration(sha256('apart'),sha256('c'))"));
        // A registration that ran out gets no new code, however long its address has waited.
        await Answers(string.Format(reserve, "late", "ul", "el"), (at, true));
        await Answers(late, (at + 60, true));
        await Execute(admin, "UPDATE accounts.registration SET expires_at=now() WHERE ticket=sha256('late')");
        await Answers(late, (at + 600, false));
        // A name that another address took in the meantime ends the registration that wanted it.
        foreach (var taker in new[] { "one", "two" })
            await Answers(string.Format(reserve, taker, "wanted", "e" + taker), (at, true));
        foreach (var (taker, confirmed) in new[] { ("one", true), ("two", false) })
            Assert.Equal(confirmed, await Scalar(account, $"SELECT accounts.verify_registration(sha256('{taker}'),sha256('c'))"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.registration WHERE login_key=sha256('wanted')"));
        // A registration for the address of a member is refused before the minute of that address is asked
        // for, so it cannot hold back a reset of the member.
        await Answers("reserve_registration(sha256('m'),sha256('um'),'\\x" + address + "'::bytea,'p',sha256('c'),{0})", (at, false));
        // The resets of a member's address keep their minute the same way.
        await Answers("reserve_reset(sha256('r{0}'),'\\x" + address + "'::bytea,sha256('c'),{0})",
            (at, true), (at + 59, false), (at + 60, true));
    }

    [Fact]
    public async Task AnOldReceiptSentTwiceBringsOneMessage()
    {
        await using var stage = await Opened();
        var (_, provider, host, _) = stage;
        using var client = await Guest(host);
        using var sent = await Post(client, "/auth/register", RegistrationBody(), 202);
        var receipt = Receipt(sent);
        await provider.ReadCode();
        // The receipt carries its own clock, which a copy of it passes again. The address keeps its minute.
        foreach (var (wait, status) in new[] { (60, 202), (0, 429) })
        {
            Later(provider, wait);
            using var replay = await Copy(host, receipt);
            using var answer = await Resend(replay, status);
            Assert.Equal(status == 429 ? "60" : null, Wait(answer));
            if (status == 202) await provider.ReadCode();
            Assert.Equal(2, provider.Mails.Count);
        }
    }

    [Fact]
    public async Task AnAddressGetsFourMessagesOfEachKindInTenMinutes()
    {
        await using var stage = await Opened();
        var (_, provider, host, _) = stage;
        using var client = await Guest(host);
        await Post(client, "/auth/register", RegistrationBody(), 202);
        await provider.ReadCode();
        for (int message = 2; message <= 3; message++) await NextCode(provider, client);
        Later(provider);
        var answers = new List<string>();
        async Task Limited(HttpResponseMessage response)
        {
            using (response)
            {
                Assert.Equal("600", Wait(response));
                var problem = (await response.Content.ReadFromJsonAsync<JsonNode>(Cancel))!.AsObject();
                problem.Remove("traceId");
                answers.Add(Fixed(response) + " " + problem.ToJsonString());
            }
        }
        // Requests without a challenge get three of the four messages. A further new code waits out the
        // window, and the form brings the fourth message once it has solved a challenge.
        await Limited(await Resend(client, 429));
        await Post(client, "/auth/register", RegistrationBody("good"), 202);
        await provider.ReadCode();
        Later(provider);
        // A fifth message of the registration is refused, as a new code and as the form again.
        await Limited(await Resend(client, 429));
        await Limited(await Post(client, "/auth/register", RegistrationBody("better"), 429));
        Assert.Single(answers.Distinct());
        Assert.Equal(4, provider.Mails.Count);
    }

    [Fact]
    public async Task AskingWithoutAChallengeCannotUseUpAnAddress()
    {
        await using var stage = await Opened(edge: true);
        var (_, provider, host, admin) = stage;
        using var member = await Guest(host, "203.0.113.1");
        await Signup(member, provider);
        await Quiet(admin);
        Later(provider);
        // Each asking comes from a network of its own. Two pass unchallenged, the second inside the minute of the
        // first. Every further one must answer a challenge first and spends nothing.
        for (int asked = 1; asked <= 8; asked++)
        {
            using var stranger = await Guest(host, "203.0.113." + (10 + asked));
            using var answer = await Forgot(stranger, asked == 1 ? 202 : asked == 2 ? 429 : 403);
            Assert.Equal(asked == 2 ? "60" : null, Wait(answer));
        }
        await provider.ReadCode();
        // The member answers the challenge and still gets the two messages that are left.
        for (int message = 3; message <= 4; message++)
        {
            Later(provider);
            using var holder = await Guest(host, "203.0.113.2");
            using var answer = await Forgot(holder, 202, captcha: "forgot-" + message);
            await provider.ReadCode();
        }
        Later(provider);
        using var last = await Guest(host, "203.0.113.2");
        using var limited = await Forgot(last, 429, captcha: "forgot-5");
        Assert.Equal("600", Wait(limited));
    }

    [Fact]
    public async Task ARegistrationCannotUseUpTheResetsOfAnAddress()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        // Somebody starts a registration with an address before the one who has it opens the account.
        using var stranger = await Guest(host);
        using var sent = await Post(stranger, "/auth/register",
            new { username = "second.listener", email = Listener, password = Next, confirmation = Next, adult = true }, 202);
        await provider.ReadCode();
        var receipt = Receipt(sent);
        Later(provider);
        using var member = await host.Client();
        await Signup(member, provider);
        await Quiet(admin);
        Later(provider);
        // The stranger asks for new codes until none is left. No message leaves for any of them.
        foreach (int status in new[] { 409, 409, 409, 429 })
        {
            using var replay = await Copy(host, receipt);
            using (await Resend(replay, status)) { }
        }
        // The member still has all four resets of the address. Two need no challenge, whatever the registration
        // spent without one.
        for (int message = 1; message <= 5; message++)
        {
            Later(provider);
            using var holder = await Guest(host);
            if (message == 3) using (await Forgot(holder, 403)) { }
            using var answer = await Forgot(holder, message <= 4 ? 202 : 429, captcha: message <= 2 ? null : "forgot-" + message);
            if (message <= 4) await provider.ReadCode();
            else Assert.Equal("600", Wait(answer));
        }
        Assert.Equal(Enumerable.Repeat(Listener, 6), provider.Mails.Select(To));
    }

    [Fact]
    public async Task ACodeSentTwiceAtOnceOverHttpChangesThePasswordOnce()
    {
        await using var stage = await Opened();
        var (db, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        Later(provider);
        using var holder = await Guest(host);
        await Forgot(holder, 202);
        var code = await provider.ReadCode();
        await using var locker = await fixture.Connect(db);
        Task<HttpResponseMessage>[] sent;
        // Both requests wait for the member and then find the code right. Only one of them changes the password.
        await using (var held = await locker.BeginTransactionAsync(Cancel))
        {
            await Execute(locker, "SELECT 1 FROM accounts.member FOR UPDATE");
            sent = Enumerable.Range(0, 2).Select(_ => holder.PostAsJsonAsync("/auth/password/reset",
                new { code, password = Next, confirmation = Next }, Cancel)).ToArray();
            await AwaitSessionWaiters(admin, locker, 2);
            await held.CommitAsync(Cancel);
        }
        Assert.Equal(new[] { 204, 401 }, (await Task.WhenAll(sent)).Select(answer => (int)answer.StatusCode).Order());
    }

    [Fact]
    public async Task AFormThatCannotBeReadIsRefusedLikeAMissingToken()
    {
        await using var stage = await Opened();
        using var client = await stage.Host.Client();
        // A form may carry its token in the body. One whose body cannot be read has none.
        using var form = new StringContent(new string('a', 4096) + "=1", System.Text.Encoding.UTF8, "application/x-www-form-urlencoded");
        using var answer = await client.PostAsync("/auth/register/resend", form, Cancel);
        Assert.Equal(403, (int)answer.StatusCode);
    }

    [Fact]
    public async Task RequestsWithoutAChallengeLeaveTheFourthMessageOfAnAddress()
    {
        await using var stage = await Opened(edge: true);
        var (_, provider, host, _) = stage;
        // Somebody registers an address that is not theirs and asks for new codes with copies of one receipt.
        // One of them comes too early and still spends a message. The fourth request without a challenge is refused
        // and spends nothing.
        using var stranger = await Guest(host, "203.0.113.1");
        using var sent = await Post(stranger, "/auth/register",
            new { username = "second.listener", email = Listener, password = Next, confirmation = Next, adult = true }, 202);
        await provider.ReadCode();
        var receipt = Receipt(sent);
        foreach (var (wait, status, told) in new[] { (60, 202, null), (0, 429, "60"), (0, 429, "600") })
        {
            Later(provider, wait);
            using var replay = await Copy(host, receipt);
            replay.DefaultRequestHeaders.Add(WebGateway.AddressHeader, "203.0.113.1");
            replay.DefaultRequestHeaders.Add("X-Network-Risk", "clear");
            using var answer = await Resend(replay, status);
            if (status == 202) await provider.ReadCode();
            Assert.Equal(told, Wait(answer));
        }
        // The one who really has the address is asked for a challenge and gets the fourth message after
        // solving it.
        Later(provider);
        using var rightful = await Guest(host, "203.0.113.2");
        using (await Post(rightful, "/auth/register", RegistrationBody(), 403)) { }
        await Post(rightful, "/auth/register", RegistrationBody("register-rightful"), 202);
        await Post(rightful, "/auth/verify-email", new { code = await provider.ReadCode() }, 204);
        Assert.Equal(3, provider.Mails.Count);
    }

    [Fact]
    public async Task OneCodePaysForTenHashes()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        Later(provider);
        using var holder = await Guest(host);
        await Forgot(holder, 202);
        var code = await provider.ReadCode();
        // The right code with a password that repeats the address is hashed each time and spends no try.
        for (int used = 1; used <= 10; used++)
            using (await ChangePassword(holder, 422, code, Listener.ToUpperInvariant())) { }
        using (var limited = await ChangePassword(holder, 429, code)) Assert.Equal("600", Wait(limited));
        // A wrong code is refused before the count, so it still gets its own answer.
        using (await ChangePassword(holder, 401, Wrong(code))) { }
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
    }

    [Fact]
    public async Task ANetworkThatIsAlwaysChallengedCanStillAskForANewCodeAndUseAResetCode()
    {
        await using var stage = await Opened(risk: true);
        var (_, provider, host, _) = stage;
        using var client = await Guest(host);
        using (await Post(client, "/auth/register", RegistrationBody(), 403)) { }
        await Post(client, "/auth/register", RegistrationBody("register-1"), 202);
        await provider.ReadCode();
        // The two requests without a place for a challenge answer pass on the counts alone.
        await Post(client, "/auth/verify-email", new { code = await NextCode(provider, client) }, 204);
        Later(provider);
        using (await Forgot(client, 403)) { }
        await Forgot(client, 202, captcha: "forgot-1");
        await ChangePassword(client, 204, await provider.ReadCode());
        Assert.Equal(2, provider.Captchas);
    }

    // Waits until this many messages have reached the provider.
    private static async Task Reached(LocalAccess provider, int messages)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(Cancel);
        limit.CancelAfter(TimeSpan.FromSeconds(5));
        while (Volatile.Read(ref provider.Held) < messages) await Task.Delay(10, limit.Token);
    }

    [Fact]
    public async Task AMessageThatIsHeldUpIsAnsweredAsNotSent()
    {
        await using var stage = await Opened(edge: true);
        var (_, provider, host, admin) = stage;
        const string minutes = "SELECT count(*) FROM accounts.throttle WHERE hits=0";
        provider.Hold = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var guests = new List<HttpClient>();
        async Task Failed(Task<HttpResponseMessage> asked)
        {
            using var answer = await asked.WaitAsync(TimeSpan.FromSeconds(10), Cancel);
            Assert.Equal("mail_failed", await Said(answer));
        }
        try
        {
            async Task<HttpResponseMessage> Ask(int name, int address, int status, string? captcha = null)
            {
                guests.Add(await Guest(host, $"198.51.100.{guests.Count + 1}", patience: 10));
                return await Post(guests[^1], "/auth/register", new { username = "listener" + name,
                    email = $"listener{address}@example.invalid", password = Pass, confirmation = Pass, captcha, adult = true }, status);
            }
            // Four messages wait for the provider and keep every place.
            var held = new List<Task<HttpResponseMessage>>();
            for (int asked = 0; asked < 4; asked++)
            {
                held.Add(Ask(asked, asked, 503));
                await Reached(provider, asked + 1);
            }
            // The fifth asks for the address of the first in the same second. It gets no place, and the minute that
            // the first one took stays taken.
            await Failed(Ask(4, 0, 503));
            Assert.Equal(4L, await Scalar(admin, minutes));
            // None of the four outlasts its limit, and nobody waits out a minute for a message that did not leave.
            foreach (var asked in held) await Failed(asked);
            Assert.Equal(4, provider.Held);
            Assert.Equal(0L, await Scalar(admin, minutes));
            provider.Hold.SetResult();
            using (await Ask(4, 0, 202, "register-again")) { }
            await provider.ReadCode();
        }
        finally
        {
            provider.Hold.TrySetResult();
            foreach (var guest in guests) guest.Dispose();
        }
    }

    [Fact]
    public async Task AVisitorWhoLeavesDuringTheSendIsStillMailed()
    {
        await using var stage = await Opened();
        var (_, provider, host, _) = stage;
        using var client = await Guest(host);
        provider.Hold = new(TaskCreationOptions.RunContinuationsAsynchronously);
        using var left = new CancellationTokenSource();
        var asked = client.PostAsJsonAsync("/auth/register", RegistrationBody(), left.Token);
        await Reached(provider, 1);
        await left.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => asked);
        provider.Hold.SetResult();
        await provider.ReadCode();
        // The browser has no receipt for that code. Inside the minute it is told to wait, and then it gets a new one.
        using (var early = await Post(client, "/auth/register", RegistrationBody(), 429)) Assert.Equal("60", Wait(early));
        Later(provider);
        await Post(client, "/auth/register", RegistrationBody("register-again"), 202);
        await Post(client, "/auth/verify-email", new { code = await provider.ReadCode() }, 204);
    }

    [Fact]
    public async Task OnlyTheAskingThatFailedGivesItsMinuteBack()
    {
        await using var stage = await Opened();
        await using var account = await fixture.Connect(stage.Db, "test_account");
        const long at = 4102444800;
        Task<object?> Ask(long second) => Scalar(account,
            $"SELECT accounts.reserve_registration(sha256('t'),sha256('u'),sha256('e'),'p',sha256('c'),{second})");
        Task Failed(string bucket, long second) => Execute(account, $"SELECT accounts.mail_failed(sha256('{bucket}'),{second})");
        Assert.Equal(true, await Ask(at));
        foreach (long other in new[] { at - 1, at + 1 }) await Failed("e", other);
        Assert.Equal(false, await Ask(at + 2));
        await Failed("e", at);
        Assert.Equal(true, await Ask(at + 2));
        // A count is not a time and stays, even with the same end.
        await Execute(stage.Admin, $"INSERT INTO accounts.throttle VALUES (sha256('n'),3,to_timestamp({at + 60}))");
        await Failed("n", at);
        Assert.Equal(3, await Scalar(stage.Admin, "SELECT hits FROM accounts.throttle WHERE bucket=sha256('n')"));
    }

    // A database with every migration before the named one, and the script of that one.
    private async Task<(string Db, string Script)> Before(string migration)
    {
        var db = "upgrade_" + Guid.NewGuid().ToString("N");
        await using (var bootstrap = await fixture.Connect("postgres"))
            await Execute(bootstrap, $"CREATE DATABASE {db} TEMPLATE template0");
        await using var admin = await fixture.Connect(db);
        var assembly = typeof(LocalPostgres).Assembly;
        foreach (var name in assembly.GetManifestResourceNames().Where(name => name.EndsWith(".sql")).Order(StringComparer.Ordinal))
        {
            using var input = new StreamReader(assembly.GetManifestResourceStream(name)!);
            // Cluster roles are shared with the test template.
            var script = string.Join('\n', (await input.ReadToEndAsync(Cancel)).Split('\n')
                .Where(line => !line.StartsWith("CREATE ROLE ", StringComparison.Ordinal)));
            if (name.EndsWith(migration)) return (db, script);
            await Execute(admin, script);
        }
        throw new InvalidOperationException(migration);
    }

    [Fact]
    public async Task TheResetMigrationKeepsAPendingRegistrationAndDoesNotWaitForALock()
    {
        var (db, script) = await Before("068_password_reset.sql");
        await using var admin = await fixture.Connect(db);
        await Execute(admin, "INSERT INTO accounts.registration VALUES " +
            "(sha256('t'),sha256('u'),sha256('e'),'p',sha256('c'),0,now()+interval '7 minutes')");
        // While a transaction still holds the table, the migration gives up and changes nothing.
        await using (var busy = await fixture.Connect(db))
        await using (await busy.BeginTransactionAsync(Cancel))
        {
            await Execute(busy, "LOCK TABLE accounts.registration IN ROW SHARE MODE");
            await using var blocked = await fixture.Connect(db);
            var refused = await Assert.ThrowsAsync<PostgresException>(() => Execute(blocked, script));
            Assert.Equal("55P03", refused.SqlState);
        }
        Assert.Equal(false, await Scalar(admin, "SELECT to_regclass('accounts.reset') IS NOT NULL"));
        await Execute(admin, script);
        // The code that was pending keeps the time it had, and a second browser may wait for the same address.
        Assert.Equal(true, await Scalar(admin, "SELECT code_expires_at=expires_at FROM accounts.registration"));
        await Execute(admin, "INSERT INTO accounts.registration SELECT sha256('t2'),login_key,mail_key,password_hash," +
            "code_hash,0,expires_at,code_expires_at FROM accounts.registration");
        Assert.Equal(2L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
    }

    [Fact]
    public async Task AResetCodeIsBoundToItsBrowserAndWorksOnce()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        Later(provider);
        using var holder = await Guest(host);
        // Capitals and spaces around the address are the same address.
        using var asked = await Forgot(holder, 202, $" {Listener.ToUpperInvariant()} ");
        var receipt = Receipt(asked, "__Host-reset");
        var code = await provider.ReadCode();
        // Eight symbols of an alphabet of 32 that leaves out the ones that read alike.
        Assert.Equal(8, code.Length);
        Assert.All(code, symbol => Assert.Contains(symbol, RegistrationMail.ResetAlphabet));
        Assert.Equal(32, RegistrationMail.ResetAlphabet.Distinct().Count());
        Assert.DoesNotContain(RegistrationMail.ResetAlphabet, symbol => "01IO".Contains(symbol));
        // The code has ten minutes, and only a digest of it is kept.
        await Lives(admin, "reset", "expires_at", 10);
        await using (var kept = new NpgsqlCommand(
            "SELECT octet_length(code_hash)=32 AND code_hash<>sha256(convert_to($1,'UTF8')) FROM accounts.reset", admin))
        {
            kept.Parameters.AddWithValue(code);
            Assert.Equal(true, await kept.ExecuteScalarAsync(Cancel));
        }
        // The digest also holds the secret of the browser, so the code alone does not give it.
        Assert.NotEqual(host.Access.Index("reset", code), await Scalar(admin, "SELECT code_hash FROM accounts.reset"));
        // Another browser cannot use the code and does not reach its tries.
        using var thief = await Guest(host);
        await ChangePassword(thief, 401, code);
        Assert.Equal(0, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
        for (int wrong = 1; wrong <= 4; wrong++) await ChangePassword(holder, 401, Wrong(code));
        Assert.Equal(4, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
        // Small letters and spaces are the same code. It opens no session.
        using var changed = await ChangePassword(holder, 204, $" {code[..4].ToLowerInvariant()} {code[4..].ToLowerInvariant()} ");
        Assert.StartsWith("__Host-reset=;", Assert.Single(changed.Headers.GetValues("Set-Cookie")));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.reset"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
        // A copy of the receipt is as spent as its code.
        using var copy = await Copy(host, receipt);
        await ChangePassword(copy, 401, code);
        // The old password is gone and the new one signs in.
        using var fresh = await Guest(host);
        await Enter(fresh, 401);
        await Enter(fresh, 204, Next);
    }

    [Fact]
    public async Task AResetCodeAllowsFiveTriesAndTenMinutes()
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        const string tries = "SELECT attempts FROM accounts.reset ORDER BY expires_at DESC LIMIT 1";
        const string tried = "SELECT count(*) FROM accounts.reset WHERE attempts=1";
        async Task<(HttpClient Browser, string Code)> Ask()
        {
            await Quiet(admin);
            Later(provider);
            var browser = await Guest(host);
            await Forgot(browser, 202);
            return (browser, await provider.ReadCode());
        }
        // After five wrong tries the right code fails too.
        var spent = await Ask();
        using (spent.Browser)
        {
            for (int wrong = 1; wrong <= 5; wrong++) await ChangePassword(spent.Browser, 401, Wrong(spent.Code));
            await ChangePassword(spent.Browser, 401, spent.Code);
            Assert.Equal(5, await Scalar(admin, tries));
        }
        // A code that ran out in the database fails while its row is still there. The wrong try before it keeps
        // the count of this network running, because a count that starts clears such rows away.
        var old = await Ask();
        using (old.Browser)
        {
            await ChangePassword(old.Browser, 401, Wrong(old.Code));
            await Execute(admin, "UPDATE accounts.reset SET expires_at=now() WHERE attempts=1");
            await ChangePassword(old.Browser, 401, old.Code);
            Assert.Equal(1L, await Scalar(admin, tried));
        }
        // The receipt runs out with the code: the last second still reaches the row, the next one does not.
        var late = await Ask();
        Assert.Equal(0L, await Scalar(admin, tried));
        using (late.Browser)
        {
            Later(provider, 599);
            await ChangePassword(late.Browser, 401, Wrong(late.Code));
            Assert.Equal(1, await Scalar(admin, tries));
            Later(provider, 1);
            await ChangePassword(late.Browser, 401, late.Code);
            Assert.Equal(1, await Scalar(admin, tries));
        }
        // Codes use the letters of their alphabet. Three codes of digits alone come up once in 2^48 runs.
        Assert.Contains(spent.Code + old.Code + late.Code, symbol => char.IsLetter(symbol));
        await Enter(member, 204);
    }

    [Fact]
    public async Task ANetworkGetsTwelveResetRequestsAndSixtyTries()
    {
        await using var stage = await Opened();
        using var client = await Guest(stage.Host);
        // Each request names another address, so only the count of the network grows. The first two need no
        // challenge.
        for (int asked = 1; asked <= 13; asked++)
        {
            using var answer = await Forgot(client, asked <= 12 ? 404 : 429, $"nobody{asked}@example.invalid", "forgot-" + asked);
            Assert.Equal(asked <= 12 ? null : "600", Wait(answer));
        }
        Assert.Equal(10, stage.Provider.Captchas);
        for (int tried = 1; tried <= 61; tried++)
        {
            using var answer = await ChangePassword(client, tried <= 60 ? 401 : 429, "?");
            Assert.Equal(tried <= 60 ? null : "600", Wait(answer));
        }
    }

    [Fact]
    public async Task EveryFunctionThatOpensOrRestoresAnAccountPinsItsSearchPath()
    {
        await using var stage = await Opened();
        // A function that runs with the rights of its owner names the temporary schema last, so no temporary
        // object can stand in for a name it uses.
        Assert.Equal(13L, await Scalar(stage.Admin, """
            SELECT count(*) FROM pg_proc WHERE pronamespace='accounts'::regnamespace AND prosecdef
            AND proname IN ('hit','mail_gap','registration_gap','reserve_registration','renew_registration','verify_registration',
                'reserve_reset','reset_password','start_session','begin_login','register_google','mail_failed')
            AND replace(array_to_string(proconfig,';'),' ','')='search_path=pg_catalog,pg_temp'
            """));
    }

    [Theory]
    [InlineData("/auth/register")]
    [InlineData("/auth/verify-email")]
    [InlineData("/auth/password/forgot")]
    [InlineData("/auth/password/reset")]
    public async Task ABodyThatIsNotJsonIsRefusedBeforeItIsRead(string route)
    {
        await using var stage = await Opened();
        using var client = await Guest(stage.Host);
        using var broken = new StringContent("{", System.Text.Encoding.UTF8, "application/json");
        using var plain = new StringContent("{}", System.Text.Encoding.UTF8, "text/plain");
        using (var answer = await client.PostAsync(route, broken, Cancel)) Assert.Equal(400, (int)answer.StatusCode);
        using (var answer = await client.PostAsync(route, plain, Cancel)) Assert.Equal(415, (int)answer.StatusCode);
    }

    [Fact]
    public async Task AMissingCodePassesNowhere()
    {
        await using var stage = await Opened();
        var (db, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        await using var account = await fixture.Connect(db, "test_account");
        async Task Answer(object expected, string call) =>
            Assert.Equal(expected, await Scalar(account, "SELECT accounts." + call));
        // A pending registration is neither confirmed nor given a new code without one.
        await Answer(true, "reserve_registration(sha256('t'),sha256('u'),sha256('e'),'p',sha256('c'),1)");
        await Answer(false, "verify_registration(sha256('t'),NULL)");
        await Answer(false, "renew_registration(sha256('t'),NULL,4102444800)");
        await Answer(false, "reserve_registration(sha256('t2'),sha256('u2'),sha256('e2'),'p',sha256('c'),NULL)");
        await Answer(false, "reserve_reset(NULL,sha256('e'),sha256('c'),1)");
        await Answer(false, "reserve_reset(sha256('r'),sha256('e'),NULL,1)");
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.reset"));
        Assert.Equal(0, await Scalar(admin, "SELECT attempts FROM accounts.registration WHERE ticket=sha256('t')"));
        // A registration that ran out is cleared when a new count starts.
        await Execute(admin, "UPDATE accounts.registration SET expires_at=now()");
        await Answer(1, "hit(sha256('fresh'))");
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        // A reset without a code is a wrong try.
        await Plant(admin);
        await Answer("invalid", "reset_password(sha256('ticket'),NULL,'p',sha256('u'),sha256('e'))");
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
        // A pending reset does not keep an account from being deleted.
        await Execute(admin, "DELETE FROM accounts.member");
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.reset"));
    }

    [Fact]
    public async Task AResetCodeIsKeptUnderTheKeyOfItsService()
    {
        var db = await Published();
        using var certificate = AccountHost.Certificate();
        var ring = Directory.CreateTempSubdirectory();
        // Two services read the same cookies and the same database. Only their keys differ.
        using var provider = new LocalAccess { Ring = ring, Certificate = certificate };
        using var stranger = new LocalAccess { Ring = ring, Certificate = certificate };
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 3, provider.Configure);
        await using var other = new AccountHost(fixture.Connection(db, "test_account"), 3, stranger.Configure);
        await using var admin = await fixture.Connect(db);
        using var member = await host.Client();
        await Signup(member, provider);
        Later(provider);
        stranger.Clock.Now = provider.Clock.Now;
        using var holder = await Guest(host);
        using var asked = await Forgot(holder, 202);
        var code = await provider.ReadCode();
        // The other service opens the receipt and finds the row, but its digest of the right code is another one.
        using var copy = await Copy(other, Receipt(asked, "__Host-reset"));
        await ChangePassword(copy, 401, code);
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
        await ChangePassword(holder, 204, code);
    }

    [Fact]
    public async Task ACodeSentTwiceAtOnceIsJudgedOneAtATime()
    {
        await using var stage = await Opened();
        var (db, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        await using var first = await fixture.Connect(db, "test_account");
        await using var second = await fixture.Connect(db, "test_account");
        // The first request holds the member until it commits. The second waits and is judged after it.
        async Task Race(string code)
        {
            await using var tx = await first.BeginTransactionAsync(Cancel);
            Assert.Equal(code == "code" ? "done" : "invalid", await Redeem(first, code: code));
            var waiting = Redeem(second, "'another',sha256('u'),sha256('e')");
            await AwaitSessionWaiters(admin, first, 1);
            await tx.CommitAsync(Cancel);
            Assert.Equal("invalid", await waiting);
        }
        // The right code sent twice changes the password once.
        await Plant(admin);
        await Race("code");
        // A fifth wrong try that came first leaves nothing for the right code.
        await Plant(admin);
        await Execute(admin, "UPDATE accounts.reset SET attempts=4");
        await Race("wrong");
        Assert.Equal("replaced", await Scalar(admin, "SELECT password_hash FROM accounts.member"));
        // A call without a password only judges the code. It changes nothing of the member, so it does not wait
        // for a member that is held.
        await using var locker = await fixture.Connect(db);
        await Execute(admin, "DELETE FROM accounts.reset");
        await Plant(admin);
        await using (var held = await locker.BeginTransactionAsync(Cancel))
        {
            await Execute(locker, "SELECT 1 FROM accounts.member FOR UPDATE");
            foreach (var (code, judged) in new[] { ("wrong", "invalid"), ("code", "weak") })
                Assert.Equal(judged, await Redeem(second, "NULL,NULL,NULL", code).WaitAsync(TimeSpan.FromSeconds(5), Cancel));
        }
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
        // A request for a code waits for a change of its member that is under way. When the member is gone by
        // then, the request leaves a row without one and no message.
        var address = Convert.ToHexString((byte[])(await Scalar(admin, "SELECT mail_key FROM accounts.member"))!);
        await using (var tx = await locker.BeginTransactionAsync(Cancel))
        {
            await Execute(locker, "DELETE FROM accounts.member");
            var asking = Scalar(second, $"SELECT accounts.reserve_reset(sha256('later'),'\\x{address}'::bytea,sha256('c'),4102444800)");
            await AwaitSessionWaiters(admin, locker, 1);
            await tx.CommitAsync(Cancel);
            Assert.Equal(false, await asking);
        }
        Assert.Equal(1L, await Scalar(admin, "SELECT count(*) FROM accounts.reset WHERE member_id IS NULL"));
    }

    [Fact]
    public async Task WithoutAMailSettingEveryRequestForAMessageIsRefused()
    {
        var db = await Published();
        using var certificate = AccountHost.Certificate();
        var ring = Directory.CreateTempSubdirectory();
        // Two services read the same cookies and the same database. Only one of them can send mail.
        using var provider = new LocalAccess { Ring = ring, Certificate = certificate };
        using var silent = new LocalAccess { Ring = ring, Certificate = certificate, Silent = true };
        await using var host = new AccountHost(fixture.Connection(db, "test_account"), 3, provider.Configure);
        await using var mute = new AccountHost(fixture.Connection(db, "test_account"), 3, silent.Configure);
        using var client = await Guest(host);
        using var sent = await Post(client, "/auth/register", RegistrationBody(), 202);
        await provider.ReadCode();
        silent.Clock.Now = provider.Clock.Now.AddSeconds(60);
        using var copy = await Copy(mute, Receipt(sent));
        using (var answer = await Post(copy, "/auth/register", Other, 503)) Assert.Equal("mail_failed", await Said(answer));
        using (var answer = await Resend(copy, 503)) Assert.Equal("mail_failed", await Said(answer));
        using (var answer = await Forgot(copy, 503)) Assert.Equal("mail_failed", await Said(answer));
        Assert.Single(provider.Mails);
        Assert.Empty(silent.Mails);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AResetClosesEveryWayInThatTheOldPasswordOpened(bool factor)
    {
        await using var stage = await Opened();
        var (_, provider, host, admin) = stage;
        using var one = await host.Client();
        await Signup(one, provider);
        var id = (Guid)(await Scalar(admin, "SELECT id FROM accounts.member"))!;
        await Enter(one, 204);
        using var two = await Guest(host);
        await Enter(two, 204);
        // A second member, whose session and reset code must stay.
        using var bystander = await Guest(host);
        await Post(bystander, "/auth/register", Other, 202);
        await Post(bystander, "/auth/verify-email", new { code = await provider.ReadCode() }, 204);
        await Enter(bystander, 204, identifier: "other");
        using var pending = await Guest(host);
        if (factor)
        {
            await Execute(admin, $"UPDATE accounts.member SET factor=sha256('local'),recovery=ARRAY[sha256('rescue')],last_step=1 WHERE id='{id}'");
            await Enter(pending, 202);
        }
        await Execute(admin, "INSERT INTO accounts.challenge(ticket,member_id,remember,expires_at) " +
            $"SELECT sha256('theirs'),id,false,now()+interval '5 minutes' FROM accounts.member WHERE id<>'{id}'");
        string state = $"SELECT md5(row(factor,recovery,last_step)::text) FROM accounts.member WHERE id='{id}'";
        string mark = $"SELECT last_signout FROM accounts.member WHERE id='{id}'";
        var (twoStep, signedOut) = (await Scalar(admin, state), (long)(await Scalar(admin, mark))!);
        Later(provider);
        using var early = await Guest(host);
        await Forgot(early, 202);
        var stale = await provider.ReadCode();
        using var far = await Guest(host);
        await Forgot(far, 202, "other@example.invalid");
        await provider.ReadCode();
        await Quiet(admin);
        Later(provider);
        using var holder = await Guest(host);
        await Forgot(holder, 202);
        using var changed = await ChangePassword(holder, 204, await provider.ReadCode());
        Assert.DoesNotContain(changed.Headers.GetValues("Set-Cookie"), value => value.StartsWith("__Host-session="));
        // Sessions, pending second steps and other codes of this member are gone. The other member keeps all.
        Assert.Equal((1L, 0L), (await Scalar(admin, "SELECT count(*) FROM accounts.session"),
            await Scalar(admin, $"SELECT count(*) FROM accounts.session WHERE account_id='{id}'")));
        Assert.Equal((1L, 0L), (await Scalar(admin, "SELECT count(*) FROM accounts.challenge"),
            await Scalar(admin, $"SELECT count(*) FROM accounts.challenge WHERE member_id='{id}'")));
        Assert.Equal((1L, 0L), (await Scalar(admin, "SELECT count(*) FROM accounts.reset"),
            await Scalar(admin, $"SELECT count(*) FROM accounts.reset WHERE member_id='{id}'")));
        Assert.True((long)(await Scalar(admin, mark))! > signedOut);
        Assert.Equal(twoStep, await Scalar(admin, state));
        await Request(one, HttpMethod.Get, "me", 401);
        await Request(two, HttpMethod.Get, "me", 401);
        await Request(bystander, HttpMethod.Get, "me", 200);
        await ChangePassword(early, 401, stale);
        if (factor) await Post(pending, "/auth/factor", new { code = "000000" }, 401);
        // The old password is gone. The new one signs in, through the second step where there is one.
        await Quiet(admin);
        using var fresh = await Guest(host);
        await Enter(fresh, 401);
        await Enter(fresh, factor ? 202 : 204, Next);
        // The other member still signs in with the password it had.
        using var apart = await Guest(host);
        await Enter(apart, 204, identifier: "other");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ASignInThatReadTheOldPasswordCannotFinishAfterAReset(bool factor)
    {
        await using var stage = await Opened();
        var (db, provider, host, monitor) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        if (factor) await Execute(monitor, "UPDATE accounts.member SET factor=sha256('local'),last_step=1");
        await Plant(monitor);
        using var waiting = await Guest(host);
        await using var resetting = await fixture.Connect(db, "test_account");
        await using var tx = await resetting.BeginTransactionAsync(Cancel);
        // The reset has replaced the password and holds the member, but has not committed.
        Assert.Equal("done", await Redeem(resetting));
        // The sign-in reads the old password and a later place in line, then waits for the member.
        var delayed = waiting.PostAsJsonAsync("/auth/login", new { identifier = "listener", password = Pass }, Cancel);
        await AwaitSessionWaiters(monitor, resetting, 1);
        await tx.CommitAsync(Cancel);
        using var answer = await delayed;
        Assert.Equal(401, (int)answer.StatusCode);
        Assert.Equal(0L, await Scalar(monitor, "SELECT count(*) FROM accounts.session"));
        Assert.Equal(0L, await Scalar(monitor, "SELECT count(*) FROM accounts.challenge"));
        await Request(waiting, HttpMethod.Get, "me", 401);
    }

    [Fact]
    public async Task ASignInOfAPasswordMemberBringsThePasswordItChecked()
    {
        await using var stage = await Opened();
        var (db, provider, host, admin) = stage;
        using var member = await host.Client();
        await Signup(member, provider);
        var id = (Guid)(await Scalar(admin, "SELECT id FROM accounts.member"))!;
        await using var account = await fixture.Connect(db, "test_account");
        Task<object?> Start(string password) => Scalar(account,
            $"SELECT accounts.start_session(NULL,'{id}',sha256('token'),false,false,accounts.login_position(){password})");
        // The older form of a sign-in brings no password. Neither it, nor none, nor another one opens a session.
        foreach (var password in new[] { "", ",NULL", ",'another'" }) Assert.Equal("invalid", await Start(password));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
        await Execute(admin, "UPDATE accounts.member SET password_hash='checked'");
        Assert.Equal("signed", await Start(",'checked'"));
    }

    [Fact]
    public async Task ANewPasswordFollowsTheRegistrationRulesWithoutSpendingTheCode()
    {
        await using var stage = await Opened();
        var (db, provider, host, admin) = stage;
        const string name = "long.listener.name", address = "long.listener@example.invalid";
        using var client = await Guest(host);
        await Post(client, "/auth/register", new { username = name, email = address, password = Pass, confirmation = Pass, adult = true }, 202);
        await Post(client, "/auth/verify-email", new { code = await provider.ReadCode() }, 204);
        Later(provider);
        await Forgot(client, 202, address);
        var code = await provider.ReadCode();
        // Rules that need no account are answered first, whatever the code, and leave it alone.
        foreach (var (password, confirmation) in new[] { ("short", "short"), (Next, Next + "!"), ("123456789012345", "123456789012345") })
            await ChangePassword(client, 422, "?", password, confirmation);
        // Only the right code learns that a password repeats the name or the address, and it stays usable.
        await ChangePassword(client, 401, Wrong(code), address);
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
        foreach (var repeat in new[] { address.ToUpperInvariant(), name.ToUpperInvariant() })
        {
            using var weak = await ChangePassword(client, 422, code, repeat);
            var words = await weak.Content.ReadAsStringAsync(Cancel);
            foreach (var secret in new[] { code, repeat }) Assert.DoesNotContain(secret, words, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Equal(1, await Scalar(admin, "SELECT attempts FROM accounts.reset"));
        // A caller that leaves a value out is refused the same way.
        await using var account = await fixture.Connect(db, "test_account");
        await Plant(admin);
        foreach (var values in new[] { "NULL,sha256('u'),sha256('e')", "'p',NULL,sha256('e')", "'p',sha256('u'),NULL" })
            Assert.Equal("weak", await Redeem(account, values));
        // A code that ran out is refused, however right it is.
        await Execute(admin, "UPDATE accounts.reset SET expires_at=now() WHERE ticket=sha256('ticket')");
        Assert.Equal("invalid", await Redeem(account));
        await ChangePassword(client, 204, code);
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.reset"));
    }

    [Theory]
    [InlineData("tr")]
    [InlineData("en")]
    [InlineData(null)]
    public async Task EachMessageSpeaksTheLanguageOfItsRequest(string? language)
    {
        await using var stage = await Opened();
        var (_, provider, host, _) = stage;
        string spoken = language ?? "en";
        using var client = await Guest(host);
        await Post(client, "/auth/register",
            new { username = "Listener", email = Listener, password = Pass, confirmation = Pass, language, adult = true }, 202);
        var first = await provider.ReadCode();
        var second = await NextCode(provider, client);
        await Post(client, "/auth/verify-email", new { code = second }, 204);
        Later(provider);
        await Forgot(client, 202, language: spoken);
        var third = await provider.ReadCode();
        Assert.Equal(
            new[] { AccessSecurity.Message(first, spoken, false), AccessSecurity.Message(second, spoken, false),
                AccessSecurity.Message(third, spoken, true) },
            provider.Mails.Select(mail => ((string)mail["subject"]!, (string)mail["text"]!)));
    }

    [Fact]
    public async Task AMessageNeedsAKnownLanguage()
    {
        await using var stage = await Opened();
        var (_, provider, host, _) = stage;
        using var client = await Guest(host);
        await Post(client, "/auth/register",
            new { username = "Listener", email = Listener, password = Pass, confirmation = Pass, language = "de", adult = true }, 422);
        await Post(client, "/auth/password/forgot", new { email = Listener }, 422);
        await Forgot(client, 422, language: "de");
        await Forgot(client, 422, "listener");
        Assert.False(provider.Attempt.Task.IsCompleted);
        // The two languages and the two kinds of message all read differently and carry their code.
        var kinds = new[] { ("tr", false), ("tr", true), ("en", false), ("en", true) }
            .Select(kind => AccessSecurity.Message("CODE2345", kind.Item1, kind.Item2)).ToArray();
        Assert.Equal(4, kinds.Distinct().Count());
        Assert.All(kinds, kind => Assert.Contains("CODE2345", kind.Text));
        // Only the Turkish messages use the letters that English does not have.
        Assert.Equal(new[] { true, true, false, false },
            kinds.Select(kind => (kind.Subject + kind.Text).Any(letter => "çğıöşü".Contains(letter))));
    }

    // Holds the body of one request back until the test lets it through, and says when the service starts to read it.
    private sealed class HeldBody(Stream inner, TaskCompletionSource reading, Task release) : Stream
    {
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) =>
            ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            reading.TrySetResult();
            await release.WaitAsync(ct);
            return await inner.ReadAsync(buffer, ct);
        }
    }

    // A member with a session, a second browser, and a reset code of the member that is ready to use.
    private sealed record Visit(HttpClient Inside, HttpClient Holder, string Code) : IDisposable
    {
        public void Dispose()
        {
            Inside.Dispose();
            Holder.Dispose();
        }
    }

    private static async Task<Visit> Entered(Stage stage)
    {
        var inside = await stage.Host.Client();
        await Signup(inside, stage.Provider);
        await Enter(inside, 204);
        await RefreshToken(inside);
        Later(stage.Provider);
        var holder = await Guest(stage.Host);
        await Forgot(holder, 202);
        return new(inside, holder, await stage.Provider.ReadCode());
    }

    [Theory]
    [InlineData(16384, 200)]
    [InlineData(16385, 413)]
    public async Task APrivateBodyIsReadWholeUpToItsLimit(int bytes, int status)
    {
        await using var stage = await Opened();
        using var visit = await Entered(stage);
        using var payload = new StringContent("{\"section\":\"profile\"}".PadRight(bytes), System.Text.Encoding.UTF8, "application/json");
        Assert.Equal(bytes, payload.Headers.ContentLength);
        using var response = await visit.Inside.PostAsync("export", payload, Cancel);
        Assert.Equal(status, (int)response.StatusCode);
    }

    [Fact]
    public async Task AnOpenEventStreamDoesNotHoldAReset()
    {
        await using var stage = await Opened();
        using var visit = await Entered(stage);
        var (inside, holder, code) = visit;
        await Execute(stage.Admin, ActivateResearch);
        var job = await CreatedJob(inside, Assert.Single(inside.DefaultRequestHeaders.GetValues("X-CSRF-Token")));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        using var response = await inside.GetAsync($"research/{job}/events", HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        response.EnsureSuccessStatusCode();
        using var stream = new StreamReader(await response.Content.ReadAsStreamAsync(timeout.Token));
        Assert.Equal($"id: {job}:1", await stream.ReadLineAsync(timeout.Token));
        // The stream takes the session anew for each look, so the reset passes and the next look ends the stream.
        await ChangePassword(holder, 204, code);
        await stream.ReadToEndAsync(timeout.Token);
        await Request(inside, HttpMethod.Get, "me", 401);
    }

    [Fact]
    public async Task ARequestWhoseBodyIsStillArrivingDoesNotHoldAReset()
    {
        var reading = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var stage = await Opened(routes: app => app.Use((context, next) =>
        {
            if (context.Request.Path == "/api/v1/export")
                context.Request.Body = new HeldBody(context.Request.Body, reading, release.Task);
            return next(context);
        }));
        using var visit = await Entered(stage);
        var (inside, holder, code) = visit;
        try
        {
            // Whoever holds a session keeps a request open by sending its body slowly.
            var slow = inside.PostAsJsonAsync("export", new { section = "profile" }, Cancel);
            await reading.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancel);
            await ChangePassword(holder, 204, code);
            release.SetResult();
            using var late = await slow;
            Assert.Equal(401, (int)late.StatusCode);
        }
        finally
        {
            release.TrySetResult();
        }
    }
}
