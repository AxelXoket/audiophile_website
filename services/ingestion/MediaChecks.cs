using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Npgsql;
using NpgsqlTypes;

namespace Catalog.Ingestion;

// This checks a provider's status document. It never grants permission to publish.
public sealed class MediaChecks(HttpClient http, NpgsqlDataSource data, TimeProvider time)
{
    private sealed record Job(Guid Id, Guid Lease, string Url, string Kind, string Product, string Market, string Reference);
    private sealed record Status(string Kind, string Product, string Market, string Reference,
        string ObservedAt, bool Available);
    private static readonly JsonSerializerOptions Strict = new()
    {
        AllowDuplicateProperties = false, UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true, MaxDepth = 2
    };

    public async Task<string> Next(CancellationToken cancel)
    {
        Job job;
        await using (var acquire = data.CreateCommand("SELECT * FROM ingestion.next_media()"))
        await using (var row = await acquire.ExecuteReaderAsync(cancel))
        {
            if (!await row.ReadAsync(cancel)) return "idle";
            job = new(row.GetGuid(0),row.GetGuid(1),row.GetString(2),row.GetString(3),
                row.GetString(4),row.GetString(5),row.GetString(6));
        }
        var (result, observed, wait) = await Fetch(job, cancel);
        if (result == "stale") return result;
        await using var save = data.CreateCommand("SELECT ingestion.finish_media($1,$2,$3,$4,$5)");
        save.Parameters.AddWithValue(job.Id);
        save.Parameters.AddWithValue(job.Lease);
        save.Parameters.AddWithValue(result);
        save.Parameters.AddWithValue(NpgsqlDbType.TimestampTz, (object?)observed ?? DBNull.Value);
        save.Parameters.AddWithValue(wait);
        return (string)(await save.ExecuteScalarAsync(cancel))!;
    }

    private async Task<(string,DateTimeOffset?,int)> Fetch(Job job, CancellationToken cancel)
    {
        const int limit = 4096;
        if (!FeedClient.IsEndpoint(job.Url, out var url)) return ("invalid",null,0);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Get,url);
        request.Headers.Accept.ParseAdd("application/json");
        await using var check = data.CreateCommand("SELECT ingestion.media_allowed($1,$2)");
        check.Parameters.AddWithValue(job.Id);
        check.Parameters.AddWithValue(job.Lease);
        if (await check.ExecuteScalarAsync(cancel) is not true) return ("stale",null,0);
        try
        {
            using var response = await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,deadline.Token);
            if (response.StatusCode is HttpStatusCode.TooManyRequests or HttpStatusCode.ServiceUnavailable)
            {
                var retry = response.Headers.RetryAfter;
                var seconds = retry?.Delta?.TotalSeconds ?? (retry?.Date-time.GetUtcNow())?.TotalSeconds ?? 0;
                return ("busy",null,(int)Math.Clamp(Math.Ceiling(seconds),0,int.MaxValue));
            }
            if (response.StatusCode != HttpStatusCode.OK) return ("network_error",null,0);
            if (response.Headers.CacheControl?.NoStore == true) return ("withdrawn",null,0);
            var content = response.Content;
            if (content.Headers.ContentLength > limit || content.Headers.ContentEncoding.Count > 0 ||
                content.Headers.ContentType?.MediaType?.ToLowerInvariant() != "application/json") return ("invalid",null,0);
            await content.LoadIntoBufferAsync(limit,deadline.Token);
            var item = JsonSerializer.Deserialize<Status>(await content.ReadAsByteArrayAsync(deadline.Token),Strict);
            if (item == null || item.Product != job.Product || item.Reference != job.Reference ||
                item.Kind != job.Kind || item.Market != job.Market || item.ObservedAt == null ||
                !(item.ObservedAt.EndsWith('Z') || item.ObservedAt.EndsWith("+00:00",StringComparison.Ordinal)) ||
                !DateTimeOffset.TryParseExact(item.ObservedAt, "yyyy-MM-dd'T'HH:mm:ss.FFFFFFFK",
                    System.Globalization.CultureInfo.InvariantCulture,System.Globalization.DateTimeStyles.None,out var observed))
                return ("invalid",null,0);
            return (item.Available ? "available" : "unavailable",observed,0);
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested) { return ("timeout",null,0); }
        catch (Exception e) when (e is IOException or HttpRequestException) { return ("network_error",null,0); }
        catch (JsonException) { return ("invalid",null,0); }
    }
}
