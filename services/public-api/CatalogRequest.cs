using Catalog.Contracts;
using Catalog.Http;
using Microsoft.AspNetCore.Http;

namespace Catalog.PublicApi;

internal enum CatalogOperation { List, Search, Filters, Product, Offers, History, Measurements, Compare }

internal sealed record CatalogRequest(CatalogQuery Context, CatalogRead Read)
{
    internal static async Task<CatalogRequest> Parse(HttpRequest request, CatalogOperation operation,
        Func<IReadOnlyDictionary<string, ProductPhoto>?> currentPhotos)
    {
        bool browse = operation is CatalogOperation.List or CatalogOperation.Search or CatalogOperation.Filters;
        var context = CatalogQuery.Parse(request.Query, browse, operation == CatalogOperation.Search,
            operation is CatalogOperation.Offers or CatalogOperation.History);
        var page = browse ? BrowseRequest.Parse(context, request.Query, operation == CatalogOperation.Filters) : null;
        string[]? ids = browse ? null : operation == CatalogOperation.Compare
            ? await ComparisonBody.ReadIds(request) : [(string)request.RouteValues["id"]!];
        var target = operation == CatalogOperation.Measurements ? null :
            new Destination(context.Market, context.ShipTo, context.SourceCurrency ?? context.Currency);
        var photos = operation is CatalogOperation.List or CatalogOperation.Search or CatalogOperation.Product
            or CatalogOperation.Compare ? currentPhotos() : null;
        return new(context, new CatalogRead(ids, target,
            Fields: operation is CatalogOperation.Product or CatalogOperation.Measurements or CatalogOperation.Compare,
            Browse: page, Photos: photos,
            DisplayCurrency: context.SourceCurrency == null ? null : context.Currency));
    }
}
