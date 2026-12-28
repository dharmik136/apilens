// A small API that knows only the OpenTelemetry packages. TestOpenTelemetryApps starts it with the
// variables "Connect an app" prints; the AddOpenTelemetry part is the code the wizard shows.
using Microsoft.AspNetCore.Mvc;
using OpenTelemetry.Trace;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();

builder.Services.AddOpenTelemetry().WithTracing(tracing => tracing
    .AddAspNetCoreInstrumentation()
    .AddOtlpExporter());

var app = builder.Build();
app.MapPost("/orders/{id}/ship", async (string id) =>
{
    await Task.Delay(50); // stands in for a database query
    return Results.Accepted();
});
app.MapControllers();
app.Run();

[Route("customers")]
public class CustomersController : ControllerBase
{
    [HttpGet("{id}")]
    public IActionResult Get(string id) => NotFound();
}
