using System.Numerics;
using System.Text.Json.Serialization;
using Catalog.Contracts;

namespace Catalog.PublicApi;

public sealed record PriceEstimate(string Currency, decimal? Price, decimal? Total, ReferenceRate? Rate);

public sealed record Offer(string Source, long GrantVersion, DateTimeOffset ExpiresAt, Quote Quote,
    string Section, decimal? Total, bool AlertEligible)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PriceEstimate? Estimate { get; init; }
}

public sealed class CatalogView(Snapshot snapshot, CatalogQuery context, DateTimeOffset now, bool search = false,
    IReadOnlyDictionary<string, ProductPhoto>? photos = null)
{
    internal static readonly TimeSpan MaxAge = TimeSpan.FromMinutes(30);
    // Only evidence used by this request may shorten the display window.
    internal DateTimeOffset DisplayUntil { get; private set; } = now.AddMinutes(5);
    /// <summary>
    /// The deadline that evidence sets. Without one the window has its usual length, which moves with every read, and the database counts the
    /// window of a list by its own clock. So a deadline counts once it is nearer by more than the time between two checks of a page. A page
    /// that hears of none until then shows nothing past it: its own deadline is at least one check older.
    /// </summary>
    internal DateTimeOffset? EvidenceUntil => DisplayUntil < now.AddMinutes(5).AddSeconds(-15) ? DisplayUntil : null;

    internal void LimitDisplay(DateTimeOffset end)
    {
        if (end < DisplayUntil) DisplayUntil = end;
    }

    private ILookup<string, Listing>? byVariant;
    private readonly Destination requested = new(context.Market, context.ShipTo, context.SourceCurrency ?? context.Currency);

    internal bool Applies(Listing item) => item.Quote.Destination == requested &&
        snapshot.Grants.TryGetValue(item.Source, out var grant) &&
        grant.Allows(item.GrantVersion, search ? Usage.Search | Usage.Display : Usage.Display, now);

    public IEnumerable<Offer> Offers(string id, bool history = false)
    {
        var required = Usage.Display;
        if (history) yield break;
        if (search) required |= Usage.Search;
        var items =
            (byVariant ??= snapshot.Listings.ToLookup(x => x.Quote.VariantId, StringComparer.Ordinal))[id];
        foreach (var item in items)
        {
            var q = item.Quote;
            if (q.VariantId != id || q.Destination != requested || q.ObservedAt > now ||
                now - q.ObservedAt >= MaxAge ||
                !snapshot.Grants.TryGetValue(item.Source, out var grant) ||
                !grant.Allows(item.GrantVersion, required, now))
                continue;

            bool local = context.Market == context.ShipTo;
            string section = local ? "local" : q.DeliveryConfirmed ? "import" : "other";
            decimal? total = q.DeliveryConfirmed ? q.Price + q.Shipping + q.Tax : null;
            bool eligible = context.SourceCurrency == null && total.HasValue && q.Stock > 0 &&
                grant.Allows(item.GrantVersion, Usage.Notify, now);
            var estimate = Estimate(item, total, now);
            LimitDisplay(grant.ExpiresAt);
            LimitDisplay(q.ObservedAt + MaxAge);
            if (estimate?.Rate is { } rate)
            {
                LimitDisplay(rate.ExpiresAt);
                LimitDisplay(rate.ValidUntil);
            }
            yield return new(item.Source, item.GrantVersion, grant.ExpiresAt, q, section, total, eligible)
                { Estimate = estimate };
        }
    }

    private PriceEstimate? Estimate(Listing listing, decimal? total, DateTimeOffset at)
    {
        if (context.SourceCurrency == null) return null;
        var target = context.Currency;
        var rate = listing.Reference;
        if (rate == null || rate.FromCurrency != requested.Currency || rate.ToCurrency != target ||
            rate.PublishedAt > at || rate.ValidUntil <= at || rate.ExpiresAt <= now ||
            rate.Multiplier is <= 0 or > 1000000 || rate.Digits is < 0 or > 4)
            return new(target, null, null, null);

        return new(target, ConvertAmount(listing.Quote.Price, rate), ConvertAmount(total, rate), rate);
    }

    private static decimal? ConvertAmount(decimal? amount, ReferenceRate rate)
    {
        if (amount is not decimal value || value is < 0 or > 3000000000m) return null;
        // A decimal product can round to a midpoint before the final currency rounding.
        static BigInteger Coefficient(decimal number)
        {
            Span<int> words = stackalloc int[4];
            decimal.GetBits(number, words);
            return (BigInteger)(uint)words[2] << 64 | (BigInteger)(uint)words[1] << 32 | (uint)words[0];
        }
        var units = BigInteger.Pow(10, rate.Digits);
        var divisor = BigInteger.Pow(10, value.Scale + rate.Multiplier.Scale);
        var scaled = Coefficient(value) * Coefficient(rate.Multiplier) * units;
        var result = BigInteger.DivRem(scaled, divisor, out var remainder);
        if (2 * remainder > divisor || 2 * remainder == divisor && !result.IsEven) result++;
        return (decimal)result / (decimal)units;
    }

    public PublishedField[] Fields(Variant variant, Variant[]? comparison = null, bool forFilter = false)
    {
        var selected = snapshot.Fields.Where(f => (!forFilter || f.Searchable) &&
            f.Value.Valid() && f.Proofs is { Length: > 0 } &&
            f.Proofs.All(proof => proof.ObservedAt <= now && now < proof.ExpiresAt)).ToLookup(f => f.Variant);
        ComparisonLimit[] Limits(FieldValue value)
        {
            if (comparison == null || value.Curve == null) return [];
            var result = new List<ComparisonLimit>();
            foreach (var other in comparison.Where(v => v != variant))
            {
                var differences = selected[other].Where(f => f.Value.Kind == value.Kind)
                    .Select(f => value.Curve.Difference(f.Value.Curve!)).ToArray();
                var reason = differences.Length == 0 ? "missing" : differences.Contains(null) ? null : differences[0];
                if (reason != null) result.Add(new(other.Id, reason));
            }
            return result.ToArray();
        }
        foreach (var proof in selected[variant].SelectMany(field => field.Proofs)) LimitDisplay(proof.ExpiresAt);
        return selected[variant].Select(f => new PublishedField(f.Value, f.Proofs, Limits(f.Value))).ToArray();
    }

    public Product Product(Variant variant) => Product(variant, []);

    // The price of the requested market, else of the whole euro area, else the first one in euros, else in dollars, else of
    // any country. The database orders them by country. A record without an amount only says why, so it comes last. None is converted.
    private ListPrice? ListPrice(string id)
    {
        int Rank(ListPrice price) => price.Country == context.Market ? 0 : price.Country == "EU" ? 1 : price.Currency switch { "EUR" => 2, "USD" => 3, _ => 4 };
        var best = snapshot.ListPrices.GetValueOrDefault(id, []).Where(price => now < price.Ends)
            .MinBy(price => (price.Amount == null, Rank(price)));
        if (best != null) LimitDisplay(best.Ends);
        return best;
    }

    private DeviceSupport? Compatibility(string id)
    {
        if (search || snapshot.Window != null || snapshot.Compatibility.IsDefaultOrEmpty) return null;
        var support = snapshot.Compatibility.FirstOrDefault(x => x.VariantId == id);
        if (support == null) return null;
        var current = support.Results.Where(x => x.Proofs is [_, _] &&
            x.Proofs.All(p => p.ObservedAt <= now && now < p.ExpiresAt)).ToArray();
        foreach (var proof in current.SelectMany(test => test.Proofs)) LimitDisplay(proof.ExpiresAt);
        return current.Length == 0 ? null : support with { Results = current };
    }

    public Product Product(Variant variant, Variant[] comparison, bool detail = false)
    {
        var type = (context.Lang, variant.Form) switch
        {
            ("tr", "over-ear") => "Kulak çevreleyen",
            ("tr", "on-ear") => "Kulak üzerine oturan",
            ("tr", "in-ear") => "Kulak içi",
            ("tr", "wireless-in-ear") => "Kablosuz kulak içi",
            _ => variant.Form
        };
        var sources = snapshot.IdentitySources.Where(x => x.VariantId == variant.Id &&
            x.CheckedAt <= now && now < x.ExpiresAt).ToArray();
        foreach (var source in sources) LimitDisplay(source.ExpiresAt);
        var lowest = Offers(variant.Id).Where(o => o.Quote.Stock > 0 && o.Total != null)
            .MinBy(o => o.Total);
        var total = lowest?.Total;
        var (photo, angles) = PhotoSelection.For(photos?.GetValueOrDefault(variant.Id),
            snapshot, variant, now, search, detail);
        var info = photo?.CanFrame(snapshot, now) == true ? photo.Info with { Mask = photo.Mask } : photo?.Info;
        foreach (var angle in angles) LimitDisplay(snapshot.Grants[angle.GrantKey].ExpiresAt);
        if (photo != null) LimitDisplay(snapshot.Grants[photo.GrantKey].ExpiresAt);
        var text = search || snapshot.Window != null ? [] : snapshot.Editorial.Where(t =>
            t.VariantId == variant.Id && t.Lang == context.Lang && now < t.ExpiresAt).ToArray();
        var video = detail && !search ? snapshot.ReviewVideos.SingleOrDefault(v =>
            v.VariantId == variant.Id && v.Market == context.Market && v.PublishedAt <= v.CheckedAt &&
            v.CheckedAt <= now && now < v.ExpiresAt) : null;
        if (video != null) LimitDisplay(video.ExpiresAt);
        var reviews = search ? [] : snapshot.Reviews.Where(r => r.VariantId == variant.Id &&
            r.ObservedAt <= now && now < r.ExpiresAt).ToArray();
        // The counts belong to the whole group, so one closed document closes the group until the next read.
        var opinions = search ? [] : snapshot.Opinions.Where(g => g.VariantId == variant.Id &&
            g.References.All(r => r.ObservedAt <= now && now < r.ExpiresAt)).ToArray();
        foreach (var source in opinions.SelectMany(g => g.References)) LimitDisplay(source.ExpiresAt);
        foreach (var item in text) LimitDisplay(item.ExpiresAt);
        foreach (var review in reviews) LimitDisplay(review.ExpiresAt);
        return new(variant, type, total, info,
            snapshot.Fields.IsDefaultOrEmpty ? [] : Fields(variant, comparison), reviews, Compatibility(variant.Id))
        {
            ListPrice = ListPrice(variant.Id),
            ReviewVideo = video,
            IdentitySources = sources.Length == 0 ? null : sources,
            Gallery = angles.Length == 0 ? null : angles.Select(p => p.Info).ToArray(),
            Editorial = text.Length == 0 ? null : text,
            Opinions = opinions.Length == 0 ? null : opinions.Select(g => new OpinionSummary(g.VariantId, g.Revision,
                g.Category, g.Topic, g.Setting, g.Positive, g.Mixed, g.Negative, g.References.Select(r =>
                    new OpinionLink(r.Source, r.Url, r.License, r.ObservedAt, r.ExpiresAt,
                        context.Lang == "tr" ? r.SummaryTr : r.SummaryEn, r.Posted)).ToArray())).ToArray(),
            LowestOffer = lowest == null ? null : new(lowest.Source, lowest.Quote.ObservedAt,
                lowest.Quote.Destination.Currency, lowest.Quote.Condition ?? "unknown", lowest.Quote.Url)
        };
    }
}

public sealed record OfferOrigin(string Source, DateTimeOffset ObservedAt, string Currency, string Condition, string? Url);

public sealed record OpinionLink(string Source, string Url, string License, DateTimeOffset ObservedAt, DateTimeOffset ExpiresAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Summary,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateOnly? Posted);

public sealed record OpinionSummary(string VariantId, string Revision, string Category, string Topic, string Setting,
    int Positive, int Mixed, int Negative, OpinionLink[] References);

public sealed record Product(Variant Variant, string FormLabel, decimal? LowestTotal, PhotoInfo? Photo,
    PublishedField[] Fields, ReviewReference[] Reviews, DeviceSupport? Compatibility)
{
    public ListPrice? ListPrice { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ReviewVideo? ReviewVideo { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IdentitySource[]? IdentitySources { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PhotoInfo[]? Gallery { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public CatalogText[]? Editorial { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public OpinionSummary[]? Opinions { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public OfferOrigin? LowestOffer { get; init; }
}
