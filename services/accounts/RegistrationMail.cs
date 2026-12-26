using System.Globalization;
using System.Security.Cryptography;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;

namespace Catalog.Accounts;

// Mails the code of a registration and of a password reset. The request that asks for a message waits for it, so
// its answer says whether the message left.
internal sealed class RegistrationMail(AccessSecurity access, NpgsqlDataSource data,
    IDataProtectionProvider protection, TimeProvider clock)
{
    // No letter or digit of this set reads as another one.
    internal const string ResetAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    internal const int Gap = 60;
    private const int Life = 30 * 60, CodeLife = 10 * 60;

    // A pending registration as its browser holds it: the key of its username and its address. The address is sealed
    // in this receipt and kept nowhere on the server. Every address is padded to one length, so the cookie has one
    // size.
    internal sealed record Waiting(string Name, string Token, long Created, long Sent, string Language, string Mail);

    /// <summary>What became of a message: the receipt for its browser, or none. Without one the address was mailed less
    /// than a minute ago, or the message did not leave.</summary>
    internal sealed record Posted(string? Receipt, int Seconds, bool Early = false);
    private static readonly Posted Failed = new(null, 0), Early = new(null, 0, true);

    private readonly SemaphoreSlim slots = new(4);
    private readonly IDataProtector pending = protection.CreateProtector("accounts.registration.v3");
    private readonly IDataProtector resets = protection.CreateProtector("accounts.reset.v1");
    private long Now => clock.GetUtcNow().ToUnixTimeSeconds();
    private static string Stamp(long seconds) => seconds.ToString("D10", CultureInfo.InvariantCulture);
    private static bool Stamp(string text, int at, out long seconds) =>
        long.TryParse(text.AsSpan(at, 10), NumberStyles.None, CultureInfo.InvariantCulture, out seconds);

    private static string? Open(IDataProtector seal, string? receipt, int length)
    {
        if (string.IsNullOrEmpty(receipt) || receipt.Length > 1024) return null;
        try { return seal.Unprotect(receipt) is { } text && text.Length == length ? text : null; }
        catch (CryptographicException) { return null; }
    }

    private string Seal(Waiting waiting) => pending.Protect(waiting.Name + waiting.Token + Stamp(waiting.Created) +
        Stamp(waiting.Sent) + waiting.Language + waiting.Mail.PadRight(254));

    // A receipt stops counting thirty minutes after its registration was sent, whatever happened since.
    internal Waiting? Pending(string? receipt)
    {
        if (Open(pending, receipt, 404) is not { } text || !Stamp(text, 128, out long created) ||
            !Stamp(text, 138, out long sent)) return null;
        long age = Now - created;
        return age < 0 || age >= Life ? null :
            new(text[..64], text[64..128], created, sent, text[148..150], text[150..].TrimEnd());
    }

    // Seconds left before this browser may ask for another message, counted from the last one.
    internal int Wait(long sent) => (int)Math.Clamp(sent + Gap - Now, 0, Gap);

    private string Name(string name) => Convert.ToHexString(access.Index("username", name));

    // Seconds that a registration of this browser's pending address under another name still has to wait. Its
    // message would not leave within the minute, and the code that did leave belongs to the first name.
    internal int RegisterWait(string? receipt, string name, string mail) =>
        Pending(receipt) is { } last && last.Mail == mail && last.Name != Name(name) ? Wait(last.Sent) : 0;

    internal async Task<Posted> Register(string name, string mail, string hash, string language, string? receipt)
    {
        // Keep the first code usable on a quick retry. Never carry it to another identity.
        var key = Name(name);
        var previous = Pending(receipt) is { } last && last.Name == key && last.Mail == mail ? last : null;
        string token = previous?.Token ?? AccessSecurity.RandomToken();
        var (left, sent) = await Deliver("register", mail, language, token, Convert.FromHexString(key), hash);
        if (left == null) return Failed;
        if (left == true) return new(Seal(new(key, token, sent, sent, language, mail)), Life);
        // The code that left within the minute belongs to this browser, so it goes on with that one.
        return previous != null && Wait(previous.Sent) > 0 ? new(Seal(previous), (int)(previous.Created + Life - Now)) : Early;
    }

    // The new receipt carries the time of this message and ends when the first one would have.
    internal async Task<Posted> Renew(Waiting waiting)
    {
        var (left, sent) = await Deliver("renew", waiting.Mail, waiting.Language, waiting.Token);
        return left == null ? Failed : left == false ? Early :
            new(Seal(waiting with { Sent = sent }), (int)(waiting.Created + Life - sent));
    }

    internal async Task<bool> Confirm(string? receipt, string code, CancellationToken ct)
    {
        if (Pending(receipt) is not { } waiting) return false;
        await using var cmd = data.CreateCommand(
            "SELECT accounts.verify_registration($1,$2) WHERE row_security_active('accounts.collection')");
        cmd.Parameters.AddWithValue(AccountSession.Digest(waiting.Token));
        cmd.Parameters.AddWithValue(access.Index("register", waiting.Token + code));
        return await cmd.ExecuteScalarAsync(ct) is true;
    }

    // A reset receipt names its address only by a keyed digest, and lives as long as its code.
    private (string Identity, string Token, long Sent)? Reset(string? receipt)
    {
        if (Open(resets, receipt, 138) is not { } text || !Stamp(text, 128, out long sent)) return null;
        long age = Now - sent;
        return age < 0 || age >= CodeLife ? null : (text[..64], text[64..128], sent);
    }

    private string Address(string mail) => Convert.ToHexString(access.Index("reset-address", mail));

    // Only a second message to the same address from this browser waits. Another address starts at once.
    internal int ResetWait(string? receipt, string mail) =>
        Reset(receipt) is { } last && last.Identity == Address(mail) ? Wait(last.Sent) : 0;

    internal async Task<Posted> Forget(string mail, string language)
    {
        string token = AccessSecurity.RandomToken();
        var (left, sent) = await Deliver("reset", mail, language, token);
        return left == null ? Failed : left == false ? Early : new(resets.Protect(Address(mail) + token + Stamp(sent)), CodeLife);
    }

    // The ticket of the pending reset and the digest of a code as it was mailed to this browser.
    internal (byte[] Ticket, byte[] Code)? ResetProof(string? receipt, string code) =>
        Reset(receipt) is { } last
            ? (AccountSession.Digest(last.Token), access.Index("reset", last.Token + code)) : null;

    // True is a message that left, false an address that was mailed less than a minute ago, and nothing a message
    // that did not leave. The second is the one it was asked for. The visitor may close the page meanwhile, so the
    // work ends with its own limits and not with the request: two seconds for a place, seven for the provider.
    private async Task<(bool? Left, long Sent)> Deliver(string kind, string mail, string language, string token,
        byte[]? login = null, string? hash = null)
    {
        // The second is sealed into the cookie as well. The database spaces the messages of an address by it.
        long sent = Now;
        var address = access.Index("email", mail);
        bool entered = false, reserved = false;
        try
        {
            if (entered = await slots.WaitAsync(TimeSpan.FromSeconds(2)))
            {
                using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(7));
                bool reset = kind == "reset";
                string code = reset ? RandomNumberGenerator.GetString(ResetAlphabet, 8)
                    : RandomNumberGenerator.GetInt32(100000000).ToString("D8", CultureInfo.InvariantCulture);
                if (await Reserve(kind, address, token, code, login, hash, sent, limit.Token) is { } kept)
                {
                    if (!kept) return (false, sent);
                    reserved = true;
                    if (await access.Send(mail, code, language, reset, limit.Token)) return (true, sent);
                }
            }
        }
        catch (Exception error) when (Outage(error)) { }
        finally
        {
            if (entered) slots.Release();
        }
        AccessSecurity.DeliveryFailed();
        if (reserved) await Release(address, sent);
        return (null, sent);
    }

    // Gives the address its minute back. Only the asking that took the minute may do this. Without the database the
    // address waits it out.
    private async Task Release(byte[] address, long sent)
    {
        try
        {
            using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(1));
            await using var cmd = data.CreateCommand("SELECT accounts.mail_failed($1,$2)");
            cmd.Parameters.AddWithValue(address);
            cmd.Parameters.AddWithValue(sent);
            await cmd.ExecuteNonQueryAsync(limit.Token);
        }
        catch (Exception error) when (Outage(error)) { }
    }

    private static bool Outage(Exception error) =>
        error is HttpRequestException or OperationCanceledException or NpgsqlException or TimeoutException;

    // False is an address that was mailed less than a minute ago, or whose account came or went since the request
    // looked.
    private async Task<bool?> Reserve(string kind, byte[] address, string token, string code, byte[]? login, string? hash,
        long sent, CancellationToken ct)
    {
        await using var cmd = data.CreateCommand("SELECT accounts." + kind switch
        {
            "register" => "reserve_registration($1,$2,$3,$4,$5,$6)",
            "renew" => "renew_registration($1,$2,$3)",
            _ => "reserve_reset($1,$2,$3,$4)"
        } + " WHERE row_security_active('accounts.collection')");
        cmd.Parameters.AddWithValue(AccountSession.Digest(token));
        if (login != null) cmd.Parameters.AddWithValue(login);
        if (kind != "renew") cmd.Parameters.AddWithValue(address);
        if (hash != null) cmd.Parameters.AddWithValue(hash);
        cmd.Parameters.AddWithValue(access.Index(kind == "reset" ? "reset" : "register", token + code));
        cmd.Parameters.AddWithValue(sent);
        return await cmd.ExecuteScalarAsync(ct) as bool?;
    }
}
