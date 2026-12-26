using Microsoft.AspNetCore.Diagnostics;
using Microsoft.Extensions.Logging;
using WorkPulse.Server.Auth;
using WorkPulse.Server.Endpoints;
using WorkPulse.Server.Services;
using WorkPulse.Server.Storage;

var builder = WebApplication.CreateBuilder(args);

// Konfigurasi dari appsettings + env override
var dataRoot = builder.Configuration["WorkPulse:DataRoot"] ?? Environment.GetEnvironmentVariable("WORKPULSE_DATA_ROOT") ?? "./data";
var tokensFile = builder.Configuration["WorkPulse:TokensFile"] ?? Environment.GetEnvironmentVariable("WORKPULSE_TOKENS_FILE") ?? Path.Combine(dataRoot, "tokens.json");

AppBuilder.ConfigureServices(builder, dataRoot, tokensFile);

var app = builder.Build();

// Jaring pengaman global (T3) — PALING AWAL supaya menangkap exception
// dari middleware/endpoint mana pun.
AppBuilder.UseGlobalExceptionHandler(app);

// Auth admin HARUS sebelum file statis: kalau tidak, wwwroot (index.html,
// app.js, ...) lolos tanpa login. Middleware melindungi semua route + file
// statis kecuali /health, /login(+POST), /login.html, dan endpoint client
// Bearer (/ingest, POST /live, GET .../config) — lihat AdminAuthMiddleware.
AppBuilder.UseAdminAuth(app);

// Dashboard web (wwwroot): disajikan di / - API tetap di /health, /clients, dst.
app.UseDefaultFiles();
app.UseStaticFiles();

// Rebuild SQLite read-model dari JSONL saat startup (JSONL adalah sumber kebenaran)
var sqlite = app.Services.GetRequiredService<SqliteStorage>();
sqlite.RebuildFromJsonl(dataRoot);

AppBuilder.MapEndpoints(app);

app.Run();

public static class AppBuilder
{
    public static void ConfigureServices(WebApplicationBuilder builder, string dataRoot, string tokensFile)
    {
        // FAIL-CLOSED: dibuat EAGER (bukan factory lazy) supaya server menolak
        // start saat WORKPULSE_ADMIN_PASSWORD_HASH kosong/tidak valid — bukan
        // baru gagal saat request pertama masuk.
        builder.Services.AddSingleton(new AdminAuthService());
        builder.Services.AddSingleton<LoginEndpoints>();
        builder.Services.AddSingleton<TokenStore>(_ => new TokenStore(tokensFile));
        builder.Services.AddSingleton<JsonlStorage>(_ => new JsonlStorage(dataRoot));
        builder.Services.AddSingleton<SqliteStorage>(sp => new SqliteStorage(Path.Combine(dataRoot, "workpulse.db")));
        builder.Services.AddSingleton<LockManager>();
        builder.Services.AddSingleton<ReadEndpoints>();
        builder.Services.AddSingleton<IngestEndpoint>();
        builder.Services.AddSingleton<LiveStateStore>();
        builder.Services.AddSingleton<LiveEndpoints>();
        builder.Services.AddSingleton<RulesEndpoints>();
        builder.Services.AddSingleton<RenameEndpoints>();

        // Discovery LAN: port + aktif/tidak dari env var (default 5198 / aktif).
        var discoveryPort = 5198;
        if (int.TryParse(Environment.GetEnvironmentVariable("WORKPULSE_DISCOVERY_PORT"), out var configuredPort)
            && configuredPort is >= 1 and <= 65535)
        {
            discoveryPort = configuredPort;
        }
        var discoveryEnabled = true;
        if (bool.TryParse(Environment.GetEnvironmentVariable("WORKPULSE_DISCOVERY_ENABLED"), out var configuredEnabled))
        {
            discoveryEnabled = configuredEnabled;
        }
        builder.Services.AddSingleton(new DiscoveryOptions(discoveryPort, discoveryEnabled));
        builder.Services.AddHostedService<DiscoveryListener>();
    }

    /// <summary>
    /// Jaring pengaman global (T3): exception yang lolos dari endpoint mana
    /// pun dijawab 500 generik + correlation_id, dan dicatat server-side.
    /// </summary>
    public static void UseGlobalExceptionHandler(WebApplication app)
    {
        app.UseExceptionHandler(errorApp => errorApp.Run(async context =>
        {
            var feature = context.Features.Get<IExceptionHandlerFeature>();
            var logger = context.RequestServices.GetService<ILoggerFactory>()?.CreateLogger("WorkPulse.Server");
            logger?.LogError(feature?.Error, "Unhandled exception {TraceId}", context.TraceIdentifier);
            context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            context.Response.ContentType = "application/json";
            await context.Response.WriteAsJsonAsync(new
            {
                error = "Internal server error",
                correlation_id = context.TraceIdentifier
            });
        }));
    }

    /// <summary>Pasang middleware auth admin. Dipanggil SEBELUM UseStaticFiles
    /// (Program.cs) dan SEBELUM MapEndpoints (tes memakai jalur yang sama).</summary>
    public static void UseAdminAuth(WebApplication app)
    {
        app.UseMiddleware<AdminAuthMiddleware>();
    }

    public static void MapEndpoints(WebApplication app)
    {
        // Login admin: GET /login redirect ke /login.html, POST /login set cookie sesi.
        app.MapGet("/login", () => app.Services.GetRequiredService<LoginEndpoints>().GetLogin());

        app.MapPost("/login", async (
            HttpRequest request,
            LoginEndpoints endpoints,
            CancellationToken ct) => await endpoints.HandleLoginAsync(request, ct));

        app.MapPost("/ingest/{clientId}/{artifactType}/{date}", async (
            string clientId,
            string artifactType,
            string date,
            HttpRequest request,
            IngestEndpoint endpoint,
            CancellationToken ct) => await endpoint.HandleAsync(clientId, artifactType, date, request, ct));

        // Live state (ephemeral, memori saja) + config interval live (SQLite).
        app.MapPost("/live/{clientId}", async (
            string clientId,
            HttpRequest request,
            LiveEndpoints endpoints,
            CancellationToken ct) => await endpoints.HandleLivePostAsync(clientId, request, ct));

        app.MapGet("/clients/{clientId}/live", (string clientId) =>
            app.Services.GetRequiredService<LiveEndpoints>().GetLive(clientId));

        app.MapGet("/clients/{clientId}/config", (string clientId, HttpRequest request) =>
            app.Services.GetRequiredService<LiveEndpoints>().GetConfig(clientId, request));

        app.MapPost("/clients/{clientId}/config", async (
            string clientId,
            HttpRequest request,
            LiveEndpoints endpoints,
            CancellationToken ct) => await endpoints.SetClientConfigAsync(clientId, request, ct));

        app.MapPost("/config", async (
            HttpRequest request,
            LiveEndpoints endpoints,
            CancellationToken ct) => await endpoints.SetGlobalConfigAsync(request, ct));

        app.MapGet("/health", () => app.Services.GetRequiredService<ReadEndpoints>().Health());

        // Aturan produktivitas (SQLite, di-seed default v1) + inventaris aplikasi.
        app.MapGet("/rules", () => app.Services.GetRequiredService<RulesEndpoints>().GetRules());

        app.MapPost("/rules", async (HttpRequest request) =>
            await app.Services.GetRequiredService<RulesEndpoints>().PostRules(request));

        app.MapGet("/inventory", () => app.Services.GetRequiredService<RulesEndpoints>().GetInventory());

        // Ganti nama tampilan (alias) client — di balik middleware login admin
        // (path diawali /clients -> tanpa cookie 401 JSON, seperti /rules).
        app.MapPost("/clients/{clientId}/rename", async (
            string clientId,
            HttpRequest request,
            RenameEndpoints endpoints) => await endpoints.RenameAsync(clientId, request));

        app.MapGet("/clients", () => app.Services.GetRequiredService<ReadEndpoints>().GetClients());

        app.MapGet("/clients/discovered", () => app.Services.GetRequiredService<ReadEndpoints>().GetDiscovered());

        app.MapGet("/clients/{client_id}/latest", (string client_id) =>
            app.Services.GetRequiredService<ReadEndpoints>().GetLatest(client_id));

        app.MapGet("/clients/{client_id}/timeline", (string client_id, string? date) =>
            app.Services.GetRequiredService<ReadEndpoints>().GetTimeline(client_id, date));
    }
}
