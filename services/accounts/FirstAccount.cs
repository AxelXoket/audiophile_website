using System.Security.Cryptography;
using System.Text;
using Npgsql;

namespace Catalog.Accounts;

// Opens an account from the command line, for a service that keeps new accounts closed. The password comes on
// standard input, so it reaches no argument list, no shell history and no log. The account goes through the two
// steps of a registration in one transaction: a failure leaves nothing behind.
internal static class FirstAccount
{
    internal static async Task<int> Run(string[] args, Func<string, string?> setting, Stream input, TextWriter output,
        CancellationToken ct)
    {
        if (args is not ["account", var typedName, var typedMail])
        {
            output.WriteLine("Usage: account <username> <email>. The password is read from standard input.");
            return 2;
        }
        byte[] key;
        try { key = Convert.FromBase64String(setting("ACCOUNT_INDEX_KEY") ?? ""); }
        catch (FormatException) { key = []; }
        if (key.Length != 32 || setting("ACCOUNT_DATABASE") is not { Length: > 0 } database ||
            AccountDatabase.Configure(database) is not { } connection)
        {
            output.WriteLine("Configure the account database and the index key of the service.");
            return 2;
        }
        string name = typedName.Trim().ToLowerInvariant(), mail = typedMail.Trim().ToLowerInvariant();
        // The sign-in form sends UTF-8, and a console on Windows reads in a code page of its own. Read the bytes as UTF-8
        // and refuse any other form, or a password with a letter outside ASCII would never match.
        string password;
        using (var reader = new StreamReader(input, new UTF8Encoding(false, throwOnInvalidBytes: true)))
            try { password = await reader.ReadLineAsync(ct) ?? ""; }
            catch (DecoderFallbackException) { password = ""; }
        if (!AccessEndpoints.ValidAccount(name, mail, password))
        {
            output.WriteLine("The name, the address or the password does not meet the rules of a registration.");
            return 2;
        }
        byte[] login = AccessSecurity.Index(key, "username", name), address = AccessSecurity.Index(key, "email", mail);
        await using var data = NpgsqlDataSource.Create(connection.ConnectionString);
        await using var link = await data.OpenConnectionAsync(ct);
        await using var work = await link.BeginTransactionAsync(ct);
        // The same guard as the service: a login that skips row security opens nothing.
        async Task<object?> Ask(string call, params object[] values)
        {
            await using var command = new NpgsqlCommand("SELECT " + call + " WHERE row_security_active('accounts.collection')", link, work);
            foreach (var value in values) command.Parameters.AddWithValue(value);
            return await command.ExecuteScalarAsync(ct);
        }
        var named = await Ask("(SELECT id FROM accounts.lookup($1))", login);
        var mailed = await Ask("(SELECT id FROM accounts.lookup($1))", address);
        if (named is Guid known && Equals(named, mailed))
        {
            output.WriteLine("The account exists already: " + known);
            return 0;
        }
        if (named is Guid || mailed is Guid)
        {
            output.WriteLine("The name or the address belongs to another account.");
            return 1;
        }
        string token = AccessSecurity.RandomToken();
        byte[] ticket = AccountSession.Digest(token), code = AccessSecurity.Index(key, "register", token + RandomNumberGenerator.GetHexString(16));
        if (await Ask("accounts.reserve_registration($1,$2,$3,$4,$5,$6)", ticket, login, address, AccessSecurity.Hash(password), code,
                DateTimeOffset.UtcNow.ToUnixTimeSeconds()) is not true ||
            await Ask("accounts.verify_registration($1,$2)", ticket, code) is not true ||
            await Ask("(SELECT id FROM accounts.lookup($1))", login) is not Guid opened)
        {
            output.WriteLine("The account was not opened.");
            return 1;
        }
        await work.CommitAsync(ct);
        output.WriteLine("Account opened: " + opened);
        return 0;
    }
}
