using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json.Nodes;
using Catalog.Accounts;
using Xunit;
using static Catalog.Tests.DatabaseFixture;

namespace Catalog.Tests;

// The setting is judged without a database, so these two start none.
public sealed class RegistrationSettingTests
{
    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("open", true)]
    [InlineData("Open", false)]
    [InlineData(" open", false)]
    [InlineData("true", false)]
    [InlineData("closed", false)]
    public void OnlyTheExactWordOpensNewAccounts(string? setting, bool open) =>
        Assert.Equal(open, AccessOptions.Open(setting));

    [Fact]
    public void AServiceThatIsToldNothingKeepsNewAccountsClosed() =>
        Assert.False(new AccessOptions(new byte[32]).Registration);
}

public sealed partial class CatalogTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TheCommandOpensOneAccountAndAClosedServiceOpensNone(bool open)
    {
        string db = await Published(), connection = fixture.Connection(db, "test_account");
        using var provider = new LocalAccess { Closed = !open };
        await using var admin = await fixture.Connect(db);
        var settings = new Dictionary<string, string?> { ["ACCOUNT_DATABASE"] = connection, ["ACCOUNT_INDEX_KEY"] = provider.IndexKey };
        Task<(int Code, string Said)> Command(string typed, params string[] args) => Send(Encoding.UTF8.GetBytes(typed), args);
        async Task<(int Code, string Said)> Send(byte[] typed, params string[] args)
        {
            var said = new StringWriter();
            int code = await FirstAccount.Run(args, settings.GetValueOrDefault, new MemoryStream(typed), said, Cancel);
            return (code, said.ToString().Trim());
        }
        Task<object?> Members() => Scalar(admin, "SELECT count(*) FROM accounts.member");

        // Nothing opens without the two words, with a password that a registration would refuse, or without the key.
        Assert.Equal(2, (await Command(Pass, "account", "keeper")).Code);
        Assert.Equal(2, (await Command(Pass, "member", "keeper", "keeper@example.invalid")).Code);
        Assert.Equal(2, (await Command("too short", "account", "keeper", "keeper@example.invalid")).Code);
        Assert.Equal(2, (await Command("", "account", "keeper", "keeper@example.invalid")).Code);
        Assert.Equal(2, (await Command(Pass, "account", "o", "keeper@example.invalid")).Code);
        Assert.Equal(2, (await Command(Pass, "account", "keeper", "keeper")).Code);
        settings["ACCOUNT_INDEX_KEY"] = "short";
        Assert.Equal(2, (await Command(Pass, "account", "keeper", "keeper@example.invalid")).Code);
        settings["ACCOUNT_INDEX_KEY"] = provider.IndexKey;
        Assert.Equal(0L, await Members());

        var opened = await Command(Pass + "\nsecond line", "account", " Keeper ", "Keeper@example.invalid");
        Assert.Equal(0, opened.Code);
        Assert.StartsWith("Account opened: ", opened.Said);
        var id = Guid.Parse(opened.Said.Split(' ')[^1]);
        Assert.Equal(id, await Scalar(admin, "SELECT id FROM accounts.member"));
        // The answer names the account by its number alone.
        foreach (var word in new[] { Pass, "keeper", "Keeper", "example" }) Assert.DoesNotContain(word, opened.Said);
        // A second run opens no second account, under the same words or under half of them.
        Assert.Equal((0, "The account exists already: " + id), await Command(Pass, "account", "keeper", "keeper@example.invalid"));
        Assert.Equal((0, "The account exists already: " + id), await Command("Another phrase of 2026!", "account", "KEEPER", "KEEPER@example.invalid"));
        Assert.Equal((1, "The name or the address belongs to another account."), await Command(Pass, "account", "keeper", "other@example.invalid"));
        Assert.Equal((1, "The name or the address belongs to another account."), await Command(Pass, "account", "other", "keeper@example.invalid"));
        Assert.Equal(1L, await Members());
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));

        await using var host = new AccountHost(connection, 2, provider.Configure);
        using var client = await host.Client();
        var options = await client.GetFromJsonAsync<JsonNode>("/auth/session", Cancel);
        Assert.Equal(open, (bool)options!["registration"]!);
        // Google sign-in is configured here. A first sign-in with it is a registration, so it goes with it.
        Assert.Equal(open, (bool)options["google"]!);
        using (var google = await client.GetAsync("/auth/google", Cancel)) Assert.Equal(open ? 302 : 503, (int)google.StatusCode);

        // Sign-in stays: the account of the command enters with its name or its address, and the second password never did.
        await RefreshToken(client);
        await Post(client, "/auth/login", new { identifier = "keeper", password = "Another phrase of 2026!" }, 401);
        await Post(client, "/auth/login", new { identifier = "keeper@example.invalid", password = Pass }, 204);
        Assert.Equal("free", (string?)(await Request(client, HttpMethod.Get, "me", 200))!["plan"]);
        // The owner of the database gives that account a paid year with the documented statement.
        Assert.Equal(204, await Scalar(admin, $"""
            SELECT membership.apply_event(gen_random_uuid(),sha256('first account'),membership.enroll('{id}'),1,'paid','yearly',
                date_trunc('second',now())+interval '365 days',date_trunc('second',now()))
            """));
        Assert.Equal("premium", (string?)(await Request(client, HttpMethod.Get, "me", 200))!["plan"]);

        // A closed service has no way to a new account: the form, a new code and a mailed code all end at 404.
        // The visitor is another person than the account above. An address that has an account gets no message.
        using var guest = await host.Client();
        await RefreshToken(guest);
        using var form = await Post(guest, "/auth/register", RegistrationBody(), open ? 202 : 404);
        using var again = await Post(guest, "/auth/register/resend", new { }, open ? 429 : 404);
        using var proof = await Post(guest, "/auth/verify-email", new { code = "00000000" }, open ? 401 : 404);
        if (open) await provider.ReadCode();
        Assert.Equal(1L, await Members());
        Assert.Equal(open ? 1L : 0L, await Scalar(admin, "SELECT count(*) FROM accounts.registration"));
    }

    // The command reads bytes and the form sends UTF-8. Both have to name the same password.
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task APasswordWithTurkishLettersOpensTheAccountOfTheCommand(bool marked)
    {
        const string password = "\u015eeftali \u011f\u0131c\u0131rt\u0131s\u0131 2026";
        string db = await Published(), connection = fixture.Connection(db, "test_account");
        using var provider = new LocalAccess { Closed = true };
        var settings = new Dictionary<string, string?> { ["ACCOUNT_DATABASE"] = connection, ["ACCOUNT_INDEX_KEY"] = provider.IndexKey };
        Task<int> Send(byte[] typed) => FirstAccount.Run(["account", "listener", "listener@example.invalid"], settings.GetValueOrDefault,
            new MemoryStream(typed), new StringWriter(), Cancel);
        // The same words in the Turkish code page of Windows are no UTF-8. They open nothing.
        Assert.Equal(2, await Send([0xDE, .. "eftali "u8, 0xF0, 0xFD, (byte)'c', 0xFD, .. "rt"u8, 0xFD, (byte)'s', 0xFD, .. " 2026"u8]));
        // An editor may begin the file with a byte order mark. It is no part of the password.
        Assert.Equal(0, await Send([.. marked ? Encoding.UTF8.Preamble : [], .. Encoding.UTF8.GetBytes(password + "\r\n")]));

        await using var host = new AccountHost(connection, configure: provider.Configure);
        using var client = await host.Client();
        await RefreshToken(client);
        await Post(client, "/auth/login", new { identifier = "listener", password }, 204);
    }

    // The visitor left for Google while new accounts were open and returns after the service closed them.
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ARegistrationBegunBeforeTheServiceClosedOpensNoAccount(bool closes)
    {
        string db = await Published(), connection = fixture.Connection(db, "test_account");
        using var key = RSA.Create(2048);
        var request = new CertificateRequest("CN=local", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        using var cert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1), DateTimeOffset.UtcNow.AddHours(1));
        using var provider = new LocalAccess { Ring = Directory.CreateTempSubdirectory(), Certificate = cert };
        await using var admin = await fixture.Connect(db);
        Uri redirect;
        string cookies;
        await using (var before = new AccountHost(connection, configure: provider.Configure,
            routes: app => WebGateway.Map(app, "http://127.0.0.1:1", "http://127.0.0.1:2")))
        {
            using var client = await before.Client();
            var csrf = (string)(await client.GetFromJsonAsync<JsonNode>("/auth/session", Cancel))!["csrfToken"]!;
            using var form = new FormUrlEncodedContent(new Dictionary<string, string>
                { ["__RequestVerificationToken"] = csrf, ["web"] = "true", ["registerLanguage"] = "tr", ["adult"] = "true" });
            using var challenge = await client.PostAsync("/auth/google", form, Cancel);
            Assert.Equal(302, (int)challenge.StatusCode);
            redirect = challenge.Headers.Location!;
            cookies = string.Join("; ", challenge.Headers.GetValues("Set-Cookie").Select(cookie => cookie.Split(';')[0]));
        }
        provider.Closed = closes;
        await using var after = new AccountHost(connection, configure: provider.Configure);
        using var returning = await after.Client();
        returning.DefaultRequestHeaders.Add("Cookie", cookies);
        using var answer = await returning.GetAsync(after.Callback(redirect, "newcomer"), Cancel);
        // The open service is the control: the same return opens the account.
        Assert.Equal(closes ? 401 : 302, (int)answer.StatusCode);
        Assert.Equal(closes ? 0L : 1L, await Scalar(admin, "SELECT count(*) FROM accounts.member"));
        Assert.Equal(0L, await Scalar(admin, "SELECT count(*) FROM accounts.session"));
    }
}
