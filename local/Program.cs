using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Npgsql;

// Runs the site on this computer with a database that stays.
// The "site" folder holds everything that cannot be made again: the database, the keys and the settings.
const int Port = 15432;
// Raise it when a start needs something that an earlier build of the site does not know.
const string Build = "3 ";
var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
string? home = null, source = null;
var words = args is ["update" or "start" or "backup", ..] ? 1 : args is ["domain", _, ..] ? 2 : args is ["account", _, _, ..] ? 3 : 0;
var known = words > 0 && (args.Length - words) % 2 == 0;
for (var i = words; known && i < args.Length; i += 2)
    if (args[i] == "--home") home = args[i + 1];
    else if (args[i] == "--postgres" && args[0] == "update") source = args[i + 1];
    else known = false;
if (!known)
{
    Console.Error.WriteLine("Usage: update [--postgres <folder with bin, lib and share>] | account <username> <email> | domain <name or localhost> | start | backup, each with an optional --home <folder>");
    return 2;
}
home = Path.GetFullPath(home ?? Path.Combine(profile, "audiophile-catalog"));
string At(params string[] parts) => Path.Combine([home, .. parts]);
var control = At("postgres", "bin", "pg_ctl.exe");
var node = At("app", "web", "node.exe");
var dotnet = Path.GetFullPath(Path.Combine(RuntimeEnvironment.GetRuntimeDirectory(), "../../../dotnet.exe"));

// Ctrl+C never ends this program halfway. The build tools stop on their own, and the running site stops in order.
var stop = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
using var interrupt = PosixSignalRegistration.Create(PosixSignal.SIGINT, signal => { signal.Cancel = true; stop.TrySetResult(); });
try
{
    // Other accounts of this computer can read new folders outside the profile.
    if (!home.StartsWith(profile + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Choose a --home inside " + profile + ".");
    Directory.CreateDirectory(At("log"));
    using var single = Hold();
    await EndLeftovers();
    if (args[0] == "update") await Update();
    else if (!File.Exists(At("ready"))) throw new InvalidOperationException("Run update first.");
    else if (args[0] == "account") await Account(args[1], args[2]);
    else if (args[0] == "domain") Domain(args[1].ToLowerInvariant());
    else if (args[0] == "start") await Start();
    else Backup();
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine(error.Message);
    return 1;
}

FileStream Hold()
{
    try { return new FileStream(At("running"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
    catch (IOException) { throw new InvalidOperationException("Another command is running on this site. Stop it first."); }
}

// A killed run leaves its processes and its database server behind. The start time tells them from a reused number.
async Task EndLeftovers()
{
    foreach (var line in File.Exists(At("processes")) ? File.ReadAllLines(At("processes")) : [])
        try
        {
            using var left = Process.GetProcessById(int.Parse(line.Split(' ')[0]));
            if (Identity(left) == line) { left.Kill(true); left.WaitForExit(5000); }
        }
        catch { } // Gone, or a protected process that took the number.
    File.Delete(At("processes"));
    foreach (var cluster in new[] { "site.new", "site" }) await Stop(cluster);
}

static string Identity(Process process) => process.Id + " " + process.StartTime.ToUniversalTime().Ticks;

async Task Update()
{
    var repository = Directory.GetCurrentDirectory();
    if (!File.Exists(Path.Combine(repository, "database", "001_catalog.sql"))) throw new InvalidOperationException("Run update from the repository root.");
    if (source != null)
    {
        if (FileVersionInfo.GetVersionInfo(Path.Combine(source, "bin", "postgres.exe")).ProductVersion != "18.7") throw new InvalidOperationException("Expected PostgreSQL 18.7 in " + source + ".");
        foreach (var part in new[] { "bin", "lib", "share" }) Copy(Path.Combine(source, part), At("postgres", part));
    }
    if (!File.Exists(control)) throw new InvalidOperationException("The first update needs --postgres <folder with bin, lib and share>.");
    if (Directory.Exists(At("backups")) && !Directory.Exists(At("site"))) throw new InvalidOperationException("The site folder is missing. Copy one folder from backups and name it site.");

    // The current version stays in place until the new one is built and the database is ready for it.
    if (Directory.Exists(At("app.new"))) Directory.Delete(At("app.new"), true);
    foreach (var (project, name) in new[] { ("services/accounts/Accounts.csproj", "accounts"), ("worker/CatalogWorker.csproj", "worker") })
        await Run(dotnet, ["publish", project, "-c", "Release", "-o", At("app.new", name), "-m:1", "-p:RestoreLockedMode=true", "-p:UseSharedCompilation=false", "-v", "q"], repository);
    var web = Path.Combine(repository, "services", "web");
    await Run(Path.Combine(web, ".runtime", "node.exe"), ["node_modules/@react-router/dev/bin.cjs", "build"], web);
    foreach (var part in new[] { "build", "node_modules" }) Copy(Path.Combine(web, part), At("app.new", "web", part));
    foreach (var part in new[] { "package.json", "start.mjs", Path.Combine(".runtime", "node.exe") }) File.Copy(Path.Combine(web, part), At("app.new", "web", Path.GetFileName(part)), true);
    Directory.CreateDirectory(At("app.new", "content"));
    foreach (var part in new[] { "approved-content.json", "approved-models.json", "content-review.json" }) File.Copy(Path.Combine(repository, "services", "ingestion", part), At("app.new", "content", part), true);

    // A half changed database is not worth a backup. The one from before the change stays the latest.
    if (!Directory.Exists(At("site"))) await Create();
    else if (!File.Exists(At("half"))) Backup();
    var settings = Read("site");
    using (var current = X509CertificateLoader.LoadCertificateFromFile(At("site", "keys", "site.pem")))
        if (current.NotAfter < DateTime.Now.AddDays(60))
        {
            Certificate("site", "site", settings, 390);
            Console.WriteLine("The site has a new certificate. " + (settings.Domain == "localhost" ? "Trust it again." : "Restart the tunnel after the start."));
        }

    var schema = "";
    await Database("site", settings, "catalog", async admin =>
    {
        // The comment changes in the same transaction as the migration, so an interrupted update resumes at the right file.
        var last = await Schema(admin);
        var assembly = typeof(Settings).Assembly;
        var names = assembly.GetManifestResourceNames().Order(StringComparer.Ordinal).ToArray();
        if (string.CompareOrdinal(last, names[^1]) > 0) throw new InvalidOperationException("The database is newer than this code. Its last migration is " + last + ".");
        foreach (var name in names.Where(n => string.CompareOrdinal(n, last) > 0))
        {
            using var input = new StreamReader(assembly.GetManifestResourceStream(name)!);
            var sql = (await input.ReadToEndAsync()).TrimEnd();
            if (!sql.EndsWith("COMMIT;", StringComparison.Ordinal)) throw new InvalidOperationException(name + " does not end with COMMIT.");
            await Execute(admin, sql[..^"COMMIT;".Length] + "RESET ROLE; COMMENT ON DATABASE catalog IS '" + name + "'; COMMIT;");
            File.WriteAllText(At("half"), "");
            Console.WriteLine("Applied " + name);
        }
        schema = names[^1];
        // A removed video or a missing network leaves a gap in the catalog, but the site opens.
        if (await Tell("content", Child(dotnet, [At("app.new", "worker", "CatalogWorker.dll"), "content", At("app.new", "content")], At("app.new", "worker"), await Content(admin))) != 0)
            Console.WriteLine("The catalog has a gap. See " + At("log", "content.log") + ". The site tries again every day while it runs.");
    });
    File.Delete(At("ready"));
    if (Directory.Exists(At("app"))) Directory.Delete(At("app"), true);
    Directory.Move(At("app.new"), At("app"));
    File.WriteAllText(At("ready"), Build + schema);
    File.Delete(At("half"));
    Console.WriteLine("Ready. Run start.");
}

// Everything is prepared under another name. The last step gives the folder its name, so half a site never counts as one.
async Task Create()
{
    if (Directory.Exists(At("site.new"))) Directory.Delete(At("site.new"), true);
    foreach (var folder in new[] { "photos", Path.Combine("keys", "ring") }) Directory.CreateDirectory(At("site.new", folder));
    var settings = new Settings(Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)), Secret(), Secret());
    await File.WriteAllTextAsync(At("site.new", "config.json"), JsonSerializer.Serialize(settings));
    Certificate("site.new", "site", settings, 390);
    Certificate("site.new", "ring", settings, 3650);
    var password = At("site.new", "password");
    await File.WriteAllTextAsync(password, settings.DatabasePassword);
    await Run(At("postgres", "bin", "initdb.exe"), ["--no-locale", "--encoding=UTF8", "-D", At("site.new", "data"), "-U", "postgres", "--pwfile=" + password, "--auth=scram-sha-256"], home);
    File.Delete(password);
    await Database("site.new", settings, "postgres", admin => Execute(admin, "CREATE DATABASE catalog"));
    Directory.Move(At("site.new"), At("site"));
}

void Certificate(string site, string name, Settings settings, int days)
{
    using var key = RSA.Create(3072);
    var request = new CertificateRequest("CN=" + settings.Domain, key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
    var names = new SubjectAlternativeNameBuilder(); names.AddDnsName(settings.Domain);
    request.CertificateExtensions.Add(names.Build());
    request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
    request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([new Oid("1.3.6.1.5.5.7.3.1")], false));
    using var made = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(days));
    File.WriteAllBytes(At(site, "keys", name + ".pfx"), made.Export(X509ContentType.Pfx, settings.CertificatePassword));
    File.WriteAllText(At(site, "keys", name + ".pem"), made.ExportCertificatePem());
}

// New accounts stay closed on the site, so this is the way to open one. The password never appears on the screen or in an argument.
async Task Account(string name, string mail)
{
    using var lines = Console.IsInputRedirected ? new StreamReader(Console.OpenStandardInput()) : null;
    var password = Secretly("Password: ", lines);
    if (Secretly("Password again: ", lines) != password) throw new InvalidOperationException("The two passwords differ.");
    var settings = Read("site");
    await Database("site", settings, "catalog", async admin =>
    {
        await Current(admin);
        if (await Tell("account", Child(dotnet, [At("app", "accounts", "Accounts.dll"), "account", name, mail], At("app", "accounts"), new()
            { ["ACCOUNT_DATABASE"] = await Login(admin, "account"), ["ACCOUNT_INDEX_KEY"] = settings.IndexKey }, true), password) != 0) throw Failed("account", "opened no account");
    });
}

// Under a domain of its own the site answers a tunnel instead of this computer. Strangers then reach the sign-in, so it needs the challenge keys.
void Domain(string name)
{
    if (name != "localhost" && !Regex.IsMatch(name, @"\A(?=.{4,253}\z)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\z")) throw new InvalidOperationException("Give a domain such as example.com, or localhost.");
    var settings = Read("site") with { Domain = name, SiteKey = null, ChallengeKey = null };
    if (name != "localhost")
    {
        using var lines = Console.IsInputRedirected ? new StreamReader(Console.OpenStandardInput()) : null;
        settings = settings with { SiteKey = Typed("Turnstile site key: ", lines).Trim(), ChallengeKey = Secretly("Turnstile secret key: ", lines).Trim() };
        if (settings.SiteKey == "" || settings.ChallengeKey == "" || settings.SiteKey == settings.ChallengeKey)
            throw new InvalidOperationException("Both Turnstile keys are needed, and they differ. Nothing changed.");
    }
    File.WriteAllText(At("site", "config.new"), JsonSerializer.Serialize(settings));
    File.Move(At("site", "config.new"), At("site", "config.json"), true);
    Certificate("site", "site", settings, 390);
    Console.WriteLine($"The site answers at https://{name} from the next start. Its certificate is new.");
}

// A short command shows its answer. Its errors go to its log.
async Task<int> Tell(string name, ProcessStartInfo info, string? input = null)
{
    using var process = Process.Start(info)!;
    if (input != null)
    {
        await process.StandardInput.WriteLineAsync(input);
        process.StandardInput.Close();
    }
    var errors = process.StandardError.ReadToEndAsync();
    Console.Write(await process.StandardOutput.ReadToEndAsync());
    await process.WaitForExitAsync();
    File.WriteAllText(At("log", name + ".log"), await errors);
    return process.ExitCode;
}

// Visitors see the site key, so it shows while it is typed. The secret in its place is noticed that way.
static string Typed(string question, StreamReader? lines)
{
    if (lines == null) Console.Write(question);
    return (lines ?? Console.In).ReadLine() ?? "";
}

static string Secretly(string question, StreamReader? lines)
{
    if (lines != null) return lines.ReadLine() ?? "";
    Console.Write(question);
    var typed = "";
    while (Console.ReadKey(true) is var key && key.Key != ConsoleKey.Enter)
        if (key.Key == ConsoleKey.Backspace) typed = typed == "" ? "" : typed[..^1];
        else if (!char.IsControl(key.KeyChar)) typed += key.KeyChar;
    Console.WriteLine();
    return typed;
}

async Task Start()
{
    var settings = Read("site");
    using var stopped = new ManualResetEventSlim();
    // Windows ends this process as soon as the handler of a closed window returns.
    using var closed = PosixSignalRegistration.Create(PosixSignal.SIGHUP, _ => { stop.TrySetResult(); stopped.Wait(4500); });
    try { await Database("site", settings, "catalog", Serve); }
    finally { stopped.Set(); }

    async Task Serve(NpgsqlConnection admin)
    {
        await Current(admin);
        var origin = "https://" + settings.Domain;
        var content = await Content(admin);
        var account = await Login(admin, "account");
        await admin.CloseAsync();
        var running = new List<(string Name, Process Process)>();
        try
        {
            await Launch("reader", dotnet, [At("app", "worker", "CatalogWorker.dll"), "serve"], At("app", "worker"), "http://127.0.0.1:", new()
                { ["CATALOG_DATABASE"] = content["CATALOG_READER_DATABASE"], ["CATALOG_PORT"] = "5080", ["CATALOG_PHOTOS"] = At("site", "photos") });
            await Launch("renderer", node, ["start.mjs"], At("app", "web"), "Renderer listening", new()
                { ["BFF_ORIGIN"] = origin, ["CATALOG_ORIGIN"] = "http://127.0.0.1:5080", ["PORT"] = "5081" });
            var service = new Dictionary<string, string>
            {
                ["ACCOUNT_ORIGIN"] = origin, ["ACCOUNT_DATABASE"] = account,
                ["ACCOUNT_INDEX_KEY"] = settings.IndexKey, ["ACCOUNT_KEYRING"] = At("site", "keys", "ring"),
                ["ACCOUNT_CERTIFICATE"] = At("site", "keys", "ring.pfx"), ["ACCOUNT_CERTIFICATE_PASSWORD"] = settings.CertificatePassword,
                ["WEB_RENDERER"] = "http://127.0.0.1:5081", ["WEB_CATALOG"] = "http://127.0.0.1:5080",
                ["Kestrel__Endpoints__Site__Url"] = "https://127.0.0.1:443",
                ["Kestrel__Endpoints__Site__Certificate__Path"] = At("site", "keys", "site.pfx"),
                ["Kestrel__Endpoints__Site__Certificate__Password"] = settings.CertificatePassword
            };
            // Only the tunnel on this computer reaches the service then, and it names each visitor in headers that it overwrites.
            if (settings.Domain != "localhost")
                foreach (var (key, value) in new[] { ("ACCOUNT_EDGE", "127.0.0.1"), ("WEB_COUNTRY_HEADER", "X-Client-Country"), ("WEB_INDEXING", "open"),
                    ("TURNSTILE_SITE_KEY", settings.SiteKey!), ("TURNSTILE_SECRET", settings.ChallengeKey!) }) service[key] = value;
            await Launch("accounts", dotnet, [At("app", "accounts", "Accounts.dll")], At("app", "accounts"), "Account service started.", service);
            if (!stop.Task.IsCompleted) Console.WriteLine($"Open {origin}/tr or {origin}/en. Press Ctrl+C to stop.");
            var needed = running.ToArray();
            // Asks once a day whether the videos still play. The pages do not depend on it.
            await Launch("content", dotnet, [At("app", "worker", "CatalogWorker.dll"), "content", At("app", "content"), "--watch"], At("app", "worker"), null, content);
            await Task.WhenAny([stop.Task, .. needed.Select(p => p.Process.WaitForExitAsync())]);
            if (!stop.Task.IsCompleted) throw Failed(needed.First(p => p.Process.HasExited).Name, "stopped");
        }
        finally
        {
            foreach (var (_, process) in running)
            {
                if (!process.HasExited) process.Kill(true);
                process.WaitForExit(5000);
                process.Dispose();
            }
            File.Delete(At("processes"));
        }

        async Task Launch(string name, string file, string[] arguments, string folder, string? word, Dictionary<string, string> environment)
        {
            if (stop.Task.IsCompleted) return;
            var process = new Process { StartInfo = Child(file, arguments, folder, environment), EnableRaisingEvents = true };
            var log = TextWriter.Synchronized(new StreamWriter(At("log", name + ".log")) { AutoFlush = true });
            var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            void Line(object _, DataReceivedEventArgs line)
            {
                if (line.Data == null) return;
                log.WriteLine(line.Data);
                if (word != null && line.Data.Contains(word, StringComparison.Ordinal)) ready.TrySetResult();
            }
            process.OutputDataReceived += Line; process.ErrorDataReceived += Line;
            process.Exited += (_, _) => ready.TrySetException(Failed(name, "did not start"));
            process.Start(); running.Add((name, process));
            File.AppendAllLines(At("processes"), [Identity(process)]);
            process.BeginOutputReadLine(); process.BeginErrorReadLine();
            if (word == null) return;
            if (await Task.WhenAny(ready.Task, stop.Task, Task.Delay(TimeSpan.FromSeconds(60))) is var first && first == ready.Task) await first;
            else if (first != stop.Task) throw Failed(name, "did not start in a minute");
        }
    }
}

// A process of the site sees only the settings it is given.
static ProcessStartInfo Child(string file, string[] arguments, string folder, Dictionary<string, string> environment, bool input = false)
{
    var info = new ProcessStartInfo(file, arguments) { WorkingDirectory = folder, CreateNoWindow = true, RedirectStandardInput = input, RedirectStandardOutput = true, RedirectStandardError = true };
    if (input) info.StandardInputEncoding = new UTF8Encoding(false);
    info.Environment.Clear();
    foreach (var key in new[] { "PATH", "SystemRoot", "TEMP", "TMP" }) info.Environment[key] = Environment.GetEnvironmentVariable(key);
    foreach (var (key, value) in environment) info.Environment[key] = value;
    return info;
}

InvalidOperationException Failed(string name, string what) => new($"The {name} process {what}. See {At("log", name + ".log")}.");

void Backup()
{
    var target = At("backups", DateTime.Now.ToString("yyyyMMdd-HHmmss"));
    try { Copy(At("site"), target + ".new"); }
    catch { if (Directory.Exists(target + ".new")) Directory.Delete(target + ".new", true); throw; }
    Directory.Move(target + ".new", target);
    Console.WriteLine("Copied to " + target + ". It holds the database and its secrets. Keep it private.");
}

async Task Database(string site, Settings settings, string name, Func<NpgsqlConnection, Task> work)
{
    try
    {
        // Statements stay out of the log, because some of them carry a password.
        if (await Try(control, ["start", "-D", At(site, "data"), "-l", At("log", "postgres.log"), "-w", "-t", "60", "-o", $"-h 127.0.0.1 -p {Port} -c log_min_error_statement=panic"], home, true) != 0)
            throw Failed("postgres", "did not start");
        await using var admin = new NpgsqlConnection(Connection("postgres", settings.DatabasePassword, name));
        await admin.OpenAsync();
        await work(admin);
    }
    finally { await Stop(site); }
}

async Task Stop(string site)
{
    var data = At(site, "data");
    if (File.Exists(control) && File.Exists(Path.Combine(data, "postmaster.pid")) && await Try(control, ["stop", "-D", data, "-m", "fast", "-w"], home, true) != 0 &&
        await Try(control, ["status", "-D", data], home, true) == 0)
        throw Failed("postgres", "did not stop");
}

// Every run gives its logins new passwords, so none is stored.
static async Task<string> Login(NpgsqlConnection admin, string name)
{
    var password = Secret();
    if (await Ask(admin, $"SELECT 1 FROM pg_roles WHERE rolname = 'site_{name}'") == null) await Execute(admin, $"CREATE ROLE site_{name} LOGIN IN ROLE catalog_{name}");
    await Execute(admin, $"ALTER ROLE site_{name} PASSWORD '{password}'");
    return Connection("site_" + name, password, "catalog");
}

// The loader reads the pages as a visitor and writes with two roles of its own.
static async Task<Dictionary<string, string>> Content(NpgsqlConnection admin) => new()
{
    ["CATALOG_READER_DATABASE"] = await Login(admin, "reader"), ["CATALOG_DATABASE"] = await Login(admin, "projection"),
    ["CATALOG_RIGHTS_DATABASE"] = await Login(admin, "rights")
};

static string Secret() => Convert.ToHexString(RandomNumberGenerator.GetBytes(24));

// The database takes a hundred connections in all. With a share of its own, a busy process waits for its turn and no page fails.
static string Connection(string login, string password, string database) => new NpgsqlConnectionStringBuilder
{
    Host = "127.0.0.1", Port = Port, Database = database, Username = login, Password = password, SslMode = SslMode.Disable, Pooling = login != "postgres", MaxPoolSize = 30
}.ConnectionString;

Settings Read(string site) => JsonSerializer.Deserialize<Settings>(File.ReadAllText(At(site, "config.json"))) ?? throw new InvalidOperationException("config.json is empty.");

// The database belongs to another version after a restore or a half finished update, and the build to an earlier launcher.
async Task Current(NpgsqlConnection admin)
{
    if (Build + await Schema(admin) != File.ReadAllText(At("ready"))) throw new InvalidOperationException("Run update first.");
}

static async Task<string> Schema(NpgsqlConnection admin) =>
    await Ask(admin, "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = 'catalog'") as string ?? "";

static async Task<object?> Ask(NpgsqlConnection connection, string sql)
{
    await using var command = new NpgsqlCommand(sql, connection);
    return await command.ExecuteScalarAsync();
}

static async Task Execute(NpgsqlConnection connection, string sql)
{
    await using var command = new NpgsqlCommand(sql, connection) { CommandTimeout = 300 };
    await command.ExecuteNonQueryAsync();
}

static async Task Run(string file, string[] arguments, string folder)
{
    if (await Try(file, arguments, folder) != 0) throw new InvalidOperationException(Path.GetFileName(file) + " " + arguments[0] + " failed.");
}

// A hidden process has its own console. Ctrl+C and a closed window reach the database server only through the ordered stop.
// Output is never redirected here: the server would inherit the pipe and keep it open.
static async Task<int> Try(string file, string[] arguments, string folder, bool hidden = false)
{
    using var process = Process.Start(new ProcessStartInfo(file, arguments) { WorkingDirectory = folder, CreateNoWindow = hidden })!;
    await process.WaitForExitAsync();
    return process.ExitCode;
}

static void Copy(string from, string to)
{
    if (!Directory.Exists(from) || Path.GetFullPath(from).Equals(Path.GetFullPath(to), StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Cannot copy " + from + ".");
    if (Directory.Exists(to)) Directory.Delete(to, true);
    Directory.CreateDirectory(to);
    foreach (var folder in Directory.EnumerateDirectories(from, "*", SearchOption.AllDirectories)) Directory.CreateDirectory(Path.Combine(to, Path.GetRelativePath(from, folder)));
    foreach (var file in Directory.EnumerateFiles(from, "*", SearchOption.AllDirectories)) File.Copy(file, Path.Combine(to, Path.GetRelativePath(from, file)));
}

internal sealed record Settings(string IndexKey, string CertificatePassword, string DatabasePassword, string Domain = "localhost", string? SiteKey = null, string? ChallengeKey = null);
