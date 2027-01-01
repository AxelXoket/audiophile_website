using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Catalog.Contracts;

namespace Catalog.PublicApi;

/// <summary>A fact that a search asks for, such as a closed back or 80 ohms. One of the labels is enough.</summary>
public sealed record Trait(string Kind, string[]? Labels = null, decimal? Number = null);

/// <summary>
/// A search read word by word. Every word stands in the name of a model, in any order. A number stands there whole, because a changed
/// one can mean a different headphone. The words for a fact ask for that fact, and the words for a headphone itself ask for nothing.
/// </summary>
public sealed partial record SearchWords(string[] Words, string[] Numbers, Trait[] Traits)
{
    // Without marks, spaces and hyphens. Shops call a headphone that rests on the ear and one that closes around it kulak üstü alike, and a
    // wireless in-ear is an in-ear too.
    private static readonly Dictionary<string, Trait?> Meanings = new (Trait? Fact, string Words)[]
    {
        (null, "kulaklik kulakligi kulakliklar kulakliklari headphone headphones earphone earphones headset headsets driver drivers surucu suruculu"),
        (new("connection", ["wireless"]), "kablosuz wireless bluetooth"), (new("connection", ["wired"]), "kablolu wired"),
        (new("form", ["in-ear", "wireless-in-ear"]), "kulakici inear inears iem iems earbud earbuds"), (new("form", ["wireless-in-ear"]), "tws truewireless"),
        (new("form", ["over-ear"]), "kulakcevreleyen overear overears"), (new("form", ["on-ear", "over-ear"]), "kulakustu"),
        (new("form", ["on-ear"]), "kulakuzerineoturan onear onears"),
        (new("enclosure", ["open"]), "acikarkali arkasiacik acikarka acik openback open"),
        (new("enclosure", ["closed"]), "kapaliarkali arkasikapali kapaliarka kapali closedback closed"),
        (new("enclosure", ["semi-open"]), "yariacikarkali yariacikarka yariacik semiopenback semiopen"),
        (new("driver", ["planar"]), "duzlemselmanyetik planarmanyetik planarmagnetic duzlemsel planar"),
        (new("driver", ["dynamic"]), "dinamik dynamic"), (new("driver", ["hybrid"]), "hibrit hybrid"),
        (new("driver", ["armature"]), "dengeliarmatur balancedarmature armatur armature"),
        (new("driver", ["electrostatic"]), "elektrostatik electrostatic")
    }.SelectMany(row => row.Words.Split(' '), (row, word) => (word, row.Fact)).ToDictionary(row => row.word, row => row.Fact);

    [GeneratedRegex(@"(?<![\p{L}\p{N}.,])([0-9]{1,5}(?:[.,][0-9]{1,2})?)[\s-]*(?:ohms?|ω)(?![\p{L}\p{N}])", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Ohms();

    // The ending that Turkish and English set after an apostrophe.
    [GeneratedRegex(@"(?<=\p{L})['\u2019]\p{L}{1,4}(?!\p{L})")]
    private static partial Regex Ending();

    public static SearchWords Read(string text)
    {
        List<string> words = [];
        List<Trait> traits = [];
        text = Ohms().Replace(Ending().Replace(text, ""), match =>
        {
            traits.Add(new("impedance", Number: decimal.Parse(match.Groups[1].Value.Replace(',', '.'), CultureInfo.InvariantCulture)));
            return " ";
        });
        var parts = Plain(text, ' ').Split(' ', StringSplitOptions.RemoveEmptyEntries);
        for (int next = 0, size; next < parts.Length; next += size)
        {
            // The longest phrase first: a closed back is more than something closed.
            for (size = Math.Min(3, parts.Length - next); size > 0; size--)
                if (Meanings.TryGetValue(string.Concat(parts[next..(next + size)]), out var meaning))
                {
                    if (meaning != null) traits.Add(meaning);
                    break;
                }
            if (size > 0) continue;
            words.Add(parts[next].Replace("he1k", "he1000", StringComparison.Ordinal));
            size = 1;
        }
        return new([.. words.Distinct()], [.. words.SelectMany(Runs).Distinct()], [.. traits.Distinct()]);
    }

    public bool Describe(Variant variant, FieldValue[] fields) =>
        Plain(variant.Brand + variant.Model) is var name && Words.All(word => name.Contains(word, StringComparison.Ordinal)) &&
        Numbers.All(Runs(variant.Model).Contains) && Traits.All(trait => trait.Kind switch
        {
            "form" => trait.Labels!.Contains(variant.Form),
            "connection" => trait.Labels!.Contains(Connection(variant, fields)),
            _ => fields.Any(field => field.Kind == trait.Kind && (trait.Labels == null || trait.Labels.Contains(field.Label)) &&
                (trait.Number == null || field.Number == trait.Number))
        });

    public static string Connection(Variant variant, FieldValue[] fields) =>
        variant.Form == "wireless-in-ear" || fields.Any(field => field.Kind == "wireless") ? "wireless" : "wired";

    /// <summary>Every number of a text, in the digits of its own script.</summary>
    private static IEnumerable<string> Runs(string text) =>
        string.Concat(text.EnumerateRunes().Select(rune => Rune.IsDigit(rune) ? rune.ToString() : " ")).Split(' ', StringSplitOptions.RemoveEmptyEntries);

    /// <summary>Small letters without their marks, as a keyboard without Turkish letters writes them.</summary>
    private static string Plain(string text, char? between = null)
    {
        var plain = new StringBuilder();
        foreach (var rune in text.Replace('ı', 'i').Replace('İ', 'i').ToLowerInvariant().Normalize(NormalizationForm.FormD).EnumerateRunes())
            if (Rune.IsLetterOrDigit(rune)) plain.Append(rune);
            else if (between != null && Rune.GetUnicodeCategory(rune) != UnicodeCategory.NonSpacingMark) plain.Append(between);
        return plain.ToString();
    }
}
