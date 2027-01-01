using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace Catalog.Http;

internal static class ApiResponses
{
    internal static void UseApiResponses(this WebApplication app)
    {
        var failures = new FailureLog(app.Services.GetService<TextWriter>() ?? Console.Error, app.Services.GetService<TimeProvider>() ?? TimeProvider.System);
        app.Use((http, next) =>
        {
            http.Features.Set(failures);
            return next(http);
        });
        app.UseExceptionHandler(failure => failure.Run(http =>
        {
            var fault = http.Features.Get<IExceptionHandlerFeature>();
            failures.Write(http, 500, fault?.Error, fault?.Endpoint);
            // Exception handling clears the original headers before writing the problem.
            Protect(http.Response);
            return Results.Problem(statusCode: 500).ExecuteAsync(http);
        }));
        app.Use((http, next) =>
        {
            Protect(http.Response);
            return next(http);
        });
    }

    private static void Protect(HttpResponse response)
    {
        response.Headers.CacheControl = "private, no-store";
        response.Headers.XContentTypeOptions = "nosniff";
        response.Headers["Referrer-Policy"] = "no-referrer";
        response.Headers.ContentSecurityPolicy =
            "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
    }
}
