using System.Security.Cryptography;
using System.Text.Json;
using Catalog.Contracts;
using Catalog.Http;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Catalog.PublicApi;

public static class CatalogEndpoints
{
    public static void MapCatalog(this WebApplication app,
        Func<CatalogRead, CancellationToken, Task<Snapshot>> read, TimeProvider clock,
        Func<IReadOnlyDictionary<string, ProductPhoto>?> currentPhotos, bool synthetic = true)
    {
        app.MeasureRequests("catalog");
        app.UseApiResponses();
        app.Use(async (http, next) =>
        {
            try { await next(); }
            catch (BadHttpRequestException error) when (!http.Response.HasStarted)
            {
                await Results.Problem(statusCode: error.StatusCode).ExecuteAsync(http);
            }
            catch (Exception error) when (!http.Response.HasStarted &&
                error is Npgsql.NpgsqlException or CatalogUnavailableException or TimeoutException)
            {
                FailureLog.Of(http).Write(http, 503, error);
                await Results.Problem(statusCode: 503).ExecuteAsync(http);
            }
        });
        app.UseStatusCodePages(async status =>
        {
            var http = status.HttpContext;
            await Results.Problem(statusCode: http.Response.StatusCode).ExecuteAsync(http);
        });

        app.MapPhotos(read, clock, currentPhotos);

        var api = app.MapGroup("/api/v1");
        void Get(string path, CatalogOperation operation) =>
            api.MapGet(path, (HttpRequest request) => Handle(request, operation));
        Get("/products", CatalogOperation.List);
        Get("/search", CatalogOperation.Search);
        Get("/filters", CatalogOperation.Filters);
        Get("/products/{id}", CatalogOperation.Product);
        Get("/products/{id}/offers", CatalogOperation.Offers);
        Get("/products/{id}/price-history", CatalogOperation.History);
        Get("/products/{id}/measurements", CatalogOperation.Measurements);
        api.MapPost("/comparisons", (HttpRequest request) => Handle(request, CatalogOperation.Compare));

        async Task<IResult> Handle(HttpRequest request, CatalogOperation operation)
        {
            var (context, query) = await CatalogRequest.Parse(request, operation, currentPhotos);
            var snapshot = await read(query, request.HttpContext.RequestAborted);
            var now = clock.GetUtcNow();
            var view = new CatalogView(snapshot, context, now, operation == CatalogOperation.Search, query.Photos);
            IResult Ok(object data, string? nextCursor = null, int? total = null)
            {
                // Answers that show the same have one tag. The time of a read is no part of it, and neither is the cursor, which holds that time.
                var tag = "W/\"" + Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
                {
                    synthetic, context, snapshot.PublicationVersion, snapshot.RightsVersion, view.EvidenceUntil, data,
                    more = nextCursor != null, total
                }))) + "\"";
                request.HttpContext.Response.Headers.ETag = tag;
                if (request.Headers.IfNoneMatch == tag)
                    return HttpMethods.IsGet(request.Method) ? Results.StatusCode(304) : Results.Problem(statusCode: 412);
                return Results.Ok(new
                {
                    synthetic, context, snapshot.PublicationVersion, snapshot.RightsVersion, asOf = now,
                    displayUntil = view.DisplayUntil, data, nextCursor, total
                });
            }

            if (query.Browse is { } page)
            {
                if (page.After is { } anchor && (anchor.Publication != snapshot.PublicationVersion ||
                    anchor.Rights != snapshot.RightsVersion || anchor.Until <= now))
                    return Results.Problem(statusCode: 409);
                var window = snapshot.Window ?? page.Select(snapshot, view, now);
                if (window.Missing || window.Until <= now) return Results.Problem(statusCode: 409);
                view.LimitDisplay(window.Until);
                if (page.Facets) return Ok(new { window.Brands, window.Forms });
                var index = snapshot.Variants.ToDictionary(v => v.Id);
                return Ok(window.Ids.Select(id => view.Product(index[id])).ToArray(), page.Next(context, snapshot, window), window.Total);
            }

            var variants = snapshot.Variants.ToDictionary(v => v.Id);
            if (operation == CatalogOperation.Compare)
            {
                var ids = query.Ids!;
                if (!ids.All(variants.ContainsKey)) return Results.Problem(statusCode: 404);
                var selected = ids.Select(id => variants[id]).ToArray();
                return Ok(selected.Select(v => view.Product(v, selected)).ToArray());
            }

            var id = query.Ids!.Single();
            if (!variants.TryGetValue(id, out var variant))
                return Results.Problem(statusCode: 404);
            return operation switch
            {
                CatalogOperation.Offers => Ok(view.Offers(id).ToArray()),
                CatalogOperation.History => Ok(Array.Empty<Offer>()),
                CatalogOperation.Measurements => Ok(view.Fields(variant).Where(f => f.Value.Curve != null).ToArray()),
                CatalogOperation.Product => Ok(view.Product(variant, [], detail: true)),
                _ => throw new InvalidOperationException("Unexpected detail operation.")
            };
        }
    }
}
