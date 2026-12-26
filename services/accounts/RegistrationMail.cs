using System.Globalization;
using System.Security.Cryptography;
using System.Threading.Channels;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;

namespace Catalog.Accounts;

// Mails the code of a registration and of a password reset. A request only seals a receipt into its cookie and
// queues the work. The account is looked up here, after the answer has left, so the answer is the same for
// any address.
internal sealed class RegistrationMail(AccessSecurity access, NpgsqlDataSource data,
    IDataProtectionProvider protection, TimeProvider clock) : BackgroundService
{
    // No letter or digit of this set reads as another one.
    internal const string ResetAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    private const int Life = 30 * 60, CodeLife = 10 * 60, Gap = 60;

    // A pending registration as its browser holds it. The address is sealed in this receipt and kept nowhere on
    // the server. Every address is padded to one length, so the cookie has one size.
    internal sealed record Waiting(string Identity, string Token, long Created, long Sent, string Language, string Mail);
    // `Sent` is the second sealed into the cookie. The database spaces the messages of an address by it.
    private sealed record Job(string Kind, string Mail, string Language, string Token, DateTimeOffset Queued,
        long Sent, byte[]? Login = null, string? PasswordHash = null);

    private readonly Channel<Job> queue = Channel.CreateBounded<Job>(64);
    private readonly IDataProtector pending = protection.CreateProtector("accounts.registration.v2");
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

    private string Seal(Waiting waiting) => pending.Protect(waiting.Identity + waiting.Token + Stamp(waiting.Created) +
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

    private string Identity(string name, string mail) =>
        Convert.ToHexString(access.Index("registration", name + "\n" + mail));

    // Seconds that a registration of this browser's pending address under another name still has to wait. Its
    // message would not leave within the minute, and the code that did leave belongs to the first name.
    internal int RegisterWait(string? receipt, string name, string mail) =>
        Pending(receipt) is { } last && last.Mail == mail && last.Identity != Identity(name, mail) ? Wait(last.Sent) : 0;

    // Hands one message to the queue. Answers the second it was asked for, or nothing when the queue is full.
    private long? Queue(string kind, string mail, string language, string token, byte[]? login = null, string? hash = null)
    {
        var now = clock.GetUtcNow();
        long sent = now.ToUnixTimeSeconds();
        return queue.Writer.TryWrite(new Job(kind, mail, language, token, now, sent, login, hash)) ? sent : null;
    }

    internal string? Enqueue(string name, string mail, string hash, string language, string? receipt)
    {
        // Keep the first code usable on a quick retry. Never carry it to another identity.
        var identity = Identity(name, mail);
        var previous = Pending(receipt) is { } last && last.Identity == identity ? last : null;
        string token = previous?.Token ?? AccessSecurity.RandomToken();
        if (Queue("register", mail, language, token, access.Index("username", name), hash) is not { } sent) return null;
        // Within its minute the retry does not replace the pending registration, so the receipt keeps its start.
        long created = previous != null && Wait(previous.Sent) > 0 ? previous.Created : sent;
        return Seal(new(identity, token, created, sent, language, mail));
    }

    // The new receipt carries the time of this message and ends when the first one would have.
    internal (string Receipt, int Seconds)? Renew(Waiting waiting)
    {
        if (Queue("renew", waiting.Mail, waiting.Language, waiting.Token) is not { } sent) return null;
        return (Seal(waiting with { Sent = sent }), (int)(waiting.Created + Life - sent));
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

    internal string? Forget(string mail, string language)
    {
        string token = AccessSecurity.RandomToken();
        return Queue("reset", mail, language, token) is { } sent ? resets.Protect(Address(mail) + token + Stamp(sent)) : null;
    }

    // The ticket of the pending reset and the digest of a code as it was mailed to this browser.
    internal (byte[] Ticket, byte[] Code)? ResetProof(string? receipt, string code) =>
        Reset(receipt) is { } last
            ? (AccountSession.Digest(last.Token), access.Index("reset", last.Token + code)) : null;

    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        Parallel.ForEachAsync(queue.Reader.ReadAllAsync(stoppingToken),
            new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = stoppingToken },
            async (job, ct) =>
            {
                try
                {
                    if (clock.GetUtcNow() - job.Queued > TimeSpan.FromSeconds(30) ||
                        !await Deliver(job, ct)) AccessSecurity.DeliveryFailed();
                }
                catch (Exception error) when (error is HttpRequestException or OperationCanceledException
                    or NpgsqlException or TimeoutException)
                {
                    AccessSecurity.DeliveryFailed();
                }
            });

    private async Task<bool> Deliver(Job job, CancellationToken ct)
    {
        bool reset = job.Kind == "reset";
        string code = reset ? RandomNumberGenerator.GetString(ResetAlphabet, 8)
            : RandomNumberGenerator.GetInt32(100000000).ToString("D8", CultureInfo.InvariantCulture);
        await using var cmd = data.CreateCommand("SELECT accounts." + job.Kind switch
        {
            "register" => "reserve_registration($1,$2,$3,$4,$5,$6)",
            "renew" => "renew_registration($1,$2,$3)",
            _ => "reserve_reset($1,$2,$3,$4)"
        } + " WHERE row_security_active('accounts.collection')");
        cmd.Parameters.AddWithValue(AccountSession.Digest(job.Token));
        if (job.Login != null) cmd.Parameters.AddWithValue(job.Login);
        if (job.Kind != "renew") cmd.Parameters.AddWithValue(access.Index("email", job.Mail));
        if (job.PasswordHash != null) cmd.Parameters.AddWithValue(job.PasswordHash);
        cmd.Parameters.AddWithValue(access.Index(reset ? "reset" : "register", job.Token + code));
        cmd.Parameters.AddWithValue(job.Sent);
        // False is an address that gets no message: it has an account already, none to reset, no pending row, or
        // a message less than a minute old. A row whose message failed stays, so a new code can still reach it.
        return await cmd.ExecuteScalarAsync(ct) is bool kept && (!kept || await access.Send(job.Mail, code, job.Language, reset, ct));
    }
}
