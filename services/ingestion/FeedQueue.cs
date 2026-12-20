using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

namespace Catalog.Ingestion;

public sealed record FeedLease(FeedSource Feed, Guid Token, string? Etag, long GrantVersion);

public sealed class FeedQueue(NpgsqlDataSource data)
{
    public async Task<string> CollectNext(FeedClient client, CancellationToken cancel)
    {
        var lease = await Acquire(cancel);
        if (lease is null) return "idle";
        await using var plan = data.CreateCommand("SELECT ingestion.feed_plan($1,$2,$3)::text");
        plan.Parameters.AddWithValue(lease.Feed.Source);
        plan.Parameters.AddWithValue(lease.Token);
        plan.Parameters.AddWithValue(lease.Feed.Endpoint);
        if (await plan.ExecuteScalarAsync(cancel) is not string json) return "stale";
        var routes = JsonSerializer.Deserialize<MerchantRoute[]>(json)!;
        if (routes.Length > 0 && !await DispatchAllowed(data, lease.Feed.Source, lease.Token, lease.Feed.Endpoint, cancel))
            return "stale";
        var response = await client.Fetch(lease.Feed, lease.Etag, routes, cancel);
        return await Complete(lease, response, cancel);
    }

    internal static async Task<bool> DispatchAllowed(NpgsqlDataSource database, string source,
        Guid token, string? endpoint, CancellationToken cancel)
    {
        await using var command = database.CreateCommand("SELECT ingestion.dispatch_allowed($1,$2,$3)");
        command.Parameters.AddWithValue(source);
        command.Parameters.AddWithValue(token);
        command.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)endpoint ?? DBNull.Value);
        return await command.ExecuteScalarAsync(cancel) is true;
    }

    public async Task<FeedLease?> Acquire(CancellationToken cancel)
    {
        await using var command = data.CreateCommand("SELECT * FROM ingestion.acquire()");
        await using var row = await command.ExecuteReaderAsync(cancel);
        if (!await row.ReadAsync(cancel)) return null;
        var feed = new FeedSource(row.GetString(0), row.GetString(2), row.GetString(3),
            new(row.GetString(4), row.GetString(5), row.GetString(6)));
        return new(feed, row.GetGuid(1), row.IsDBNull(7) ? null : row.GetString(7), row.GetInt64(8));
    }

    public async Task<string> Complete(FeedLease lease, FetchResult result, CancellationToken cancel)
    {
        await using var command = data.CreateCommand("""
            SELECT CASE WHEN ingestion.dispatch_allowed($1,$2,$8)
                THEN ingestion.complete($1,$2,$3,$4,$5,$6,$7) ELSE 'stale' END
            """);
        command.Parameters.AddWithValue(lease.Feed.Source);
        command.Parameters.AddWithValue(lease.Token);
        command.Parameters.AddWithValue(lease.GrantVersion);
        command.Parameters.AddWithValue(result.Status);
        command.Parameters.AddWithValue(result.RetrySeconds);
        command.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)result.Etag ?? DBNull.Value);
        command.Parameters.AddWithValue(NpgsqlDbType.Jsonb,
            result.Document is null ? DBNull.Value : JsonSerializer.Serialize(result.Document));
        command.Parameters.AddWithValue(lease.Feed.Endpoint);
        return (string)(await command.ExecuteScalarAsync(cancel))!;
    }
}
