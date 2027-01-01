using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Catalog.Contracts;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;

namespace Catalog.PublicApi;

public sealed record PageAnchor(string Query, long Publication, long Rights, string Id, DateTimeOffset Until);
public sealed record BrowseRequest(string Lang, string Text, string Term, string[] Brands, string[] Forms,
    string[] Drivers, string[] Enclosures, decimal? MaxWeight, decimal? MaxTotal, bool InStock, bool ByPrice,
    int Limit, bool Facets, PageAnchor? After)
{
    /// <summary>The number of the page from the first one on. A page after a cursor has none.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? Page { get; init; }

    /// <summary>"wired" or "wireless".</summary>
    public string[] Connections { get; init; } = [];

    public SearchWords Asked { get; } = SearchWords.Read(Text);

    private static BadHttpRequestException Invalid() => new("Invalid catalog page.", 422);

    public static BrowseRequest Parse(CatalogQuery context, IQueryCollection query, bool facets)
    {
        string[] Choices(string key) => query[key].Select(v => v!.Trim().ToLowerInvariant())
            .Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
        decimal? Amount(string key)
        {
            if (!query.ContainsKey(key)) return null;
            if (!decimal.TryParse(query[key], NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture,
                out var value) || value is <= 0 or > 1000000000) throw Invalid();
            return value;
        }
        int? Count(string key, int most)
        {
            if (!query.ContainsKey(key)) return null;
            if (!int.TryParse(query[key], NumberStyles.None, CultureInfo.InvariantCulture, out var value) ||
                value < 1 || value > most) throw Invalid();
            return value;
        }
        int? limit = Count("limit", 50), page = Count("page", 1000000);
        // A page stands behind a cursor or has a number.
        if (page != null && query.ContainsKey("after") ||
            facets && (page != null || query.ContainsKey("after") || query.ContainsKey("limit")) ||
            query["inStock"].ToString() is not ("" or "true" or "false")) throw Invalid();
        string text = query["q"].ToString().Normalize().Trim();
        var request = new BrowseRequest(context.Lang, text, CatalogQuery.SearchTerm(text), Choices("brand"),
            Choices("form"), Choices("driver"), Choices("enclosure"), Amount("maxWeight"), Amount("maxTotal"),
            query["inStock"] == "true", query["sort"] == "price-asc", limit ?? 24, facets, null) { Page = page, Connections = Choices("connection") };
        if (!query.ContainsKey("after")) return request;
        try
        {
            var bytes = WebEncoders.Base64UrlDecode(query["after"].ToString());
            var anchor = JsonSerializer.Deserialize<PageAnchor>(bytes, new JsonSerializerOptions
                { AllowDuplicateProperties = false, MaxDepth = 2 });
            if (anchor?.Id is not { Length: > 0 and <= 128 } || anchor.Id.Any(char.IsControl) ||
                string.IsNullOrWhiteSpace(anchor.Id) || anchor.Query != request.Key(context) ||
                anchor.Publication < 0 || anchor.Rights < 0) throw Invalid();
            return request with { After = anchor };
        }
        catch (Exception e) when (e is JsonException or FormatException or ArgumentException) { throw Invalid(); }
    }

    private string Key(CatalogQuery context) => Convert.ToHexStringLower(SHA256.HashData(
        JsonSerializer.SerializeToUtf8Bytes(new { context, query = this with { After = null, Page = null } })));

    public string? Next(CatalogQuery context, Snapshot snapshot, CatalogWindow window)
    {
        if (!window.More) return null;
        var cursor = new PageAnchor(Key(context), snapshot.PublicationVersion, snapshot.RightsVersion,
            window.Ids.Last(), window.Until);
        return WebEncoders.Base64UrlEncode(JsonSerializer.SerializeToUtf8Bytes(cursor));
    }

    public CatalogWindow Select(Snapshot snapshot, CatalogView view, DateTimeOffset now)
    {
        FieldValue[] Read(Variant v) => view.Fields(v, forFilter: true).Select(f => f.Value).ToArray();
        var source = CatalogQuery.Select(snapshot.Variants, this, Read);
        bool Filter(Variant v)
        {
            if (Drivers.Length != 0 || Enclosures.Length != 0 || Connections.Length != 0 || MaxWeight != null)
            {
                var fields = Read(v);
                if (Drivers.Length > 0 && !fields.Any(f => f.Kind == "driver" && Drivers.Contains(f.Label)) ||
                    Connections.Length > 0 && !Connections.Contains(SearchWords.Connection(v, fields)) ||
                    Enclosures.Length > 0 && !fields.Any(f => f.Kind == "enclosure" && Enclosures.Contains(f.Label)) ||
                    MaxWeight != null && !fields.Any(f => f.Kind == "weight" && f.Number <= MaxWeight)) return false;
            }
            return (!InStock || view.Offers(v.Id).Any(o => o.Quote.Stock > 0)) &&
                (MaxTotal == null || view.Product(v).LowestTotal <= MaxTotal);
        }
        var eligible = source.Where(Filter).ToArray();
        var until = snapshot.Listings.Where(view.Applies).SelectMany(l => new[]
            { snapshot.Grants[l.Source].ExpiresAt, l.Quote.ObservedAt + CatalogView.MaxAge, l.Quote.ObservedAt })
            .Concat(snapshot.Fields.Where(f => f.Searchable).SelectMany(f => f.Proofs).Select(p => p.ExpiresAt))
            .Where(t => t > now).Append(now.AddMinutes(5)).Min();
        if (Facets)
            return new([], false, until, eligible.Select(x => x.Brand).Distinct().Order(StringComparer.Ordinal).ToArray(),
                eligible.Select(x => x.Form).Distinct().Order(StringComparer.Ordinal).ToArray());
        int Priority(Variant variant)
        {
            var model = CatalogQuery.Normalize(variant.Model);
            if (Term.Length == 0 || model != Term && CatalogQuery.Normalize(variant.Brand) + model != Term)
                return Term.Length > 0 && model.StartsWith(Term, StringComparison.Ordinal) ? 2 : 3;
            return variant.Model.EndsWith('+') == Text.EndsWith('+') ? 0 : 1;
        }
        var sorted = eligible.OrderBy(v => ByPrice ? view.Product(v).LowestTotal ?? decimal.MaxValue : 0)
            .ThenBy(Priority)
            .ThenBy(v => v.Model, StringComparer.Ordinal).ThenBy(v => v.Id, StringComparer.Ordinal)
            .Select(v => v.Id).ToArray();
        var index = After == null ? ((Page ?? 1) - 1) * Limit : Array.IndexOf(sorted, After.Id) + 1;
        return new(sorted.Skip(index).Take(Limit).ToArray(), sorted.Length > index + Limit, until, [], [],
            After != null && index == 0, eligible.Length);
    }
}
