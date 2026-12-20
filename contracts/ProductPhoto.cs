using System.Security.Cryptography;
using System.Text;

namespace Catalog.Contracts;

public sealed record PhotoOrigin(string Sha256, int Width, int Height);

// Each contour contains alternating x and y coordinates on the original file.
public sealed record SubjectMask(string OriginalSha256, int[][] Contours)
{
    public bool Fits(string hash, int width, int height)
    {
        if (OriginalSha256 != hash || Contours is not { Length: >= 1 and <= 32 }) return false;
        int left = width, right = 0, top = height, bottom = 0, count = 0;
        foreach (var ring in Contours)
        {
            if (ring == null || ring.Length < 6 || ring.Length % 2 != 0 || (count += ring.Length) > 8192) return false;
            long area = 0;
            for (int i = 0; i < ring.Length; i += 2)
            {
                int x = ring[i], y = ring[i + 1], next = (i + 2) % ring.Length;
                if (x < 0 || x > width || y < 0 || y > height) return false;
                area += (long)x * ring[next + 1] - (long)y * ring[next];
                left = Math.Min(left,x);
                right = Math.Max(right,x);
                top = Math.Min(top,y);
                bottom = Math.Max(bottom,y);
            }
            if (area == 0) return false;
        }
        // A 1720-pixel subject must not require more than 2x enlargement.
        return Math.Max(right - left, bottom - top) >= 860;
    }
}

public sealed record PhotoInfo(string Url, int Width, int Height, string Source, string Credit, string License)
{
    public PhotoOrigin? Original { get; init; }
    public string? Processing { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public SubjectMask? Mask { get; init; }
    public string Kind => Processing == null ? "original" : "enhanced";
}

public sealed record ProductPhoto(Variant Variant, string Sha256, long GrantVersion, PhotoInfo Info,
    Func<bool> Available, Func<CancellationToken, ValueTask<ReadOnlyMemory<byte>>> ReadAsync)
{
    public bool DetailOnly { get; init; }
    public SubjectMask? Mask { get; init; }
    public ProductPhoto? Presentation { get; init; }
    public IReadOnlyList<ProductPhoto> Alternatives { get; init; } = [];
    public string GrantKey => Key(Variant.Id, Info.Original?.Sha256 ?? Sha256);

    public IEnumerable<ProductPhoto> Originals()
    {
        yield return this;
        foreach (var other in Alternatives) yield return other;
    }

    public ProductPhoto? Select(Snapshot snapshot, Variant variant, DateTimeOffset now, bool search) =>
        Authorized(snapshot, variant, now, search).FirstOrDefault(p => !p.DetailOnly);

    public IEnumerable<ProductPhoto> Authorized(Snapshot snapshot, Variant variant, DateTimeOffset now, bool search)
    {
        foreach (var source in Originals())
        {
            if (source.Info.Processing != null || source.Info.Original is { } origin && origin.Sha256 != source.Sha256 ||
                !source.Visible(snapshot, variant, now, search)) continue;
            var preview = source.Presentation;
            yield return preview?.Info.Processing != null && preview.Info.Original?.Sha256 == source.Sha256 &&
                preview.GrantVersion == source.GrantVersion && preview.Visible(snapshot, variant, now, search)
                ? preview : source;
        }
    }

    public bool CanFrame(Snapshot snapshot, DateTimeOffset now) =>
        !DetailOnly && Mask != null && Mask.OriginalSha256 == Info.Original?.Sha256 &&
        snapshot.Grants.TryGetValue(GrantKey, out var grant) &&
        grant.Allows(GrantVersion, Required | Usage.EditMedia, now);

    public static string Key(string variant, string digest) => "photo:" + Convert.ToHexStringLower(
        SHA256.HashData(Encoding.UTF8.GetBytes(variant + ":" + digest)));

    public const Usage Required = Usage.Read | Usage.Store | Usage.Display | Usage.Media | Usage.Commercial;

    public bool Visible(Snapshot snapshot, Variant variant, DateTimeOffset now, bool search) =>
        variant == Variant && snapshot.Grants.TryGetValue(GrantKey, out var grant) &&
        grant.Allows(GrantVersion, Required | (search ? Usage.Search : Usage.None) |
            (Info.Processing == null ? Usage.None : Usage.EditMedia), now) && Available();
}
