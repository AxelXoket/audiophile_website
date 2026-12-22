using Catalog.Contracts;
using Catalog.Http;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Catalog.PublicApi;

internal static class PhotoDelivery
{
    internal static void MapPhotos(this WebApplication app,
        Func<CatalogRead, CancellationToken, Task<Snapshot>> read, TimeProvider clock,
        Func<IReadOnlyDictionary<string, ProductPhoto>?> currentPhotos)
    {
        // Hold one slot through the last response write, including slow downloads.
        var downloads = new SemaphoreSlim(4);
        app.Lifetime.ApplicationStopped.Register(downloads.Dispose);
        app.MapGet("/media/products/{id}/{hash}.jpg", ServePhoto);

        async Task ServePhoto(string id, string hash, HttpContext http)
        {
            // Return the same busy response for every key before looking up an original.
            if (!downloads.Wait(0))
            {
                http.Response.StatusCode = 503;
                return;
            }
            try
            {
                if (!PhotoRequest.Valid(http.Request.QueryString))
                {
                    http.Response.StatusCode = 400;
                    return;
                }
                var photos = currentPhotos();
                var choices = photos?.GetValueOrDefault(id);
                var photo = choices?.Originals().Select(p => p.Sha256 == hash ? p : p.Presentation)
                    .FirstOrDefault(p => p?.Sha256 == hash);
                if (photo is null)
                {
                    http.Response.StatusCode = 404;
                    return;
                }
                var frame = http.Request.QueryString.Value == PhotoRequest.Frame;
                var query = new CatalogRead([id], null, Photos: photos);
                async Task<bool> Allowed()
                {
                    var snapshot = await read(query, http.RequestAborted);
                    var now = clock.GetUtcNow();
                    return PhotoSelection.Allows(choices!, photo, snapshot, now, frame);
                }

                if (!await Allowed())
                {
                    http.Response.StatusCode = 404;
                    return;
                }
                var bytes = await photo.ReadAsync(http.RequestAborted);
                if (bytes.IsEmpty || !await Allowed() ||
                    (frame || photo.DetailOnly || photo.Info.Processing != null) && !ReferenceEquals(choices, currentPhotos()?.GetValueOrDefault(id)))
                {
                    http.Response.StatusCode = 404;
                    return;
                }
                http.Response.Headers.Link = $"<{photo.Info.License}>; rel=\"license\", <{photo.Info.Source}>; rel=\"describedby\"";
                await Results.Bytes(bytes, "image/jpeg").ExecuteAsync(http);
            }
            finally { downloads.Release(); }
        }
    }
}
