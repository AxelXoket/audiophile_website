using System.Net.Sockets;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Npgsql;

namespace Catalog.Http;

/// <summary>
/// One line for an answer that failed: its status, its route and the names of the errors behind it. The words of an error, the address and
/// everything else a visitor sent stay out. The same line comes once a minute at most and then tells how often it was kept back.
/// </summary>
internal sealed class FailureLog(TextWriter output, TimeProvider clock)
{
    private readonly Dictionary<string, (DateTimeOffset Told, int Kept)> lines = [];

    internal static FailureLog Of(HttpContext http) => http.Features.Get<FailureLog>()!;

    internal void Write(HttpContext http, int status, Exception? error = null, Endpoint? endpoint = null, string? cause = null)
    {
        // A visitor who leaves is no failure.
        if (http.RequestAborted.IsCancellationRequested) return;
        var line = $"{status} {((endpoint ?? http.GetEndpoint()) as RouteEndpoint)?.RoutePattern.RawText ?? "no route"}";
        if (cause != null) line += " " + cause;
        for (; error != null; error = error.InnerException)
            line += " " + error.GetType().Name + error switch
            {
                PostgresException database => " " + database.SqlState,
                SocketException socket => " " + socket.SocketErrorCode,
                _ => ""
            };
        lock (lines)
        {
            var now = clock.GetUtcNow();
            if (lines.TryGetValue(line, out var last) && now - last.Told < TimeSpan.FromMinutes(1))
            {
                lines[line] = last with { Kept = last.Kept + 1 };
                return;
            }
            lines[line] = (now, 0);
            output.WriteLine(last.Kept == 0 ? line : $"{line}, {last.Kept} more before this one");
        }
    }
}
