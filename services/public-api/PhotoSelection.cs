using Catalog.Contracts;

namespace Catalog.PublicApi;

// A decision belongs to one snapshot and one instant. Never reuse it across a file read.
internal readonly record struct PhotoSelection(ProductPhoto? Cover, ProductPhoto[] Angles)
{
    internal static PhotoSelection For(ProductPhoto? choices, Snapshot snapshot, Variant variant,
        DateTimeOffset now, bool search, bool detail)
    {
        var cover = choices?.Select(snapshot, variant, now, search);
        ProductPhoto[] angles = detail && !search && cover != null
            ? choices!.Authorized(snapshot, variant, now, false).Where(p => p.DetailOnly).Take(8).ToArray()
            : [];
        return new(cover, angles);
    }

    internal static bool Allows(ProductPhoto choices, ProductPhoto photo, Snapshot snapshot,
        DateTimeOffset now, bool frame)
    {
        if (!snapshot.Variants.Contains(photo.Variant) || frame && !photo.CanFrame(snapshot, now))
            return false;
        var current = For(choices, snapshot, photo.Variant, now, false, photo.DetailOnly);
        if (photo.DetailOnly) return current.Angles.Any(p => ReferenceEquals(p, photo));
        if (ReferenceEquals(current.Cover, photo)) return true;

        // A search result can use a different cover with an independent search grant.
        return ReferenceEquals(For(choices, snapshot, photo.Variant, now, true, false).Cover, photo);
    }
}
