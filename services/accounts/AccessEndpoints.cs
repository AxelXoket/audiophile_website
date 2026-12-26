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
    private const string Reset = "__Host-reset";
    internal sealed record Signup(string? Username, string? Email, string? Password, string? Confirmation,
        string? Captcha, string? Language = null, bool? Adult = null);
    internal sealed record Forgotten(string? Email, string? Language, string? Captcha);
    internal sealed record NewPassword(string? Code, string? Password, string? Confirmation);
    internal sealed record Login(string? Identifier, string? Password, bool Remember, string? Captcha);
    internal sealed record Proof(string? Code, string? Enrollment = null);
    internal sealed record GoogleLogin(bool Remember, string? Captcha);

    internal static void Map(WebApplication app, RouteGroupBuilder closing, bool google)
    {
        bool registration = app.Services.GetRequiredService<AccessOptions>().Registration;
        app.MapGet("/auth/session", (HttpContext http, IAntiforgery csrf, AccessOptions options) =>
        {
            var csrfToken = csrf.GetAndStoreTokens(http).RequestToken;
            if (google && http.Items.ContainsKey(typeof(WebGateway)) &&
                !string.IsNullOrWhiteSpace(options.SiteKey) && !string.IsNullOrWhiteSpace(options.ChallengeKey))
                return Results.Ok(new { csrfToken, google, registration, challengeSiteKey = options.SiteKey });
            return Results.Ok(new { csrfToken, google, registration });
        });
        var guest = app.MapGroup("/auth");
        guest.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            try
            {
                if ((!http.Request.HasFormContentType && !http.Request.Headers.ContainsKey("X-CSRF-Token")) ||
                    !await http.RequestServices.GetRequiredService<IAntiforgery>().IsRequestValidAsync(http))
                    return Results.Problem(statusCode: 403);
            }
            // A form that cannot be read carries no token.
            catch (AntiforgeryValidationException) { return Results.Problem(statusCode: 403); }
            return await next(context);
        });
        // A closed service has no route that opens an account, so a form or a mailed code from before gets 404.
        if (registration)
        {
            guest.MapPost("/register", Register);
            guest.MapPost("/register/resend", Resend);
            guest.MapPost("/verify-email", Confirm);
        }
        guest.MapPost("/password/forgot", Forgot);
        guest.MapPost("/password/reset", ChangePassword);
        guest.MapPost("/login", SignIn);
        guest.MapPost("/factor", Factor);
        guest.MapPost("/google", async (HttpContext http, AccessSecurity access) =>
        {
            if (http.Request.HasFormContentType)
            {
                var form = await http.Request.ReadFormAsync(http.RequestAborted);
                if (form["captcha"].Count > 1 || form["captcha"].ToString().Length > 2048 ||
                    form["web"].Count > 1 || form["remember"].Count > 1 ||
                    form.TryGetValue("language", out var page) && (page.Count != 1 || page[0] is not ("en" or "tr")))
                    return Results.Problem(statusCode: 422);
                var web = form["web"] == "true" && http.Items.ContainsKey(typeof(WebGateway));
                string? language = null;
                if (form.TryGetValue("registerLanguage", out var languages))
                {
                    if (!web || languages.Count != 1 || languages[0] is not ("en" or "tr") || form["adult"] != "true")
                        return Results.Problem(statusCode: 422);
                    language = languages[0];
                }
                return await Google(http, access, google, form["remember"] == "true", form["captcha"], web, language, page);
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
        bool remember, string? captcha, bool web = false, string? registerLanguage = null, string? language = null)
    {
        if (!enabled) return Results.Problem(statusCode: 503);
        if (await access.Check(http, "google", captcha) is { } denied)
            return web && denied is IStatusCodeHttpResult { StatusCode: 403 }
                ? Results.Redirect((registerLanguage != null ? "/" + registerLanguage + "/register" :
                    language != null ? "/" + language + "/login" : "/account") + "?verify=google") : denied;
        var data = http.RequestServices.GetRequiredService<NpgsqlDataSource>();
        await using var marker = data.CreateCommand("SELECT accounts.login_position()");
        if (await marker.ExecuteScalarAsync(http.RequestAborted) is not long started)
            return Results.Problem(statusCode: 503);
        var properties = new AuthenticationProperties { RedirectUri = "/api/v1/me" };
        if (web) properties.Items["web"] = "1";
        properties.Items["started"] = started.ToString(System.Globalization.CultureInfo.InvariantCulture);
        if (registerLanguage != null) properties.Items["registerLanguage"] = registerLanguage;
        else
        {
            if (remember) properties.Items["remember"] = "1";
            properties.Items["language"] = language ?? "en";
        }
        return Results.Challenge(properties, ["Google"]);
    }

    // Opens the account and no session. The visitor signs in next.
    internal static async Task<IResult> RegisterGoogle(HttpContext http, byte[] subject, string language)
    {
        if (language is not ("tr" or "en"))
            return Results.Problem(statusCode: 401);
        await using var create = http.RequestServices.GetRequiredService<NpgsqlDataSource>().CreateCommand(
            "SELECT accounts.register_google($1) WHERE row_security_active('accounts.collection')");
        create.Parameters.AddWithValue(subject);
        if (await create.ExecuteScalarAsync(http.RequestAborted) is not true) return Results.Problem(statusCode: 503);
        return Results.Redirect("/" + language + "/login#registered");
    }

    private static void Pending(HttpContext http, string name, string value, int seconds) =>
        http.Response.Cookies.Append(name, value, new CookieOptions
        {
            Path = "/", HttpOnly = true, Secure = true, SameSite = SameSiteMode.Strict,
            MaxAge = TimeSpan.FromSeconds(seconds)
        });

    private static IResult Unsent => AccessSecurity.Told(503, "mail_failed");

    // Tells the browser what became of its message. Only one that has a code to enter gets a receipt.
    private static IResult Answer(HttpContext http, string cookie, RegistrationMail.Posted posted)
    {
        if (posted.Early) return AccessSecurity.Limited(http, RegistrationMail.Gap);
        if (posted.Receipt == null) return Unsent;
        Pending(http, cookie, posted.Receipt, posted.Seconds);
        return Results.Accepted();
    }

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

    /// <summary>The rules of a new account: its name, its address and its password, the first two in lower case.</summary>
    internal static bool ValidAccount(string name, string mail, string password) =>
        Regex.IsMatch(name, @"\A[a-z0-9][a-z0-9_.-]{2,31}\z") && ValidMail(mail) && ValidPassword(password, name, mail);

    private static async Task<IResult> Register(Signup input, HttpContext http, AccessSecurity access,
        RegistrationMail delivery, CancellationToken ct)
    {
        var name = input.Username?.Trim().ToLowerInvariant() ?? "";
        var mail = input.Email?.Trim().ToLowerInvariant() ?? "";
        if (input.Password is not { } password || password != input.Confirmation ||
            !ValidAccount(name, mail, password) || input.Language is not (null or "tr" or "en") ||
            // An account is for adults. The statement is asked for and not kept.
            input.Adult != true)
            return Results.Problem(statusCode: 422);
        if (delivery.RegisterWait(http.Request.Cookies[Registration], name, mail) is > 0 and var seconds)
            return AccessSecurity.Limited(http, seconds);
        if (await access.Check(http, "register", input.Captcha, mail) is { } denied) return denied;
        if (!access.MailEnabled) return Unsent;
        if (await access.Taken(access.Index("username", name), mail, ct) is { } taken) return taken;
        if (await access.Spend(http, "register", mail) is { } spent) return spent;
        var hash = await access.Password(password, null, ct);
        if (hash == null) return AccessSecurity.Limited(http, 1);
        return Answer(http, Registration,
            await delivery.Register(name, mail, hash, input.Language ?? "en", http.Request.Cookies[Registration]));
    }

    // Somebody may have confirmed the name or the address in another browser meanwhile. No code can end this
    // registration then, so its receipt goes and the visitor fills in the form again.
    private static async Task<IResult?> Ended(HttpContext http, AccessSecurity access, RegistrationMail.Waiting waiting,
        CancellationToken ct)
    {
        var taken = await access.Taken(Convert.FromHexString(waiting.Name), waiting.Mail, ct);
        if (taken != null) Pending(http, Registration, "", 0);
        return taken;
    }

    private static async Task<IResult> Resend(HttpContext http, AccessSecurity access, RegistrationMail delivery,
        CancellationToken ct)
    {
        if (delivery.Pending(http.Request.Cookies[Registration]) is not { } waiting)
            return Results.Problem(statusCode: 401);
        if (delivery.Wait(waiting.Sent) is > 0 and var seconds) return AccessSecurity.Limited(http, seconds);
        if (await access.Check(http, "register", null, waiting.Mail, challenge: false) is { } denied) return denied;
        if (!access.MailEnabled) return Unsent;
        if (await Ended(http, access, waiting, ct) is { } ended) return ended;
        if (await access.Spend(http, "register", waiting.Mail) is { } spent) return spent;
        return Answer(http, Registration, await delivery.Renew(waiting));
    }

    // Nobody is mailed at an address without a password account. A Google account keeps no address.
    private static async Task<IResult> Forgot(Forgotten input, HttpContext http, AccessSecurity access,
        RegistrationMail delivery, CancellationToken ct)
    {
        var mail = input.Email?.Trim().ToLowerInvariant() ?? "";
        if (!ValidMail(mail) || input.Language is not ("tr" or "en")) return Results.Problem(statusCode: 422);
        if (delivery.ResetWait(http.Request.Cookies[Reset], mail) is > 0 and var seconds)
            return AccessSecurity.Limited(http, seconds);
        if (await access.Check(http, "forgot", input.Captcha, mail) is { } denied) return denied;
        if (!access.MailEnabled) return Unsent;
        if (!await access.Known(mail, ct)) return AccessSecurity.Told(404, "account_not_found");
        if (await access.Spend(http, "forgot", mail) is { } spent) return spent;
        return Answer(http, Reset, await delivery.Forget(mail, input.Language));
    }

    // The code is judged before the new password is hashed, so a wrong code costs the service no hash.
    private static async Task<IResult> ChangePassword(NewPassword input, HttpContext http, AccessSecurity access,
        RegistrationMail delivery, NpgsqlDataSource data, CancellationToken ct)
    {
        if (input.Password is not { } password || password != input.Confirmation || !ValidPassword(password, "", ""))
            return Results.Problem(statusCode: 422);
        if (await access.Check(http, "reset", null, challenge: false) is { } denied) return denied;
        var code = string.Concat((input.Code ?? "").Where(c => !char.IsWhiteSpace(c))).ToUpperInvariant();
        if (code.Length != 8 || delivery.ResetProof(http.Request.Cookies[Reset], code) is not { } proof)
            return Results.Problem(statusCode: 401);
        // The member's name and address are kept as keyed digests, so the password is compared in the same form.
        var lowered = password.ToLowerInvariant();
        async Task<object?> Judged(string? hash)
        {
            await using var cmd = data.CreateCommand(
                "SELECT accounts.reset_password($1,$2,$3,$4,$5) WHERE row_security_active('accounts.collection')");
            cmd.Parameters.AddWithValue(proof.Ticket);
            cmd.Parameters.AddWithValue(proof.Code);
            cmd.Parameters.Add(new() { Value = (object?)hash ?? DBNull.Value, NpgsqlDbType = NpgsqlDbType.Text });
            cmd.Parameters.AddWithValue(access.Index("username", lowered));
            cmd.Parameters.AddWithValue(access.Index("email", lowered));
            return await cmd.ExecuteScalarAsync(ct);
        }
        static IResult Refused(object? result) => Results.Problem(statusCode: result is "invalid" ? 401 : 503);
        // Without a password the database only says whether the code is right, and "weak" means that it is.
        if (await Judged(null) is not "weak" and var wrong) return Refused(wrong);
        // One code pays for ten hashes, so its holder cannot keep the service busy with it.
        if (await access.Hit("reset/ticket", Convert.ToHexString(proof.Ticket), ct) > 10) return AccessSecurity.Limited(http);
        var hash = await access.Password(password, null, ct);
        if (hash == null) return AccessSecurity.Limited(http, 1);
        var result = await Judged(hash);
        if (result is "weak") return Results.Problem(statusCode: 422);
        if (result is not "done") return Refused(result);
        Pending(http, Reset, "", 0);
        return Results.NoContent();
    }

    private static async Task<IResult> Confirm(Proof input, HttpContext http, AccessSecurity access, RegistrationMail delivery,
        CancellationToken ct)
    {
        var receipt = http.Request.Cookies[Registration];
        if (input.Code is not { Length: 8 } code || !await delivery.Confirm(receipt, code, ct))
            return delivery.Pending(receipt) is { } waiting && await Ended(http, access, waiting, ct) is { } ended
                ? ended : Results.Problem(statusCode: 401);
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
        if (await access.Spend(http, "login", id) is { } spent) return spent;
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
        if (hash == null) return AccessSecurity.Told(401, "account_not_found");
        var verified = await access.Password(password, hash, ct);
        if (verified == null) return AccessSecurity.Limited(http, 1);
        if (verified.Length == 0) return AccessSecurity.Told(401, "password_wrong");
        return await Begin(http, null, member, input.Remember, started, hash: verified);
    }

    // The browser may omit this preference. Never use it to authorize a request.
    private static object MobileHint(HttpContext http) => http.Request.Headers["Sec-CH-UA-Mobile"].ToString() switch
    {
        "?1" => true,
        "?0" => false,
        _ => DBNull.Value
    };

    // `hash` is the password hash that a local sign-in checked. The database refuses it once it is no longer the
    // member's, so a password that was replaced meanwhile opens nothing. A sign-in without a password keeps the
    // older form of the function, which refuses a member who has one.
    internal static async Task<IResult> Begin(HttpContext http, byte[]? subject, Guid? member, bool remember, long started,
        bool web = false, string? hash = null, string? language = null)
    {
        var data = http.RequestServices.GetRequiredService<NpgsqlDataSource>();
        var token = AccessSecurity.RandomToken();
        await using var cmd = data.CreateCommand(
            "SELECT accounts.start_session($1,$2,$3,$4,$5,$6" + (hash == null ? "" : ",$7") +
            ") WHERE row_security_active('accounts.collection')");
        cmd.Parameters.AddWithValue(NpgsqlDbType.Bytea, (object?)subject ?? DBNull.Value);
        cmd.Parameters.AddWithValue(NpgsqlDbType.Uuid, (object?)member ?? DBNull.Value);
        cmd.Parameters.AddWithValue(AccountSession.Digest(token));
        cmd.Parameters.AddWithValue(remember);
        cmd.Parameters.AddWithValue(NpgsqlDbType.Boolean, MobileHint(http));
        cmd.Parameters.AddWithValue(started);
        if (hash != null) cmd.Parameters.AddWithValue(hash);
        var result = await cmd.ExecuteScalarAsync(http.RequestAborted);
        if (result is "invalid") return Results.Problem(statusCode: 401);
        // Only a Google identity can be unknown here. Its account is opened by the registration form.
        if (result is "unknown")
            return web && language is "tr" or "en" ? Results.Redirect("/" + language + "/login#unregistered")
                : AccessSecurity.Told(401, "account_not_found");
        if (result is "factor")
        {
            Pending(http, Challenge, token, 300);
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
