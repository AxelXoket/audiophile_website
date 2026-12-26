using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Catalog.Contracts;
using Catalog.Ingestion;
using Catalog.PublicApi;
using Catalog.Publication;
using Npgsql;

if (args is [var summary] && Operations.IsSummary(summary))
    return await Operations.Print(summary, Environment.GetEnvironmentVariable("CATALOG_OBSERVER_DATABASE"));

if (args is ["coverage", "--watch"])
{
    using var stop = new CancellationTokenSource();
    using var timer = new PeriodicTimer(TimeSpan.FromMinutes(5));
    Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
    try
    {
        do
        {
            var result = await Operations.Print("coverage", Environment.GetEnvironmentVariable("CATALOG_OBSERVER_DATABASE"));
            if (result == 2) return result;
            if (result == 3) Console.Error.WriteLine("Catalog coverage requires attention.");
        } while (await timer.WaitForNextTickAsync(stop.Token));
    }
    catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    return 0;
}

if (args is ["preview", DiscoverySources.Phone or DiscoverySources.Opra])
{
    using var preview = FeedClient.CreateTransport();
    var result = await new DiscoverySources(preview).Fetch(args[1], null, CancellationToken.None);
    Console.WriteLine($"{args[1]} {result.Status} count={result.Items?.Length ?? 0} sha256={result.Digest}");
    return result.Status == "received" ? 0 : 1;
}

if (args is ["content", var folder, ..] && (args.Length == 2 || args is [_, _, "--watch"]))
{
    // Three logins, because no role may both read the pages and write every part of them.
    NpgsqlDataSource[] logins = [.. new[] { "CATALOG_READER_DATABASE", "CATALOG_DATABASE", "CATALOG_RIGHTS_DATABASE" }
        .Select(name => Environment.GetEnvironmentVariable(name) is { Length: > 0 } text ? ReaderDatabase.Configure(text, readOnly: name == "CATALOG_READER_DATABASE") : null)
        .OfType<NpgsqlDataSource>()];
    if (logins.Length != 3)
    {
        Console.Error.WriteLine("Set CATALOG_READER_DATABASE, CATALOG_DATABASE and CATALOG_RIGHTS_DATABASE. Remote PostgreSQL requires SSL Mode=VerifyFull.");
        return 2;
    }
    using var stop = new CancellationTokenSource();
    Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
    using var web = FeedClient.CreateTransport();
    try
    {
        return await new CuratedContent(logins[0], logins[1], logins[2], web, TimeProvider.System, Console.WriteLine)
            .RunAsync(folder, watch: args.Length == 3, Console.Error.WriteLine, stop.Token);
    }
    finally { foreach (var login in logins) await login.DisposeAsync(); }
}

if (args is not (["collect" or "publish" or "serve" or "discover" or "expire" or "notify" or "verify" or "opinion" or "compatibility" or "intake" or "project" or "media"] or
    ["collect" or "publish" or "discover" or "expire" or "notify" or "media", "--once"] or ["photos" or "enhance", _] or ["enhance", _, "--search"]) ||
    Environment.GetEnvironmentVariable("CATALOG_DATABASE") is not { Length: > 0 } connection)
{
    Console.Error.WriteLine("Set CATALOG_DATABASE and choose intake, project, discover, media, photos, enhance, collect, publish, expire, notify, verify, opinion, compatibility or serve.");
    return 2;
}

if (args[0] == "serve")
{
    var port = 5080;
    if (Environment.GetEnvironmentVariable("CATALOG_PORT") is { } setting &&
        (!int.TryParse(setting, out port) || port is < 0 or > 65535))
    {
        Console.Error.WriteLine("Invalid catalog port.");
        return 2;
    }
    await using var reader = ReaderDatabase.Configure(connection);
    if (reader == null)
    {
        Console.Error.WriteLine("Invalid catalog reader configuration.");
        return 2;
    }
    if (!await ReaderDatabase.CanServe(reader))
    {
        Console.Error.WriteLine("Catalog reader unavailable.");
        return 1;
    }

    var api = WebApplication.CreateSlimBuilder();
    api.Configuration.Sources.Clear();
    api.Logging.ClearProviders();
    api.WebHost.ConfigureKestrel(k =>
    {
        k.AddServerHeader = false;
        k.Limits.MaxRequestBodySize = 4096;
        k.Listen(IPAddress.Loopback, port);
    });
    var files = Environment.GetEnvironmentVariable("CATALOG_PHOTOS") ?? Path.Combine(AppContext.BaseDirectory, "originals");
    var originals = new PhotoLibrary(files);
    api.Services.AddHostedService(_ => new PhotoRefresh(originals));
    await using var server = api.Build();
    server.MapCatalog(new PostgresCatalog(reader).ReadAsync, TimeProvider.System, () => originals.Current, synthetic: false);
    await server.StartAsync();
    Console.WriteLine(server.Urls.Single());
    await server.WaitForShutdownAsync();
    return 0;
}

var settings = new NpgsqlConnectionStringBuilder(connection);
if (settings.Host is not ("127.0.0.1" or "::1") && settings.SslMode != SslMode.VerifyFull)
{
    Console.Error.WriteLine("Remote PostgreSQL requires SSL Mode=VerifyFull.");
    return 2;
}

await using var data = Operations.WorkerSource(settings);
if (args is ["enhance", var target, ..])
{
    if (Environment.GetEnvironmentVariable("CATALOG_PHOTOS") is not { Length: > 0 } root ||
        Environment.GetEnvironmentVariable("CATALOG_FFMPEG") is not { Length: > 0 } encoder) return 2;
    try
    {
        var outcome = await PhotoPreview.Prepare(target, root, encoder, data, CancellationToken.None, args.Length == 3);
        Console.WriteLine(outcome);
        return outcome == "original" || outcome.StartsWith("review ", StringComparison.Ordinal) ? 0 : 1;
    }
    catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException or
        OperationCanceledException or System.ComponentModel.Win32Exception or NpgsqlException)
    {
        Console.Error.WriteLine("Could not prepare the photo.");
        return 1;
    }
}
if (args is ["photos", var variant])
{
    if (Environment.GetEnvironmentVariable("CATALOG_PHOTOS") is not { Length: > 0 } directory ||
        Environment.GetEnvironmentVariable("CATALOG_CONTACT_SITE") is not { Length: > 0 } site) return 2;
    using var cancel = new CancellationTokenSource();
    void Stop(object? sender, ConsoleCancelEventArgs e) { e.Cancel = true; cancel.Cancel(); }
    Console.CancelKeyPress += Stop;
    try
    {
        using var source = FeedClient.CreateTransport();
        var result = await new PhotoImport(source, data).Fetch(variant, directory, site, cancel.Token);
        Console.WriteLine(result);
        return result is "stored" or "unchanged" ? 0 : 1;
    }
    catch (OperationCanceledException) { return 1; }
    catch (NpgsqlException) { Console.Error.WriteLine("Photo permission unavailable."); return 1; }
    finally { Console.CancelKeyPress -= Stop; }
}
if (args[0] is "verify" or "opinion" or "compatibility")
{
    if (!Console.IsInputRedirected) return 2;
    using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
    try
    {
        var buffer = new byte[16385];
        var size = await Console.OpenStandardInput().ReadAtLeastAsync(buffer, buffer.Length, false, deadline.Token);
        if (size == buffer.Length) return 2;
        var options = new JsonSerializerOptions
        {
            MaxDepth=12, AllowDuplicateProperties=false, UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow
        };
        if (args[0] is "opinion" or "compatibility")
        {
            options.RespectNullableAnnotations = true;
            options.RespectRequiredConstructorParameters = true;
            await using var db = await data.OpenConnectionAsync(deadline.Token);
            T Read<T>() => JsonSerializer.Deserialize<T>(buffer.AsSpan(0, size), options) ?? throw new JsonException();
            var id = args[0] == "compatibility"
                ? await PostgresPublisher.RecordCompatibilityAsync(db, Read<CompatibilityEvent>(), deadline.Token)
                : await PostgresPublisher.RecordOpinionAsync(db, Read<OpinionEvent>(), deadline.Token);
            Console.WriteLine(id.HasValue ? "pending" : "rejected");
            return id.HasValue ? 0 : 1;
        }
        var proof = JsonSerializer.Deserialize<FieldEvent[]>(buffer.AsSpan(0, size), options);
        var outcome = await PostgresPublisher.VerifyCheckAsync(data, proof, deadline.Token);
        Console.WriteLine(outcome);
        return outcome is "published" or "review" ? 0 : 1;
    }
    catch (Exception error) when (error is JsonException or IOException or OperationCanceledException or NpgsqlException)
    {
        Console.Error.WriteLine("Cannot verify the submitted evidence.");
        return 1;
    }
}

using var transport = FeedClient.CreateTransport();
var client = new FeedClient(transport, TimeProvider.System);
var queue = new FeedQueue(data);
var directories = new DiscoverySources(transport);
var media = new MediaChecks(transport, data, TimeProvider.System);
async Task<string> Notify(CancellationToken cancel)
{
    await using var command = data.CreateCommand("SELECT alerts.process_next()");
    return (string)(await command.ExecuteScalarAsync(cancel))!;
}

Task<string> Run(string stage, CancellationToken cancel) => stage switch
{
    "notify" => Notify(cancel),
    "collect" => queue.CollectNext(client, cancel),
    "expire" => PostgresPublisher.ExpireFieldsAsync(data, cancel),
    "discover" => directories.Refresh(data, cancel),
    "media" => media.Next(cancel),
    "publish" => PostgresPublisher.ApplyNextAsync(data, cancel),
    _ => throw new ArgumentException("Unknown refresh stage.")
};

Task<string> Next(string stage, CancellationToken cancel) => Operations.Measure(stage, ct => Run(stage, ct), cancel);

if (args.Length == 2)
{
    var status = await Next(args[0], CancellationToken.None);
    Console.WriteLine(status);
    return status is "idle" or "queued" or "published" or "unchanged" or "imported" or "expired"
        or "notified" or "evaluated" or "available" ? 0 : 1;
}

var builder = Host.CreateApplicationBuilder();
builder.Logging.ClearProviders();
string[] stages = args[0] switch
{
    "intake" => ["discover", "collect", "media"],
    "project" => ["expire", "publish"],
    _ => [args[0]]
};
foreach (var stage in stages)
{
    // Register both instances, even though they have the same implementation type.
    builder.Services.AddSingleton<IHostedService>(_ => new RefreshLoop(
        ct => Next(stage, ct), stage is "discover" or "expire" ? 60 : 1, stages.Length > 1 ? stage : null));
}
using var host = builder.Build();
await host.RunAsync();
return 0;

internal sealed class PhotoRefresh(PhotoLibrary library) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10));
        while (await timer.WaitForNextTickAsync(stoppingToken))
            library.Refresh(stoppingToken);
    }
}

internal sealed class RefreshLoop(Func<CancellationToken, Task<string>> next, int idleSeconds, string? label) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            string status;
            try { status = await next(stoppingToken); }
            catch (Exception error) when (error is NpgsqlException or TimeoutException)
            {
                status = "database_error";
            }
            if (status != "idle") Console.WriteLine(label == null
                ? $"{DateTimeOffset.UtcNow:O} {status}" : $"{DateTimeOffset.UtcNow:O} {label} {status}");
            if (status is "idle" or "database_error")
                await Task.Delay(TimeSpan.FromSeconds(status == "idle" ? idleSeconds : 5), stoppingToken);
        }
    }
}
