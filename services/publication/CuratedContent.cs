using System.Collections.Immutable;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Catalog.Contracts;
using Npgsql;

namespace Catalog.Publication;

public sealed record CuratedPost(string Source, string Host, string Url, string Topic, string Setting, string Position,
    DateOnly Posted, DateTimeOffset Seen, string En, string Tr);
public sealed record CuratedVideo(string Id, string Channel, string Lang, DateTimeOffset Published, string Method,
    string Disclosure, string[] Markets);
/// <summary>One value of the specifications with the page that names it. The revision of the value stays empty until it is written.</summary>
public sealed record CuratedField(string Source, string Host, string Url, DateTimeOffset Seen, FieldValue Value);
/// <summary>A model without a description has neither text, opinions, a video nor prices.</summary>
public sealed record CuratedModel(Variant Variant, string Source, string Host, string Page, string? En, string? Tr,
    CuratedPost[] Posts, CuratedVideo? Video, ListPrice[] Prices, CuratedField[] Fields);
public sealed record CuratedResult(int Models, int Texts, int Opinions, int Videos, int Prices, int Fields, int Written, string[] Missing);

/// <summary>
/// Loads the approved models with their descriptions, opinions, videos, list prices and specifications. The set of the files is the whole
/// set: whatever lost its approval leaves the catalog. The loader reads what a visitor would read, compares it with
/// the files and writes only the sources that differ, so a second run writes nothing and an interrupted run heals.
/// </summary>
public sealed partial class CuratedContent(NpgsqlDataSource reader, NpgsqlDataSource projection, NpgsqlDataSource rights,
    HttpClient web, TimeProvider time, Action<string> say)
{
    /// <summary>The approved records and the sites of each maker. A list price from any other address is refused.</summary>
    private sealed record Approval(ApprovedModel[] Records, Dictionary<string, string[]>? Makers = null);
    private sealed record ApprovedModel(string Id, string Form, string Brand, string Model, string? Option, string Page,
        string Description, Dictionary<string, string> Opinions, Dictionary<string, string> Videos, Dictionary<string, string>? Prices = null);
    private sealed record ModelList(ListedModel[] Models);
    private sealed record ListedModel(string Id, string Brand, string Model, string Form, string Page, Spec[] Specs);
    private sealed record Spec(string Kind, string Unit, string? Label, decimal? Number, string Url, DateOnly Seen);
    private sealed record Entry(string Brand, string Model, string? Option, JsonElement Description, JsonElement[] Opinions, JsonElement[] Videos,
        JsonElement[]? Prices = null);
    private sealed record Words(string En, string Tr);
    private sealed record Opinion(string Url, DateOnly Posted, DateOnly Seen, string Topic, string Setting, string Position, Words Summary);
    private sealed record Video(string Id, string Channel, DateOnly Published, string Lang, string Method, string Disclosure, Checks Checks);
    private sealed record Checks(string[] Regions);

    private const Usage TextUse = Usage.Display | Usage.Commercial | Usage.Store | Usage.Read | Usage.Search;
    private const Usage PostUse = Usage.Display | Usage.Commercial | Usage.Store | Usage.Read;
    private const Usage VideoUse = Usage.Display | Usage.Commercial | Usage.Store | Usage.Embed;
    private const string Player = "YouTube";
    /// <summary>A video that was checked within this time is not asked again, so a restart costs no request.</summary>
    private static readonly TimeSpan Rest = TimeSpan.FromHours(12);
    /// <summary>The database lets a video check stand for a week.</summary>
    private static readonly TimeSpan Approved = TimeSpan.FromDays(7);
    /// <summary>The database shows a post for 365 days after it was seen. The set lets it go a day earlier.</summary>
    private static readonly TimeSpan Kept = TimeSpan.FromDays(364);

    /// <summary>The forums a visitor may be sent to, by host. A post from any other host is refused.</summary>
    private static readonly Dictionary<string, string> Forums = new()
    {
        ["forum.headphones.com"] = "The HEADPHONE Community", ["www.audiosciencereview.com"] = "Audio Science Review",
        ["forum.mp3store.pl"] = "mp3store", ["www.computerbase.de"] = "ComputerBase", ["www.ozbargain.com.au"] = "OzBargain"
    };

    private static readonly JsonSerializerOptions Strict = new(JsonSerializerDefaults.Web)
    {
        AllowDuplicateProperties = false, RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true
    };

    /// <summary>
    /// Reads approved-content.json with its records in content-review.json, and the models and specifications of approved-models.json.
    /// A model of both files has one identity. A record that is missing or changed after its approval stops the whole set with an
    /// <see cref="InvalidDataException"/>, before anything is written.
    /// </summary>
    public static CuratedModel[] Read(string folder)
    {
        T Load<T>(string name) => JsonSerializer.Deserialize<T>(File.ReadAllBytes(Path.Combine(folder, name)), Strict) ??
            throw new InvalidDataException(name + ": empty");
        var entries = Load<Entry[]>("content-review.json").ToLookup(entry => (entry.Brand, entry.Model, entry.Option));
        var approval = Load<Approval>("approved-content.json");
        if (approval.Makers?.Values.SelectMany(sites => sites).FirstOrDefault(name => !Regex.IsMatch(name, @"^([a-z0-9-]+\.)+[a-z]{2,}\z")) is { } site)
            throw new InvalidDataException("No site of a maker: " + site);
        var listed = Load<ModelList>("approved-models.json").Models;
        if (listed.FirstOrDefault(model => !Address().IsMatch(model.Page)) is { } astray) throw new InvalidDataException(astray.Brand + " " + astray.Model + ": no address of a page");
        // One source has one host. The page of a model gives its host the name of the brand, with the region of the site. Any
        // other host stands under its own name.
        static string Region(string host) => host.Split('.')[0] is { Length: 2 } region ? " " + region.ToUpperInvariant() : "";
        var hosts = approval.Records.Select(record => (record.Brand, Host: Host(record.Page))).Concat(listed.Select(model => (model.Brand, Host: Host(model.Page))))
            .GroupBy(page => page.Brand + Region(page.Host)).ToDictionary(same => same.Key, same => same.First().Host);
        string Source(string brand, string host) => hosts.GetValueOrDefault(brand + Region(host)) == host ? brand + Region(host) : host;

        var written = approval.Records.Select(record =>
        {
            var name = record.Brand + " " + record.Model;
            if (entries[(record.Brand, record.Model, record.Option)].ToArray() is not [var entry])
                throw new InvalidDataException(name + ": not recorded once");
            var text = Take<Words>(entry.Description, record.Description, name + ": description");
            var posts = Pick<Opinion>(entry.Opinions, record.Opinions, name, item => item.GetProperty("url") + " " + item.GetProperty("topic"));
            var clip = Pick<Video>(entry.Videos, record.Videos, name, item => item.GetProperty("id").ToString()).FirstOrDefault();
            var prices = Pick<ListPrice>(entry.Prices ?? [], record.Prices ?? [], name, item => item.GetProperty("country").ToString());
            if (prices.Length > 3) throw new InvalidDataException(name + ": more than three list prices");
            if (prices.FirstOrDefault(price => !Sound(price, approval.Makers?.GetValueOrDefault(record.Brand) ?? [])) is { } wrong)
                throw new InvalidDataException(name + ": no list price of the maker: " + wrong.Country);
            if (posts.FirstOrDefault(post => post.Posted > post.Seen) is { } early) throw new InvalidDataException(name + ": seen before it was written: " + early.Url);
            // A post keeps one summary, however many topics it covers. Several approved sentences follow each other.
            var said = posts.ToLookup(post => post.Url, post => post.Summary);
            string Joined(string url, Func<Words, string> lang) => string.Join(" ", said[url].Distinct().Select(lang));
            var voices = posts.Select(post => new CuratedPost(
                    Forums.GetValueOrDefault(Host(post.Url)) ?? throw new InvalidDataException(name + ": no name for the forum of " + post.Url),
                    Host(post.Url), post.Url, post.Topic, post.Setting, post.Position, post.Posted, Day(post.Seen),
                    Joined(post.Url, words => words.En), Joined(post.Url, words => words.Tr))).ToArray();
            if (voices.FirstOrDefault(post => Math.Max(post.En.Length, post.Tr.Length) > 256) is { } wordy)
                throw new InvalidDataException(name + ": the summaries of one post are longer than 256 characters: " + wordy.Url);
            var host = Host(record.Page);
            return new CuratedModel(new(record.Id, record.Brand, record.Model, record.Form), Source(record.Brand, host), host, record.Page, text.En, text.Tr, voices,
                clip == null ? null : new(clip.Id, clip.Channel, clip.Lang, Day(clip.Published), clip.Method, clip.Disclosure, clip.Checks.Regions), prices, []);
        });
        var named = listed.Select(model =>
        {
            var name = model.Brand + " " + model.Model;
            if (model.Specs.FirstOrDefault(spec => !Address().IsMatch(spec.Url) || !new FieldValue("1", spec.Kind, spec.Unit, spec.Number, spec.Label).Valid()) is { } wrong)
                throw new InvalidDataException(name + ": no value or no address of a page: " + wrong.Kind);
            if (model.Specs.GroupBy(spec => spec.Kind).FirstOrDefault(same => same.Count() > 1) is { } both)
                throw new InvalidDataException(name + ": two values: " + both.Key);
            var fields = model.Specs.Select(spec => new CuratedField(Source(model.Brand, Host(spec.Url)), Host(spec.Url), spec.Url, Day(spec.Seen),
                new("", spec.Kind, spec.Unit, spec.Number, spec.Label))).ToArray();
            return new CuratedModel(new(model.Id, model.Brand, model.Model, model.Form), Source(model.Brand, Host(model.Page)), Host(model.Page), model.Page, null, null, [], null, [], fields);
        });
        // The text comes from the first file and the specifications from the second one.
        var models = written.Concat(named).GroupBy(model => model.Variant).Select(same => same.ToArray() switch
        {
            [var only] => only,
            [{ En: not null } text, { En: null } specs] => text with { Fields = specs.Fields },
            _ => throw new InvalidDataException(same.Key.Id + ": recorded twice")
        }).ToArray();
        if (models.Length == 0) throw new InvalidDataException("No approved model.");
        if (models.GroupBy(model => model.Variant.Id).FirstOrDefault(same => same.Count() > 1) is { } twice)
            throw new InvalidDataException(twice.Key + ": two models under one identity");
        if (models.GroupBy(model => (model.Variant.Brand + " " + model.Variant.Model).ToUpperInvariant()).FirstOrDefault(same => same.Count() > 1) is { } twins)
            throw new InvalidDataException(string.Join(" and ", twins.Select(model => model.Variant.Id)) + ": two identities for one model");
        if (models.FirstOrDefault(model => !Regex.IsMatch(model.Variant.Id, @"^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}\z") ||
                model.Variant.Form is not ("over-ear" or "on-ear" or "in-ear" or "wireless-in-ear")) is { } odd)
            throw new InvalidDataException(odd.Variant.Id + ": no identity or no form of a model");
        return models;
    }

    /// <summary>An address that the table of the specifications takes. It has no query.</summary>
    [GeneratedRegex(@"^https://[a-z0-9][a-z0-9.-]{1,78}[a-z0-9]/[A-Za-z0-9._~/%+-]{0,400}\z")]
    private static partial Regex Address();

    private static string Host(string url) => new Uri(url).Host;
    private static DateTimeOffset Day(DateOnly day) => new(day, default, TimeSpan.Zero);

    /// <summary>
    /// Whether a price comes from a page of its maker, in euros or the money of its country. EU stands for all countries of the
    /// euro. Without an amount the status has to say why. The table takes whatever passes here, so no run stops halfway.
    /// </summary>
    private static bool Sound(ListPrice price, string[] sites)
    {
        try
        {
            var region = new RegionInfo(price.Country == "EU" ? "DE" : price.Country);
            return (price.Country == "EU" || price.Country == region.TwoLetterISORegionName) && price.Country.Length == 2 && price.Url.Length <= 512 &&
                sites.Any(site => Regex.IsMatch(price.Url, @"^https://([a-z0-9-]+\.)*" + Regex.Escape(site) +
                    @"/[^\s\p{Cc}<>""?#]*(\?(country=[A-Z]{2}|variant=[A-Za-z0-9-]+))?\z")) &&
                !string.IsNullOrWhiteSpace(price.Seller) && Regex.IsMatch(price.Seller, @"^[^\p{Cc}<>]{1,100}\z") &&
                (price.Amount is { } amount
                    ? amount is > 0 and < 10000000000 && amount.Scale <= 2 && (price.Currency == "EUR" || price.Currency == region.ISOCurrencySymbol) &&
                        price.Status is null or "available" or "out-of-stock" or "discontinued"
                    : price is { Currency: null, TaxIncluded: null, Status: "discontinued" or "unpublished" });
        }
        catch (ArgumentException) { return false; }
    }

    private static T[] Pick<T>(JsonElement[] items, Dictionary<string, string> approved, string name, Func<JsonElement, string> key)
    {
        var found = items.Where(item => approved.ContainsKey(key(item))).ToArray();
        if (approved.Keys.Except(found.Select(key)).FirstOrDefault() is { } gone) throw new InvalidDataException(name + ": approved but not recorded: " + gone);
        if (found.Length != approved.Count) throw new InvalidDataException(name + ": recorded twice");
        return found.Select(item => Take<T>(item, approved[key(item)], name + ": " + key(item))).ToArray();
    }

    private static T Take<T>(JsonElement item, string digest, string place)
    {
        if (Digest(item) != digest) throw new InvalidDataException(place + ": changed after its approval");
        try { return item.Deserialize<T>(Strict) ?? throw new JsonException(); }
        catch (JsonException) { throw new InvalidDataException(place + ": incomplete"); }
    }

    /// <summary>
    /// The digest of an approval: SHA-256 of the UTF-8 object with sorted keys and no spaces after separators. The writer of the
    /// framework escapes more characters than the approval does, so the few escapes are written here.
    /// </summary>
    private static string Digest(JsonElement item)
    {
        var text = new StringBuilder();
        Write(item);
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text.ToString())));

        void Write(JsonElement value)
        {
            if (value.ValueKind == JsonValueKind.Object)
                List('{', '}', value.EnumerateObject().OrderBy(pair => pair.Name, StringComparer.Ordinal), pair => { Quote(pair.Name); text.Append(':'); Write(pair.Value); });
            else if (value.ValueKind == JsonValueKind.Array) List('[', ']', value.EnumerateArray(), Write);
            else if (value.ValueKind == JsonValueKind.String) Quote(value.GetString()!);
            else text.Append(value.GetRawText());
        }
        void List<T>(char open, char close, IEnumerable<T> values, Action<T> write)
        {
            text.Append(open);
            var first = true;
            foreach (var value in values)
            {
                if (!first) text.Append(',');
                first = false;
                write(value);
            }
            text.Append(close);
        }
        void Quote(string value)
        {
            text.Append('"');
            foreach (var c in value)
                _ = c switch
                {
                    '"' or '\\' => text.Append('\\').Append(c), '\n' => text.Append("\\n"), '\r' => text.Append("\\r"), '\t' => text.Append("\\t"),
                    '\b' => text.Append("\\b"), '\f' => text.Append("\\f"), < ' ' => text.Append("\\u").Append(((int)c).ToString("x4")), _ => text.Append(c)
                };
            text.Append('"');
        }
    }

    /// <summary>
    /// Loads the set of a folder once, or every day until it is stopped. A run that broke off is repeated after five minutes,
    /// so a database that starts late costs no day. Answers 0 when the last run showed the set as approved, and 1 otherwise.
    /// </summary>
    public async Task<int> RunAsync(string folder, bool watch, Action<string> warn, CancellationToken stop)
    {
        var code = 1;
        try
        {
            while (true)
            {
                var pause = TimeSpan.FromHours(24);
                try
                {
                    var loaded = await LoadAsync(Read(folder), stop);
                    say($"{loaded.Models} models, {loaded.Texts} texts, {loaded.Opinions} opinions, {loaded.Videos} videos, {loaded.Prices} list prices, {loaded.Fields} specifications, {loaded.Written} changes");
                    if (loaded.Missing.Length > 0) warn("Not shown as approved: " + string.Join(", ", loaded.Missing));
                    code = loaded.Missing.Length > 0 ? 1 : 0;
                }
                catch (Exception error) when (error is InvalidDataException or JsonException or FormatException or KeyNotFoundException or IOException or
                    UnauthorizedAccessException or NpgsqlException or TimeoutException)
                {
                    warn("The content was not loaded. " + error.Message);
                    code = 1;
                    pause = TimeSpan.FromMinutes(5);
                }
                if (!watch) return code;
                await Task.Delay(pause, time, stop);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { return code; }
    }

    public async Task<CuratedResult> LoadAsync(CuratedModel[] models, CancellationToken cancel)
    {
        var written = 0;
        var now = time.GetUtcNow();
        var oldest = now - Kept;
        // The day of a reader can be one ahead of UTC.
        if (models.FirstOrDefault(model => model.Prices.Any(price => Day(price.Seen) > now.AddDays(1))) is { } early)
            throw new InvalidDataException(early.Variant.Brand + " " + early.Variant.Model + ": a list price from a day to come");
        if (models.FirstOrDefault(model => model.Fields.Any(field => field.Seen > now)) is { } hasty)
            throw new InvalidDataException(hasty.Variant.Brand + " " + hasty.Variant.Model + ": a specification from a day to come");
        foreach (var url in models.SelectMany(model => model.Posts.Where(post => post.Seen <= oldest).Select(post => post.Url)
                .Concat(model.Prices.Where(price => price.Ends <= now).Select(price => price.Url))).Distinct())
            say("Seen too long ago to be shown: " + url);
        models = [.. models.Select(model => model with { Posts = [.. model.Posts.Where(post => post.Seen > oldest)] })];
        var variants = models.Select(model => model.Variant).ToImmutableArray();
        var catalog = await CatalogAsync(cancel);
        if (catalog == null || !catalog.Variants.ToHashSet().SetEquals(variants))
        {
            // The prices of a model that leaves go first. After an interruption the catalog still names it to the next run.
            await PriceAsync([.. (catalog?.Variants ?? []).Where(old => variants.All(kept => kept.Id != old.Id)).Select(old => (old.Id, Array.Empty<ListPrice>()))], cancel);
            await using var writer = await projection.OpenConnectionAsync(cancel);
            await PostgresPublisher.PublishAsync(writer, new((catalog?.PublicationVersion ?? 0) + 1, await RightsVersion(cancel), variants,
                ImmutableDictionary<string, Grant>.Empty, [], []), cancel);
            written++;
        }

        // A market without a video of the set may still show one that lost its approval.
        var markets = models.SelectMany(model => model.Video?.Markets ?? []).Append("TR").Distinct().ToArray();
        var pages = await PagesAsync(models, markets, cancel);
        var wrong = Wrong(models, pages);
        if (wrong.Count > 0)
        {
            await WriteAsync(models, pages, wrong, cancel);
            written += wrong.Count;
            pages = await PagesAsync(models, markets, cancel);
            wrong = Wrong(models, pages);
        }
        if (await ListAsync(models, pages, cancel) + await PlayAsync(models, pages, cancel) is var more and > 0)
        {
            written += more;
            pages = await PagesAsync(models, markets, cancel);
        }
        var seen = models.Select(model => pages[model.Variant.Id]).ToArray();
        var unseen = models.Where(model => model.Video is { } clip && clip.Markets.Any(market => pages[model.Variant.Id][market].ReviewVideos.All(old => old.VideoId != clip.Id)))
            .Select(model => model.Variant.Brand + " " + model.Variant.Model + ": video " + model.Video!.Id);
        return new(seen.Count(page => page["TR"].Variants.Length == 1), seen.Sum(page => page["TR"].Editorial.Length),
            seen.Sum(page => page["TR"].Opinions.Sum(group => group.References.Length)),
            seen.Count(page => page.Values.Any(market => market.ReviewVideos.Length > 0)),
            seen.Sum(page => page["TR"].ListPrices.Values.Sum(prices => prices.Length)), seen.Sum(page => page["TR"].Fields.Length), written, [.. wrong.Concat(unseen).Order(StringComparer.Ordinal)]);
    }

    private async Task<Snapshot?> CatalogAsync(CancellationToken cancel)
    {
        await using var command = reader.CreateCommand("SELECT payload::text FROM read_model.catalog");
        return await command.ExecuteScalarAsync(cancel) is string payload ? JsonSerializer.Deserialize<Snapshot>(payload) : null;
    }

    /// <summary>The writing roles cannot read the counter of the rights. A change that is taken back names it.</summary>
    private async Task<long> RightsVersion(CancellationToken cancel)
    {
        await using var desk = await rights.OpenConnectionAsync(cancel);
        await using var undone = await desk.BeginTransactionAsync(cancel);
        return await PostgresPublisher.ChangeGrantAsync(desk, "counter", new(long.MaxValue, Usage.None, DateTimeOffset.UnixEpoch), cancel) - 1;
    }

    /// <summary>The page of each model. A video alone depends on the market, so the other markets answer with the short page that carries it.</summary>
    private async Task<Dictionary<string, Dictionary<string, Snapshot>>> PagesAsync(CuratedModel[] models, string[] markets, CancellationToken cancel)
    {
        var pages = models.ToDictionary(model => model.Variant.Id, _ => new Dictionary<string, Snapshot>());
        await using var link = await reader.OpenConnectionAsync(cancel);
        foreach (var part in pages.Keys.Chunk(20))
        {
            await using var command = new NpgsqlCommand("""
                SELECT id,market,CASE market WHEN 'TR' THEN read_model.detail(ARRAY[id],place) ELSE read_model.slice(ARRAY[id],place,false) END::text
                FROM unnest($1::text[]) id CROSS JOIN unnest($2::text[]) market, jsonb_build_object('Market',market,'ShipTo',market,'Currency','USD') place
                """, link);
            command.Parameters.AddWithValue(part);
            command.Parameters.AddWithValue(markets);
            await using var rows = await command.ExecuteReaderAsync(cancel);
            while (await rows.ReadAsync(cancel)) pages[rows.GetString(0)][rows.GetString(1)] = JsonSerializer.Deserialize<Snapshot>(rows.GetString(2))!;
        }
        return pages;
    }

    /// <summary>The sources whose texts, posts or specifications differ from the files. Such a source is written again as a whole.</summary>
    private static HashSet<string> Wrong(CuratedModel[] models, Dictionary<string, Dictionary<string, Snapshot>> pages)
    {
        var wrong = new HashSet<string>();
        foreach (var model in models)
        {
            var page = pages[model.Variant.Id]["TR"];
            // What came another way names the terms of its license and not the host, so it is left alone.
            var texts = page.Editorial.Where(text => text.Kind == "description" && text.License == Host(text.Url)).Select(text => (text.Lang, text.Body, text.Source, text.License, text.Url)).ToHashSet();
            texts.SymmetricExceptWith(Texts(model).Select(text => (text.Lang, text.Body, model.Source, model.Host, model.Page)));
            wrong.UnionWith(texts.Select(text => text.Source));

            var fields = page.Fields.SelectMany(field => field.Proofs.Where(proof => proof.License == Host(proof.Url))
                .Select(proof => new CuratedField(proof.Source, proof.License, proof.Url, proof.ObservedAt, field.Value with { Revision = "" }))).ToHashSet();
            fields.SymmetricExceptWith(model.Fields);
            wrong.UnionWith(fields.Select(field => field.Source));

            // Posts that came another way, from a forum outside the list, are left alone.
            var groups = page.Opinions.Where(group => group.Category == "community").ToArray();
            var posts = groups.SelectMany(group => group.References.Where(post => Forums.ContainsValue(post.Source)).Select(post => (post.Source, Host: post.License, post.Url, group.Topic, group.Setting,
                post.Posted, Seen: post.ObservedAt, En: post.SummaryEn, Tr: post.SummaryTr))).ToHashSet();
            posts.SymmetricExceptWith(model.Posts.Select(post => (post.Source, post.Host, post.Url, post.Topic, post.Setting, (DateOnly?)post.Posted, post.Seen, (string?)post.En, (string?)post.Tr)));
            wrong.UnionWith(posts.Select(post => post.Source));
            // A post does not carry its position. The count of a group that holds exactly its posts of the set gives a wrong one away.
            foreach (var group in groups.Where(group => group.References.All(post => Forums.ContainsValue(post.Source)) && !posts.Any(post => (post.Topic, post.Setting) == (group.Topic, group.Setting))))
            {
                int Count(string position) => model.Posts.Count(post => (post.Topic, post.Setting, post.Position) == (group.Topic, group.Setting, position));
                if ((group.Positive, group.Mixed, group.Negative) != (Count("positive"), Count("mixed"), Count("negative")))
                    wrong.UnionWith(group.References.Select(post => post.Source));
            }
        }
        return wrong;
    }

    /// <summary>
    /// A new grant withdraws everything of a source, so its texts, posts and specifications are written again under it. A source
    /// that no model names any more gets a grant without a use. A version is the millisecond of its writing: later than any
    /// earlier one, without a record of the earlier ones.
    /// </summary>
    private async Task WriteAsync(CuratedModel[] models, Dictionary<string, Dictionary<string, Snapshot>> pages, HashSet<string> wrong, CancellationToken cancel)
    {
        var version = time.GetUtcNow().ToUnixTimeMilliseconds();
        var hardware = models.ToDictionary(model => model.Variant.Id, model => Hardware(pages[model.Variant.Id]) ?? version);
        await using var desk = await rights.OpenConnectionAsync(cancel);
        await using (var work = await desk.BeginTransactionAsync(cancel))
        {
            foreach (var model in models.Where(model => hardware[model.Variant.Id] == version))
                await Ask(desk, "rights.bind_hardware($1,$2,$3)", cancel, JsonSerializer.SerializeToDocument(model.Variant), version, version.ToString());
            var given = models.SelectMany(Given).Distinct().ToLookup(item => (item.Source, item.Host), item => item.Topic);
            foreach (var source in given.Where(source => wrong.Contains(source.Key.Source)))
                await Permit(source.Key.Source, source.Key.Host, source, TextUse);
            foreach (var (host, name) in Forums.Where(forum => wrong.Contains(forum.Value))) await Permit(name, host, ["community"], PostUse);
            foreach (var name in wrong.Except(given.Select(source => source.Key.Source)).Except(Forums.Values))
                await PostgresPublisher.ChangeGrantAsync(desk, name, new(version, Usage.None, time.GetUtcNow()), cancel);
            foreach (var model in models.Where(model => wrong.Contains(model.Source)))
                foreach (var (lang, body) in Texts(model))
                    await Ask(desk, "rights.publish_text($1,$2,$3,'description',$4,$5,$5,$6,$7,$8,(SELECT ticket FROM rights.text_revision WHERE id=$1 AND lang=$3 AND field='description'))",
                        cancel, model.Variant.Id, hardware[model.Variant.Id], lang, model.Source, version, model.Page, body, Hash(body));
            foreach (var model in models)
                foreach (var field in model.Fields.Where(field => wrong.Contains(field.Source)))
                    await Ask(desk, "rights.publish_field($1)", cancel, JsonSerializer.SerializeToDocument(new FieldEvent(model.Variant, hardware[model.Variant.Id],
                        field.Value with { Revision = hardware[model.Variant.Id].ToString() }, field.Source, version, version, 0, field.Url, Hash(field.Url), field.Seen)));
            await work.CommitAsync(cancel);
        }

        await using var writer = await projection.OpenConnectionAsync(cancel);
        foreach (var model in models)
            foreach (var post in model.Posts.Where(post => wrong.Contains(post.Source)))
            {
                // The record keeps no copy of the post and no name of its writer. The address stands for both.
                var digest = Hash(post.Url);
                var writerOfPost = new Guid(SHA256.HashData(Encoding.UTF8.GetBytes(post.Url)).AsSpan(0, 16));
                if (await PostgresPublisher.RecordOpinionAsync(writer, new(model.Variant, hardware[model.Variant.Id], post.Source, "community", version, version,
                        digest, post.Url, post.Topic, post.Setting, post.Position, post.Seen, post.Posted), cancel) is { } key)
                    await Ask(desk, "rights.review_opinion($1,$2,$3,$3,$4,$5)", cancel, key, digest, writerOfPost, post.En, post.Tr);
            }

        async Task Permit(string name, string host, IEnumerable<string> topics, Usage use)
        {
            var until = time.GetUtcNow().AddYears(10);
            await PostgresPublisher.ChangeGrantAsync(desk, name, new(version, use, until), cancel);
            foreach (var field in topics) await Ask(desk, "rights.set_field($1,$2,$3,$3,$4,$5,$6,$6,$7)", cancel, name, field, version, (int)use, host.Replace('.', '-'), host, until);
        }
    }

    private static (string Lang, string Body)[] Texts(CuratedModel model) => model is { En: { } en, Tr: { } tr } ? [("en", en), ("tr", tr)] : [];

    /// <summary>What the makers and the other pages give for a model: a description and its specifications.</summary>
    private static IEnumerable<(string Source, string Host, string Topic)> Given(CuratedModel model) =>
        Texts(model).Select(_ => (model.Source, model.Host, "description")).Concat(model.Fields.Select(field => (field.Source, field.Host, field.Value.Kind)));

    /// <summary>Writes the list prices of each model whose page has others. A page carries those of every country.</summary>
    private Task<int> ListAsync(CuratedModel[] models, Dictionary<string, Dictionary<string, Snapshot>> pages, CancellationToken cancel) =>
        PriceAsync([.. models.Where(model => !pages[model.Variant.Id]["TR"].ListPrices.GetValueOrDefault(model.Variant.Id, []).ToHashSet().SetEquals(model.Prices))
            .Select(model => (model.Variant.Id, model.Prices))], cancel);

    private async Task<int> PriceAsync((string Id, ListPrice[] Prices)[] due, CancellationToken cancel)
    {
        if (due.Length == 0) return 0;
        await using var desk = await rights.OpenConnectionAsync(cancel);
        foreach (var (id, prices) in due)
            await Ask(desk, "rights.set_list_prices($1,$2)", cancel, id, JsonSerializer.SerializeToDocument(prices));
        return due.Length;
    }

    /// <summary>The hardware version of a page, or null when the page shows nothing of the model. The label of a version is its number.</summary>
    private static long? Hardware(Dictionary<string, Snapshot> page) =>
        page.Values.SelectMany(market => market.Editorial.Select(text => text.Revision).Concat(market.Opinions.Select(group => group.Revision))
            .Concat(market.ReviewVideos.Select(clip => clip.Revision)).Concat(market.Fields.Select(field => field.Value.Revision))).FirstOrDefault() is { } label && long.TryParse(label, out var version) ? version : null;

    private static string Hash(string text) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));

    private static async Task<object?> Ask(NpgsqlConnection link, string call, CancellationToken cancel, params object[] values)
    {
        await using var command = new NpgsqlCommand("SELECT " + call, link);
        foreach (var value in values) command.Parameters.AddWithValue(value);
        return await command.ExecuteScalarAsync(cancel);
    }

    /// <summary>
    /// Renews the check of each approved video with the answer of YouTube. A removed, hidden or changed video leaves the pages.
    /// Without an answer the last check stands until it expires. YouTube turns a whole server away with the answer it gives for a
    /// private video, so a run in which every video is refused judges none of them.
    /// </summary>
    private async Task<int> PlayAsync(CuratedModel[] models, Dictionary<string, Dictionary<string, Snapshot>> pages, CancellationToken cancel)
    {
        int written = 0;
        long? grant = (await CatalogAsync(cancel))!.Grants.GetValueOrDefault(Player) is { } given && given.Allowed.HasFlag(VideoUse) ? given.Version : null;
        static bool Holds(CuratedVideo? clip, ReviewVideo old) => clip != null && clip.Markets.Contains(old.Market) &&
            (old.VideoId, old.Channel, old.Lang, old.PublishedAt, old.Method, old.Disclosure) == (clip.Id, clip.Channel, clip.Lang, clip.Published, clip.Method, clip.Disclosure);
        var due = new List<(CuratedModel Model, long Hardware, ReviewVideo[] Shown, bool? Stands, DateTimeOffset Checked)>();
        foreach (var model in models)
        {
            if (Hardware(pages[model.Variant.Id]) is not { } hardware) continue;
            var shown = pages[model.Variant.Id].SelectMany(market => market.Value.ReviewVideos).ToArray();
            var rested = time.GetUtcNow() - Rest;
            if (shown.All(old => Holds(model.Video, old) && old.CheckedAt > rested) && shown.Length == (model.Video?.Markets.Length ?? 0)) continue;
            var answer = model.Video == null ? false : await StandsAsync(model.Variant, model.Video, cancel);
            due.Add((model, hardware, shown, answer, time.GetUtcNow()));
        }
        var asked = due.Where(item => item.Model.Video != null).ToArray();
        var barred = asked.Length > 1 && asked.All(item => item.Stands == false);
        if (barred) say("YouTube refused every video, so none of them was judged.");

        await using var desk = await rights.OpenConnectionAsync(cancel);
        foreach (var (model, hardware, shown, answer, now) in due)
        {
            var clip = model.Video;
            var stands = barred && clip != null ? null : answer;
            await using var work = await desk.BeginTransactionAsync(cancel);
            if (stands == true)
            {
                if (grant == null) await PostgresPublisher.ChangeGrantAsync(desk, Player, new((grant = now.ToUnixTimeMilliseconds()).Value, VideoUse, now.AddYears(10)), cancel);
                foreach (var market in clip!.Markets)
                    await Decide(market, clip.Id, clip.Channel, clip.Lang, clip.Published, clip.Method, clip.Disclosure, true);
            }
            foreach (var old in shown.Where(old => stands == false || (stands == true ? !clip!.Markets.Contains(old.Market) : !Holds(clip, old))))
                await Decide(old.Market, old.VideoId, old.Channel, old.Lang, old.PublishedAt, old.Method, old.Disclosure, false);
            await work.CommitAsync(cancel);

            async Task Decide(string market, string id, string channel, string lang, DateTimeOffset published, string method, string disclosure, bool allowed)
            {
                await Ask(desk, "rights.review_video($1,NULL,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$14)", cancel, JsonSerializer.SerializeToDocument(model.Variant),
                    hardware, market, Player, grant ?? 0, id, channel, lang, published, now, now + Approved, method, disclosure, allowed);
                written++;
            }
        }
        return written;
    }

    /// <summary>Whether the video still exists, may be embedded and belongs to its channel. Null without a clear answer.</summary>
    private async Task<bool?> StandsAsync(Variant model, CuratedVideo clip, CancellationToken cancel)
    {
        bool? Say(bool? stands, string reason)
        {
            say(model.Brand + " " + model.Model + ": video " + clip.Id + " " + reason);
            return stands;
        }
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(TimeSpan.FromSeconds(20));
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, "https://www.youtube.com/oembed?format=json&url=" +
                Uri.EscapeDataString("https://www.youtube.com/watch?v=" + clip.Id));
            request.Headers.UserAgent.ParseAdd("catalog-video-check");
            using var response = await web.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, limit.Token);
            if (response.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden or HttpStatusCode.NotFound)
                return Say(false, "is removed, private or not for other sites");
            if (response.StatusCode != HttpStatusCode.OK) return Say(null, "was not checked: status " + (int)response.StatusCode);
            await response.Content.LoadIntoBufferAsync(65536, limit.Token);
            using var answer = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(limit.Token), cancellationToken: limit.Token);
            var channel = answer.RootElement.GetProperty("author_name").GetString() ?? throw new JsonException();
            return channel == clip.Channel ? true : Say(false, "belongs to another channel now");
        }
        catch (Exception error) when (error is HttpRequestException or IOException or JsonException or KeyNotFoundException or InvalidOperationException ||
            error is OperationCanceledException && !cancel.IsCancellationRequested)
        {
            return Say(null, "was not checked: no answer");
        }
    }
}
