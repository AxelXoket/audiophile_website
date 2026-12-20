using Catalog.Contracts;
using System.Text.Json;
using System.Text.Json.Serialization;
using Npgsql;
using NpgsqlTypes;

namespace Catalog.Accounts;

internal static class Discussion
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record Note(string Text, string? Name, Guid? Parent);

    internal static void Map(WebApplication app, RouteGroupBuilder member)
    {
        app.MapGet("/api/v1/comments/{product}", async (HttpContext http, string product, NpgsqlDataSource data) =>
        {
            await using var connection = await data.OpenConnectionAsync(http.RequestAborted);
            return await Run(http, product, "public", connection);
        });
        member.MapGet("/member-comments/{product}", (HttpContext http, string product, AccountSession session) =>
            Run(http, product, "member", session.Connection, session.TokenHash));
        member.MapPost("/comments/{product}", (HttpContext http, string product, AccountSession session) =>
            Run(http, product, "post", session.Connection, session.TokenHash));
        const string entry = "/comments/{product}/{id:guid}";
        member.MapDelete(entry, (HttpContext http, string product, Guid id, AccountSession session) =>
            Run(http, product, "delete", session.Connection, session.TokenHash, id));
        member.MapPut(entry + "/report", (HttpContext http, string product, Guid id, AccountSession session) =>
            Run(http, product, "report", session.Connection, session.TokenHash, id));
        member.MapPut(entry + "/like", (HttpContext http, string product, Guid id, AccountSession session) =>
            Run(http, product, "like", session.Connection, session.TokenHash, id));
        member.MapDelete(entry + "/like", (HttpContext http, string product, Guid id, AccountSession session) =>
            Run(http, product, "unlike", session.Connection, session.TokenHash, id));
    }

    private static async Task<IResult> Run(HttpContext http, string product, string action, NpgsqlConnection db,
        byte[]? token = null, Guid? target = null)
    {
        var request = http.Request;
        var cancel = http.RequestAborted;
        Guid? after = null;
        Note? note = null;
        if (product.Length > 128) return Results.Problem(statusCode: 422);
        if (request.QueryString.HasValue)
        {
            if (!HttpMethods.IsGet(request.Method)) return Results.Problem(statusCode: 422);
            foreach (var (key, value) in request.Query)
            {
                if (value.Count != 1 || value[0]?.Length != 36 || !Guid.TryParseExact(value[0], "D", out var id))
                    return Results.Problem(statusCode: 422);
                if (key == "parent") target = id;
                else if (key == "after") after = id;
                else return Results.Problem(statusCode: 422);
            }
        }
        if (action == "post")
        {
            if (!request.HasJsonContentType()) return Results.Problem(statusCode: 415);
            try { note = await request.ReadFromJsonAsync<Note>(ResearchJson.Options, cancel); }
            catch (JsonException) { return Results.Problem(statusCode: 422); }
            if (string.IsNullOrWhiteSpace(note?.Text) || note.Text.EnumerateRunes().Count() > 2000 ||
                note.Text.Contains('\0') || note.Name != null && (string.IsNullOrWhiteSpace(note.Name)
                    || note.Name.Any(char.IsControl) || note.Name.IndexOfAny(['@','<','>']) >= 0))
                return Results.Problem(statusCode: 422);
            target = note.Parent;
        }
        await using var cmd = new NpgsqlCommand(
            "SELECT code,document::text FROM accounts.discuss($1,$2,$3,$4,$5,$6,$7)", db);
        void Param(NpgsqlDbType type, object? value) => cmd.Parameters.AddWithValue(type, value ?? DBNull.Value);
        Param(NpgsqlDbType.Bytea, token);
        Param(NpgsqlDbType.Text, product);
        Param(NpgsqlDbType.Text, action);
        Param(NpgsqlDbType.Uuid, target);
        Param(NpgsqlDbType.Uuid, after);
        Param(NpgsqlDbType.Text, note?.Text.Trim());
        Param(NpgsqlDbType.Text, note?.Name?.Trim());
        await using var result = await cmd.ExecuteReaderAsync(cancel);
        if (!await result.ReadAsync(cancel)) return Results.Problem(statusCode: 503);
        int status = result.GetInt32(0);
        if (status == 429) http.Response.Headers.RetryAfter = "60";
        return status switch
        {
            200 or 201 => Results.Content(result.GetString(1), "application/json", statusCode: status),
            204 => Results.NoContent(),
            _ => Results.Problem(statusCode: status)
        };
    }
}
