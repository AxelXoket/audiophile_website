using System.Buffers.Binary;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Catalog.Accounts;

public sealed record AccessOptions(byte[] Key, string? MailKey = null, string? Sender = null,
    string? SiteKey = null, string? ChallengeKey = null, System.Net.IPNetwork[]? RiskNetworks = null,
    IPAddress? Edge = null, bool Registration = false)
{
    /// <summary>A setting opens something only with the exact word "open". A missing or any other value keeps it closed.</summary>
    public static bool Open(string? setting) => setting == "open";
}

public sealed class AccessSecurity(AccessOptions options, NpgsqlDataSource database, TimeProvider clock,
    IDataProtectionProvider protection, IHttpClientFactory clients, Uri origin)
{
    private static readonly PasswordHasher<object> Passwords =
        new(Options.Create(new PasswordHasherOptions { IterationCount = 220000 }));
    private static readonly System.Diagnostics.Metrics.Meter Metrics = new("Catalog.Accounts");
    private static readonly System.Diagnostics.Metrics.Counter<long> Failures =
        Metrics.CreateCounter<long>("registration.delivery_failures");
    internal static void DeliveryFailed() => Failures.Add(1);
    internal bool MailEnabled => !string.IsNullOrWhiteSpace(options.MailKey) && !string.IsNullOrWhiteSpace(options.Sender);
    internal readonly SemaphoreSlim Hashing = new(Math.Clamp(Environment.ProcessorCount / 2, 2, 16));
    private readonly string dummy = Passwords.HashPassword(new object(), RandomToken());
    private readonly IDataProtector factors = protection.CreateProtector("accounts.totp.v1");
    internal readonly ITimeLimitedDataProtector Setup =
        protection.CreateProtector("accounts.enrollment.v1").ToTimeLimitedDataProtector();
    internal static string RandomToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    internal byte[] Index(string purpose, string text) => Index(options.Key, purpose, text);
    internal static byte[] Index(byte[] key, string purpose, string text) =>
        HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(purpose + "\n" + text));
    internal static string Hash(string password) => Passwords.HashPassword(new object(), password);
    internal byte[] Protect(byte[] secret) => factors.Protect(secret);
    internal long? Verify(byte[] encrypted, string? code) =>
        Authenticator.Match(factors.Unprotect(encrypted), code, clock.GetUtcNow());

    internal async Task<string?> Password(string password, bool create, string? stored, CancellationToken ct)
    {
        if (!await Hashing.WaitAsync(0, ct)) return null;
        try
        {
            if (create) return Hash(password);
            var checkedPassword = Passwords.VerifyHashedPassword(this, stored ?? dummy, password);
            return checkedPassword == PasswordVerificationResult.Failed || stored == null ? "" : stored;
        }
        finally { Hashing.Release(); }
    }

    // A reached limit names the whole ten-minute window of accounts.hit. The wait is the same for the network
    // and the identifier limit and for any identifier, so it tells nothing about an account. A busy server
    // asks for a second. A second message to one address names the rest of its minute.
    internal static IResult Limited(HttpContext http, int seconds = 600)
    {
        http.Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
        return Results.Problem(statusCode: 429);
    }

    internal async Task<int> Hit(string kind, string value, CancellationToken ct)
    {
        await using var cmd = database.CreateCommand("SELECT accounts.hit($1)");
        cmd.Parameters.AddWithValue(Index(kind, value));
        return await cmd.ExecuteScalarAsync(ct) is int n ? n : int.MaxValue;
    }

    // A request without a place for a challenge answer passes `challenge: false` and is held by the counts alone.
    internal async Task<IResult?> Check(HttpContext http, string action, string? token, string? login = null,
        bool challenge = true)
    {
        var ct = http.RequestAborted;
        var peer = http.Connection.RemoteIpAddress;
        if (peer?.IsIPv4MappedToIPv6 == true) peer = peer.MapToIPv4();
        bool edge = peer != null && peer.Equals(options.Edge);
        var headers = http.Request.Headers;
        if (edge && !IPAddress.TryParse(headers["X-Client-IP"].ToString(), out peer))
            return Results.Problem(statusCode: 503);
        if (peer == null) return Results.Problem(statusCode: 503);
        if (peer.IsIPv4MappedToIPv6) peer = peer.MapToIPv4();
        var ip = peer.ToString();
        var network = peer.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6
            ? Convert.ToHexString(peer.GetAddressBytes().AsSpan(0, 8)) : ip;
        // The messages to one address count on two sides: a registration with its new codes, and resets. A
        // registered address gets no registration message and any other address no reset message, so only an
        // address that is confirmed inside the window gets both, and neither side can use up the other.
        bool mail = action is "register" or "forgot";
        int count = await Hit(action + "/net", network, ct);
        if (count == int.MaxValue) return Results.Problem(statusCode: 503);
        if (count > (mail ? 12 : 60)) return Limited(http);
        // Anyone may ask for a message to any address. Each asking is counted, and a request that is refused
        // for a missing challenge spends none of the four messages. A new code has no challenge and spends one
        // of the four registration messages of its address.
        int identity = login == null || !challenge ? 0 : await Hit(mail ? "mail/seen" : action + "/login", login, ct);
        if (!mail && identity > 20) return Limited(http);
        async Task<IResult?> Spend() => mail && await Hit(action + "/mail", login!, ct) > 4 ? Limited(http) : null;
        bool suspect = edge ? headers["X-Network-Risk"].ToString() != "clear" :
            headers.ContainsKey("Forwarded") || headers.ContainsKey("Via") ||
            headers.ContainsKey("X-Forwarded-For") || headers.ContainsKey("X-Network-Risk") ||
            (options.RiskNetworks is not { Length: > 0 } && !IPAddress.IsLoopback(peer));
        if (!challenge || (!suspect && options.RiskNetworks?.Any(r => r.Contains(peer)) != true &&
            count <= (mail ? 2 : 5) && identity <= (mail ? 2 : 3)))
        {
            // Requests without a challenge spend three of the four messages at most. The fourth is kept for a
            // request that solved one, so an address cannot be used up without a challenge. A request with no
            // place for an answer waits out the window.
            if (!mail || await Hit(action + "/open", login!, ct) <= 3) return await Spend();
            if (!challenge) return Limited(http);
        }

        if (string.IsNullOrWhiteSpace(options.SiteKey) || string.IsNullOrWhiteSpace(options.ChallengeKey))
            return Results.Problem(statusCode: 503);
        IResult Required() => Results.Problem(statusCode: 403, extensions: new Dictionary<string, object?>
        {
            ["code"] = "captcha_required", ["siteKey"] = options.SiteKey, ["action"] = action
        });
        if (string.IsNullOrWhiteSpace(token) || token.Length > 2048) return Required();
        using var client = clients.CreateClient("access");
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
            { ["secret"] = options.ChallengeKey, ["response"] = token });
        using var response = await client.PostAsync("https://challenges.cloudflare.com/turnstile/v0/siteverify", form, ct);
        if (!response.IsSuccessStatusCode) return Results.Problem(statusCode: 503);
        using var result = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
        var json = result.RootElement;
        if (json.ValueKind != JsonValueKind.Object ||
            !json.TryGetProperty("success", out var ok) || ok.ValueKind != JsonValueKind.True ||
            !json.TryGetProperty("hostname", out var host) || host.ValueKind != JsonValueKind.String ||
            !host.ValueEquals(origin.IdnHost) ||
            !json.TryGetProperty("action", out var verb) || verb.ValueKind != JsonValueKind.String ||
            !verb.ValueEquals(action) ||
            !json.TryGetProperty("challenge_ts", out var time) || time.ValueKind != JsonValueKind.String ||
            !time.TryGetDateTimeOffset(out var issued) ||
            (clock.GetUtcNow() - issued).TotalSeconds is < 0 or >= 300 ||
            await Hit("captcha", token, ct) != 1) return Required();
        return await Spend();
    }

    // Both messages in both languages. English answers every language but Turkish.
    internal static (string Subject, string Text) Message(string code, string language, bool reset) =>
        (reset, language) switch
        {
            (false, "tr") => ("E-postanı doğrula",
                $"Doğrulama kodun {code}. 10 dakika geçerli. Bu kodu kimseyle paylaşma."),
            (false, _) => ("Verify your email",
                $"Your verification code is {code}. It expires in 10 minutes. Do not share this code."),
            (true, "tr") => ("Parolanı sıfırla", $"Parola sıfırlama kodun {code}. 10 dakika geçerli. " +
                "Bunu sen istemediysen bu iletiyi yok say. Bu kodu kimseyle paylaşma."),
            (true, _) => ("Reset your password", $"Your password reset code is {code}. It expires in 10 minutes. " +
                "If you did not ask for it, ignore this message. Do not share this code.")
        };

    internal async Task<bool> Send(string address, string code, string language, bool reset, CancellationToken ct)
    {
        var (subject, text) = Message(code, language, reset);
        if (string.IsNullOrWhiteSpace(options.MailKey) || string.IsNullOrWhiteSpace(options.Sender)) return false;
        using var client = clients.CreateClient("access");
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.resend.com/emails");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", options.MailKey);
        request.Content = JsonContent.Create(new
        {
            from = options.Sender, to = new[] { address }, subject, text
        });
        using var response = await client.SendAsync(request, ct);
        return response.IsSuccessStatusCode;
    }
}

public static class Authenticator
{
    public static string Base32(ReadOnlySpan<byte> secret)
    {
        const string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        var result = new StringBuilder();
        int bits = 0, buffer = 0;
        foreach (byte b in secret)
        {
            buffer = (buffer << 8) | b;
            bits += 8;
            while (bits >= 5) result.Append(alphabet[(buffer >> (bits -= 5)) & 31]);
        }
        if (bits > 0) result.Append(alphabet[(buffer << (5 - bits)) & 31]);
        return result.ToString();
    }

    // The moving counter is consumed atomically by PostgreSQL, including across replicas.
    public static long? Match(byte[] key, string? code, DateTimeOffset now)
    {
        if (code is not { Length: 6 } || !code.All(char.IsAsciiDigit)) return null;
        long current = now.ToUnixTimeSeconds() / 30;
        Span<byte> counter = stackalloc byte[8];
        var supplied = Encoding.ASCII.GetBytes(code);
        long? match = null;
        for (long step = current - 1; step <= current + 1; step++)
        {
            BinaryPrimitives.WriteInt64BigEndian(counter, step);
            byte[] mac = HMACSHA1.HashData(key, counter);
            int number = BinaryPrimitives.ReadInt32BigEndian(mac.AsSpan(mac[^1] & 15)) & int.MaxValue;
            var expected = (number % 1000000).ToString("D6", CultureInfo.InvariantCulture);
            if (CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), supplied)) match = step;
        }
        return match;
    }
}
