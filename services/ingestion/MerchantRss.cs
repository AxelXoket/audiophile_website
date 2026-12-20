using System.Globalization;
using System.Security.Cryptography;
using System.Xml;
using System.Xml.Linq;
using Catalog.Contracts;

namespace Catalog.Ingestion;

internal sealed record MerchantRoute(Variant Variant, string Mpn, string Page, Dictionary<string,string> Offers);

// The provider contract defines pubDate as the observation time, not the download time.
internal static class MerchantRss
{
    private static readonly XNamespace G = "http://base.google.com/ns/1.0";

    internal static FeedDocument Parse(byte[] bytes, FeedSource source, MerchantRoute[] routes, DateTimeOffset now)
    {
        using var input = new MemoryStream(bytes, writable: false);
        using var reader = XmlReader.Create(input, new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null,
            MaxCharactersInDocument = ProductFeed.MaxBytes
        });
        var root = XElement.Load(reader, LoadOptions.PreserveWhitespace);
        if (root.Name != "rss" || (string?)root.Attribute("version") != "2.0" ||
            root.Elements().Single().Name != "channel") throw Invalid();
        var channel = root.Element("channel")!;
        var modified = Time(channel, "lastBuildDate", now);
        var expected = routes.ToDictionary(r => r.Variant.Id);
        var ids = new HashSet<string>();
        var seen = new HashSet<(string, string)>();
        var items = new List<ProductClaim>();
        foreach (var entry in channel.Elements("item"))
        {
            if (items.Count >= 2000 || !ids.Add(Value(entry, G+"id")) || Value(entry, G+"brand") != source.Brand ||
                entry.Elements(G+"sale_price").Any() || entry.Elements(G+"sale_price_effective_date").Any() ||
                entry.Elements(G+"is_bundle").Any() || entry.Elements(G+"multipack").Any()) throw Invalid();
            var id = "gtin-" + ProductFeed.Gtin(Value(entry, G+"gtin"));
            var state = Value(entry, G+"condition");
            var address = Value(entry, entry.Element("link") == null ? G+"link" : "link");
            if (state is not ("new" or "used" or "refurbished") ||
                !expected.TryGetValue(id, out var route) || route.Variant.Brand != source.Brand ||
                Value(entry, G+"mpn") != route.Mpn || !seen.Add((id,state)) ||
                !route.Offers.TryGetValue(state, out var page) || address != page ||
                entry.Element("link") != null && entry.Element(G+"link") != null ||
                !FeedClient.IsEndpoint(address, out var link) || link!.AbsoluteUri != address ||
                link.IdnHost != new Uri(source.Endpoint).IdnHost || address == source.Endpoint) throw Invalid();

            var observed = Time(entry, "pubDate", modified);
            if (observed <= now.AddMinutes(-30)) throw Invalid();
            var price = Amount(entry, source.Destination.Currency);
            if (price <= 0) throw Invalid();
            int? stock = Value(entry, G+"availability") switch
            {
                "in_stock" or "in stock" => null,
                "out_of_stock" or "out of stock" => 0,
                _ => throw Invalid()
            };
            decimal? shipping = null;
            if (entry.Elements(G+"shipping").SingleOrDefault() is { } delivery)
            {
                if (Value(delivery, G+"country") != source.Destination.ShipTo ||
                    delivery.Elements().Any(e => e.Name != G+"price" && e.Name != G+"country")) throw Invalid();
                shipping = Amount(delivery, source.Destination.Currency);
            }
            // No unit count, tax or guaranteed delivery is implied by the feed.
            var quote = new Quote(id, source.Destination, price, shipping, null, stock, false, observed, page, state);
            items.Add(new(route.Variant, route.Mpn, quote, route.Page));
        }
        if (items.Count == 0 || items.Count != routes.Sum(r => r.Offers.Count)) throw Invalid();
        return new(modified, Convert.ToHexStringLower(SHA256.HashData(bytes)), [.. items]);
    }

    private static decimal Amount(XElement node, string currency)
    {
        var fields = Value(node, G+"price").Split(' ');
        if (fields.Length != 2 || fields[1] != currency) throw Invalid();
        return ProductFeed.Amount(fields[0]);
    }

    private static DateTimeOffset Time(XElement node, string name, DateTimeOffset upper)
    {
        if (!DateTimeOffset.TryParseExact(Value(node,name), "R", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal, out var time) || time > upper) throw Invalid();
        return time;
    }

    private static string Value(XElement node, XName key)
    {
        var field = node.Elements(key).Single();
        var text = field.Value;
        if (field.HasElements || text.Length is 0 or > 1024 || text.Any(char.IsControl) ||
            text.Trim() != text) throw Invalid();
        return text;
    }

    private static InvalidDataException Invalid() => new("Invalid merchant snapshot.");
}
