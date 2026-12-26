using System.Net.Mail;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;
using NpgsqlTypes;

namespace Catalog.Accounts;

internal static class AccessEndpoints
{
    private const string Registration = "__Host-registration";
    private const string Challenge = "__Host-factor";
    internal sealed record Signup(string? Username, string? Email, string? Password, string? Confirmation, string? Captcha);
    internal sealed record Login(string? Identifier, string? Password, bool Remember, string? Captcha);
    internal sealed record Proof(string? Code, string? Enrollment = null);
    internal sealed record GoogleLogin(bool Remember, string? Captcha);

    internal static void Map(WebApplication app, RouteGroupBuilder closing, bool google)
    {
        app.MapGet("/auth/session", (HttpContext http, IAntiforgery csrf, AccessOptions options) =>
        {
            var csrfToken = csrf.GetAndStoreTokens(http).RequestToken;
            if (google && http.Items.ContainsKey(typeof(WebGateway)) &&
                !string.IsNullOrWhiteSpace(options.SiteKey) && !string.IsNullOrWhiteSpace(options.ChallengeKey))
                return Results.Ok(new { csrfToken, google, challengeSiteKey = options.SiteKey });
            return Results.Ok(new { csrfToken, google });
        });
        var guest = app.MapGroup("/auth");
        guest.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            if ((!http.Request.HasFormContentType && !http.Request.Headers.ContainsKey("X-CSRF-Token")) ||
                !await http.RequestServices.GetRequiredService<IAntiforgery>().IsRequestValidAsync(http))
                return Results.Problem(statusCode: 403);
            return await next(context);
        });
        guest.MapPost("/register", Register);
        guest.MapPost("/verify-email", Confirm);
        guest.MapPost("/login", SignIn);
        guest.MapPost("/factor", Factor);
        guest.MapPost("/google", async (HttpContext http, AccessSecurity access) =>
        {
            if (http.Request.HasFormContentType)
            {
                var form = await http.Request.ReadFormAsync(http.RequestAborted);
                if (form["captcha"].Count > 1 || form["captcha"].ToString().Length > 2048 ||
                    form["web"].Count > 1 || form["remember"].Count > 1)
                    return Results.Problem(statusCode: 422);
                var web = form["web"] == "true" && http.Items.ContainsKey(typeof(WebGateway));
                string? language = null;
                if (form.TryGetValue("registerLanguage", out var languages))
                {
                    if (!web || languages.Count != 1 || languages[0] is not ("en" or "tr"))
                        return Results.Problem(statusCode: 422);
                    language = languages[0];
                }
                return await Google(http, access, google, form["remember"] == "true", form["captcha"], web, language);
            }
            if (!http.Request.HasJsonContentType()) return Results.Problem(statusCode: 415);
            var input = await http.Request.ReadFromJsonAsync<GoogleLogin>(http.RequestAborted);
            return input == null ? Results.Problem(statusCode: 400) :
                await Google(http, access, google, input.Remember, input.Captcha);
        });
        app.MapGet("/auth/google", (HttpContext http, AccessSecurity access) =>
            Google(http, access, google, false, null));
        closing.MapPost("/authenticator/setup", (AccountSession session, AccessSecurity access) =>
        {
            var key = RandomNumberGenerator.GetBytes(20);
            var enrollment = access.Setup.Protect(Convert.ToHexString(session.TokenHash) + Convert.ToHexString(key),
                TimeSpan.FromMinutes(5));
            var label = Convert.ToHexString(RandomNumberGenerator.GetBytes(5));
            return Results.Ok(new { enrollment, uri = $"otpauth://totp/Audiophile:{label}?secret=" +
                Authenticator.Base32(key) + "&issuer=Audiophile&algorithm=SHA1&digits=6&period=30" });
        });
        closing.MapPost("/authenticator/confirm", Enroll);
    }

    private static async Task<IResult> Google(HttpContext http, AccessSecurity access, bool enabled,
        bool remember, string? captcha, bool web = false, string? registerLanguage = null)
    {
        if (!enabled) return Results.Problem(statusCode: 503);
        if (await access.Check(http, "google", captcha) is { } denied)
            return web && denied is IStatusCodeHttpResult { StatusCode: 403 }
                ? Results.Redirect(registerLanguage == null ? "/account?verify=google" :
                    "/" + registerLanguage + "/register?verify=google") : denied;
        var data = http.RequestServices.GetRequiredService<NpgsqlDataSource>();
        await using var marker = data.CreateCommand("SELECT accounts.login_position()");
        if (await marker.ExecuteScalarAsync(http.RequestAborted) is not long started)
            return Results.Problem(statusCode: 503);
        var properties = new AuthenticationProperties { RedirectUri = "/api/v1/me" };
        if (web) properties.Items["web"] = "1";
        properties.Items["started"] = started.ToString(System.Globalization.CultureInfo.InvariantCulture);
        if (registerLanguage != null) properties.Items["registerLanguage"] = registerLanguage;
        else if (remember) properties.Items["remember"] = "1";
        return Results.Challenge(properties, ["Google"]);
    }

    // The existing role can create an identity only through start_session. No credential
    // leaves this transaction. A pre-existing factor challenge is rolled back as well.
    internal static async Task<IResult> RegisterGoogle(HttpContext http, byte[] subject, long started, string language)
    {
        if (language is not ("tr" or "en"))
            return Results.Problem(statusCode: 401);
        var ct = http.RequestAborted;
        var data = http.RequestServices.GetRequiredService<NpgsqlDataSource>();
        await using var connection = await data.OpenConnectionAsync(ct);
        await using var transaction = await connection.BeginTransactionAsync(ct);
        var digest = AccountSession.Digest(AccessSecurity.RandomToken());
        await using var create = new NpgsqlCommand(
            "SELECT accounts.start_session($1,NULL,$2,false,NULL,$3) WHERE row_security_active('accounts.collection')",
            connection, transaction);
        create.Parameters.AddWithValue(subject);
        create.Parameters.AddWithValue(digest);
        create.Parameters.AddWithValue(started);
        var result = await create.ExecuteScalarAsync(ct);
        if (result is "factor") await transaction.RollbackAsync(ct);
        else if (result is "signed")
        {
            await using var close = new NpgsqlCommand("SELECT accounts.sign_out($1)", connection, transaction);
            close.Parameters.AddWithValue(digest);
            if (await close.ExecuteScalarAsync(ct) is not true) return Results.Problem(statusCode: 503);
            await transaction.CommitAsync(ct);
        }
        else return Results.Problem(statusCode: result is "invalid" ? 401 : 503);
        return Results.Redirect("/" + language + "/login#registered");
    }

    private static void Pending(HttpContext http, string name, string value, int minutes) =>
        http.Response.Cookies.Append(name, value, new CookieOptions
        {
            Path = "/", HttpOnly = true, Secure = true, SameSite = SameSiteMode.Strict,
            MaxAge = TimeSpan.FromMinutes(minutes)
        });

    private static byte[]? Ticket(HttpContext http, string name) =>
        http.Request.Cookies[name] is { Length: 64 } token ? AccountSession.Digest(token) : null;

    private static bool ValidMail(string mail) => mail.Length is > 3 and <= 254 &&
        mail.All(c => c is > ' ' and < (char)127) &&
        MailAddress.TryCreate(mail, out var parsed) && parsed.Address == mail &&
        parsed.Host.Contains('.') && !mail.Contains("..") && !mail.Contains('"');

    private static bool ValidPasswordLength(string password, int minimum)
    {
        // JSON string limits count Unicode code points, including supplementary characters.
        int length = password.EnumerateRunes().Count();
        return length >= minimum && length <= 256;
    }

    private static bool ValidPassword(string password, string user, string mail) =>
        ValidPasswordLength(password, 15) &&
        !string.IsNullOrWhiteSpace(password) && password.EnumerateRunes().Distinct().Skip(1).Any() &&
        !password.Equals(user, StringComparison.OrdinalIgnoreCase) &&
        !password.Equals(mail, StringComparison.OrdinalIgnoreCase) &&
        password.ToLowerInvariant() is not ("123456789012345" or "password123456789" or "qwertyuiop123456");

    private static async Task<IResult> Register(Signup input, HttpContext http, AccessSecurity access,
        RegistrationMail delivery, CancellationToken ct)
    {
        var name = input.Username?.Trim().ToLowerInvariant() ?? "";
        var mail = input.Email?.Trim().ToLowerInvariant() ?? "";
        if (!Regex.IsMatch(name, @"\A[a-z0-9][a-z0-9_.-]{2,31}\z") || !ValidMail(mail) ||
            input.Password is not { } password || password != input.Confirmation ||
            !ValidPassword(password, name, mail)) return Results.Problem(statusCode: 422);
        if (await access.Check(http, "register", input.Captcha, mail) is { } denied) return denied;
        if (!access.MailEnabled) return Results.Problem(statusCode: 503);
        var hash = await access.Password(password, true, null, ct);
        if (hash == null) return AccessSecurity.Limited(http, busy: true);
        var receipt = delivery.Enqueue(name, mail, hash, http.Request.Cookies[Registration]);
        if (receipt == null) return Results.Problem(statusCode: 503);
        Pending(http, Registration, receipt, 10);
        return Results.Accepted();
    }

    private static async Task<IResult> Confirm(Proof input, HttpContext http, RegistrationMail delivery, CancellationToken ct)
    {
        if (input.Code is not { Length: 8 } code ||
            !await delivery.Confirm(http.Request.Cookies[Registration], code, ct))
            return Results.Problem(statusCode: 401);
        Pending(http, Registration, "", 0);
        return Results.NoContent();
    }

    private static async Task<IResult> SignIn(Login input, HttpContext http, AccessSecurity access,
        NpgsqlDataSource data, CancellationToken ct)
    {
        var id = input.Identifier?.Trim().ToLowerInvariant() ?? "";
        if (id.Length is 0 or > 254 || input.Password is not { } password || !ValidPasswordLength(password, 1))
            return Results.Problem(statusCode: 422);
        if (await access.Check(http, "login", input.Captcha, id) is { } denied) return denied;
        string? hash = null;
        Guid member = default;
        long started = 0;
        await using (var cmd = data.CreateCommand(
            "SELECT u.*, accounts.login_position() FROM accounts.lookup($1) u WHERE row_security_active('accounts.collection')"))
        {
            cmd.Parameters.AddWithValue(access.Index(id.Contains('@') ? "email" : "username", id));
            await using var rows = await cmd.ExecuteReaderAsync(ct);
            if (await rows.ReadAsync(ct)) (member, hash, started) = (rows.GetGuid(0), rows.GetString(1), rows.GetInt64(2));
        }
        var verified = await access.Password(password, false, hash, ct);
        if (verified == null) return AccessSecurity.Limited(http, busy: true);
        if (verified.Length == 0) return Results.Problem(statusCode: 401);
        return await Begin(http, null, member, input.Remember, started);
    }

    // The browser may omit this preference. Never use it to authorize a request.
    private static object MobileHint(HttpContext http) => http.Request.Headers["Sec-CH-UA-Mobile"].ToString() switch
    {
        "?1" => true,
        "?0" => false,
        _ => DBNull.Value
    };

    internal static async Task<IResult> Begin(HttpContext http, byte[]? subject, Guid? member, bool remember, long started, bool web = false)
    {
        var data = http.RequestServices.GetRequiredService<NpgsqlDataSource>();
        var token = AccessSecurity.RandomToken();
        await using var cmd = data.CreateCommand(
            "SELECT accounts.start_session($1,$2,$3,$4,$5,$6) WHERE row_security_active('accounts.collection')");
        cmd.Parameters.AddWithValue(NpgsqlDbType.Bytea, (object?)subject ?? DBNull.Value);
        cmd.Parameters.AddWithValue(NpgsqlDbType.Uuid, (object?)member ?? DBNull.Value);
        cmd.Parameters.AddWithValue(AccountSession.Digest(token));
        cmd.Parameters.AddWithValue(remember);
        cmd.Parameters.AddWithValue(NpgsqlDbType.Boolean, MobileHint(http));
        cmd.Parameters.AddWithValue(started);
        var result = await cmd.ExecuteScalarAsync(http.RequestAborted);
        if (result is "invalid") return Results.Problem(statusCode: 401);
        if (result is "factor")
        {
            Pending(http, Challenge, token, 5);
            if (web) return Results.Redirect("/account?factor=required");
            return Results.Json(new { next = "authenticator" }, statusCode: 202);
        }
        if (result is not "signed") return Results.Problem(statusCode: 503);
        await Issue(http, token, remember);
        return subject == null ? Results.NoContent() : Results.Redirect(web ? "/account#signed-in" : "/api/v1/me");
    }

    private static async Task Issue(HttpContext http, string token, bool remember)
    {
        var scheme = CookieAuthenticationDefaults.AuthenticationScheme;
        await http.SignInAsync(scheme, new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, token)], scheme)), new AuthenticationProperties
        {
            IsPersistent = remember, AllowRefresh = false,
            ExpiresUtc = DateTimeOffset.UtcNow.AddHours(remember ? 720 : 8)
        });
        AccessEvents.MarkSignIn(http);
    }

    private static async Task<IResult> Enroll(Proof input, AccountSession session, AccessSecurity access,
        TimeProvider time, CancellationToken ct)
    {
        // The session is open here, and 401 would tell the page that it ended. A wrong code, an expired setup
        // value and one from another session are refused input.
        if (input.Enrollment is not { Length: > 0 and < 1024 }) return Results.Problem(statusCode: 422);
        string value;
        try { value = access.Setup.Unprotect(input.Enrollment); }
        catch (CryptographicException) { return Results.Problem(statusCode: 422); }
        if (value.Length != 104 || !value.StartsWith(Convert.ToHexString(session.TokenHash), StringComparison.Ordinal))
            return Results.Problem(statusCode: 422);
        // Five tries per session. A wait does not help, because setup then wants a fresh sign-in, and a new
        // sign-in starts a new count. So no wait is named.
        await using var limit = new NpgsqlCommand("SELECT accounts.hit($1)", session.Connection);
        limit.Parameters.AddWithValue(access.Index("enrollment", value[..64]));
        if (await limit.ExecuteScalarAsync(ct) is not int attempts || attempts > 5)
            return Results.Problem(statusCode: 429);
        var key = Convert.FromHexString(value[64..]);
        if (Authenticator.Match(key, input.Code, time.GetUtcNow()) is not long step)
            return Results.Problem(statusCode: 422);
        var codes = Enumerable.Range(0, 8).Select(_ => Convert.ToHexString(RandomNumberGenerator.GetBytes(16))).ToArray();
        await using var cmd = new NpgsqlCommand("SELECT accounts.enroll($1,$2,$3,$4)", session.Connection);
        cmd.Parameters.AddWithValue(session.TokenHash);
        cmd.Parameters.AddWithValue(access.Protect(key));
        cmd.Parameters.AddWithValue(step);
        cmd.Parameters.AddWithValue(codes.Select(c => access.Index("recovery", c)).ToArray());
        return await cmd.ExecuteScalarAsync(ct) is true ? Results.Ok(new { recoveryCodes = codes }) :
            Results.Problem(statusCode: 409);
    }

    private static async Task<IResult> Factor(Proof input, HttpContext http, AccessSecurity access,
        NpgsqlDataSource data, CancellationToken ct)
    {
        if (Ticket(http, Challenge) is not { } ticket || input.Code is not { Length: > 0 and <= 32 } code)
            return Results.Problem(statusCode: 401);
        await using var lookup = data.CreateCommand(
            "SELECT accounts.factor_secret($1) WHERE row_security_active('accounts.collection')");
        lookup.Parameters.AddWithValue(ticket);
        if (await lookup.ExecuteScalarAsync(ct) is not byte[] secret) return Results.Problem(statusCode: 401);
        var step = code.Length == 6 ? access.Verify(secret, code) : null;
        string token = AccessSecurity.RandomToken();
        await using var cmd = data.CreateCommand(
            "SELECT accounts.finish_session($1,$2,$3,$4,$5) WHERE row_security_active('accounts.collection')");
        cmd.Parameters.AddWithValue(ticket);
        cmd.Parameters.AddWithValue(NpgsqlDbType.Bigint, (object?)step ?? DBNull.Value);
        cmd.Parameters.AddWithValue(NpgsqlDbType.Bytea, code.Length == 32
            ? access.Index("recovery", code.ToUpperInvariant()) : DBNull.Value);
        cmd.Parameters.AddWithValue(AccountSession.Digest(token));
        cmd.Parameters.AddWithValue(NpgsqlDbType.Boolean, MobileHint(http));
        if (await cmd.ExecuteScalarAsync(ct) is not bool remember) return Results.Problem(statusCode: 401);
        Pending(http, Challenge, "", 0);
        await Issue(http, token, remember);
        return Results.NoContent();
    }
}
