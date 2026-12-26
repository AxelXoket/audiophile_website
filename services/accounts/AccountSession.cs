using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Antiforgery;
using Npgsql;

namespace Catalog.Accounts;

public sealed class AccountSession(NpgsqlDataSource data, IAntiforgery antiforgery)
{
    public NpgsqlConnection Connection { get; private set; } = null!;
    public bool Premium { get; private set; }
    public byte[] TokenHash { get; private set; } = [];

    public static byte[] Digest(string token) => SHA256.HashData(Encoding.UTF8.GetBytes(token));

    public async ValueTask<object?> Authorize(EndpointFilterInvocationContext context,
        EndpointFilterDelegate next, bool premiumOnly, bool closing)
    {
        var http = context.HttpContext;
        var cancel = http.RequestAborted;
        if (http.User.FindFirstValue(ClaimTypes.NameIdentifier) is not { } token)
            return Results.Problem(statusCode: 401);

        // A session tag detects a cookie change between reads without exposing the session identifier.
        const string header = "X-Session-Scope";
        var supplied = http.Request.Headers[header];
        bool bind = HttpMethods.IsGet(http.Request.Method) && http.Request.Path == "/api/v1/me";
        string? tag = null;
        if (bind || supplied.Count != 0)
        {
            var access = http.RequestServices.GetRequiredService<AccessSecurity>();
            tag = Convert.ToHexString(access.Index("web-scope", token));
            if (supplied.Count != 0 && (supplied.Count != 1 || supplied[0] != tag))
                return Results.Problem(statusCode: 401);
        }

        // A body that arrives slowly must not hold the locks this session takes, or it could keep a sign-out or a
        // password reset waiting. Read it whole before the transaction opens.
        if (!HttpMethods.IsGet(http.Request.Method))
        {
            http.Request.EnableBuffering(AccountServer.BodyLimit, AccountServer.BodyLimit);
            // A body over the limit is refused with its own status, as it was when the endpoint read it.
            try { await http.Request.Body.CopyToAsync(Stream.Null, cancel); }
            catch (BadHttpRequestException error) { return Results.Problem(statusCode: error.StatusCode); }
            http.Request.Body.Position = 0;
        }

        TokenHash = Digest(token);
        await using var connection = await data.OpenConnectionAsync(cancel);
        await using var tx = await connection.BeginTransactionAsync(cancel);
        await using var command = new NpgsqlCommand(
            "SELECT accounts.enter_session($1, $2) WHERE row_security_active('accounts.collection')", connection);
        command.Parameters.AddWithValue(TokenHash);
        command.Parameters.AddWithValue(closing);
        if (await command.ExecuteScalarAsync(cancel) is not bool premium)
            return Results.Problem(statusCode: 401);
        if (premiumOnly && !premium)
            return Results.Problem(statusCode: 403);

        if (!HttpMethods.IsGet(http.Request.Method) &&
            (!http.Request.Headers.ContainsKey("X-CSRF-Token") || !await antiforgery.IsRequestValidAsync(http)))
            return Results.Problem(statusCode: 403);

        if (bind) http.Response.Headers[header] = tag;
        Connection = connection;
        Premium = premium;
        var result = await next(context);
        await tx.CommitAsync(cancel);
        return result;
    }
}
