using Microsoft.AspNetCore.Http;

namespace Catalog.Http;

internal static class PhotoRequest
{
    internal const string Frame = "?purpose=frame";

    // A malformed frame request must never silently become an original download.
    internal static bool Valid(QueryString query) => !query.HasValue || query.Value == Frame;
}
