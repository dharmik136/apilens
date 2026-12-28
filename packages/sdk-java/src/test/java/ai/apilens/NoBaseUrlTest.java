package ai.apilens;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import ai.apilens.spring.ApiLensProperties;
import java.io.IOException;
import java.net.Authenticator;
import java.net.CookieHandler;
import java.net.ProxySelector;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executor;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.logging.Logger;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * There is no default ingest address. Without {@code baseUrl} or {@code APILENS_BASE_URL} the SDK
 * sends no request, starts no thread of its own and warns once; an address delivers as before.
 */
class NoBaseUrlTest {
  private final Logger logger = Logger.getLogger("apilens");
  private final List<String> warnings = new CopyOnWriteArrayList<>();
  private final Handler handler = new Handler() {
    @Override
    public void publish(LogRecord record) {
      if (record.getLevel().intValue() >= Level.WARNING.intValue()) {
        warnings.add(record.getMessage());
      }
    }

    @Override
    public void flush() {}

    @Override
    public void close() {}
  };

  @BeforeEach
  void setUp() {
    ApiLensClient.NO_BASE_URL_WARNED.set(false);
    logger.addHandler(handler);
  }

  @AfterEach
  void tearDown() {
    logger.removeHandler(handler);
  }

  @Test
  void withoutAnAddressNothingIsSentOrStarted() {
    assertSilent(fromEnv(Map.of()).apiKey("k").appId("orders").build());
  }

  @Test
  void aBlankAddressCountsAsNone() {
    assertSilent(fromEnv(Map.of("APILENS_BASE_URL", " ")).apiKey("k").baseUrl("  ").build());
  }

  @Test
  void springPropertiesHaveNoDefaultAddressEither() {
    ApiLensProperties properties = new ApiLensProperties();
    properties.setApiKey("k");
    assertSilent(properties.toClientConfig());
  }

  @Test
  void warnsOnceForManyClients() {
    for (int i = 0; i < 3; i += 1) {
      new ApiLensClient(fromEnv(Map.of()).apiKey("k").build()).shutdown();
    }
    assertEquals(1, warnings.size(), warnings.toString());
  }

  @Test
  void aDisabledClientDoesNotWarn() {
    new ApiLensClient(fromEnv(Map.of()).apiKey("k").enabled(false).build()).shutdown();
    assertEquals(List.of(), warnings);
  }

  @Test
  void theEnvironmentAddressDelivers() throws Exception {
    try (ApiLensClientTest.IngestServer server = ApiLensClientTest.IngestServer.start()) {
      assertDelivers(server, fromEnv(Map.of("APILENS_BASE_URL", server.url() + "/v1")));
    }
  }

  @Test
  void theAddressSetInCodeWinsOverTheEnvironment() throws Exception {
    try (ApiLensClientTest.IngestServer server = ApiLensClientTest.IngestServer.start()) {
      assertDelivers(server, fromEnv(Map.of("APILENS_BASE_URL", "http://127.0.0.1:9/v1"))
          .baseUrl(server.url() + "/v1"));
    }
  }

  private static ApiLensConfig.Builder fromEnv(Map<String, String> variables) {
    return ApiLensConfig.builderFromEnv(variables).registerShutdownHook(false);
  }

  private void assertSilent(ApiLensConfig config) {
    RecordingHttpClient http = new RecordingHttpClient();
    Set<Thread> before = sdkThreads();
    ApiLensClient client = new ApiLensClient(config, http);
    client.start();
    client.capture(request());
    assertEquals("", config.baseUrl());
    assertFalse(client.isEnabled());
    assertEquals(0, client.queuedRequestCount());
    assertNull(client.resourceSampler());
    assertFalse(client.reportMetadata("production", Map::of));
    assertFalse(client.sendMetadata(Map.of()));
    assertFalse(client.sendHeartbeat());
    assertEquals(0, client.flushAll());
    Set<Thread> started = sdkThreads();
    started.removeAll(before);
    assertEquals(Set.of(), started);
    client.shutdown();
    assertEquals(List.of(), http.requests);
    assertEquals(1, warnings.size(), warnings.toString());
    assertTrue(warnings.get(0).contains("baseUrl") && warnings.get(0).contains("APILENS_BASE_URL"));
  }

  private void assertDelivers(ApiLensClientTest.IngestServer server, ApiLensConfig.Builder builder) {
    ApiLensClient client = new ApiLensClient(builder.apiKey("k").build());
    client.stop();
    client.capture(request());
    assertEquals(1, client.flushAll());
    assertEquals(List.of("/v1/requests"), server.paths());
    assertEquals(List.of(), warnings);
    client.shutdown(false);
  }

  /** The live threads the SDK names: flush, heartbeat and resources. */
  private static Set<Thread> sdkThreads() {
    Set<Thread> threads = new HashSet<>(Thread.getAllStackTraces().keySet());
    threads.removeIf(thread -> !thread.getName().startsWith("apilens-"));
    return threads;
  }

  private static RequestRecord request() {
    return RequestRecord.builder().method("GET").path("/orders").statusCode(200).responseTimeMs(1).build();
  }

  /** An HTTP client that records every request and answers none. */
  private static final class RecordingHttpClient extends HttpClient {
    final List<HttpRequest> requests = new CopyOnWriteArrayList<>();

    @Override
    public <T> HttpResponse<T> send(HttpRequest request, HttpResponse.BodyHandler<T> handler) throws IOException {
      requests.add(request);
      throw new IOException("network blocked by test");
    }

    @Override
    public <T> CompletableFuture<HttpResponse<T>> sendAsync(
        HttpRequest request, HttpResponse.BodyHandler<T> handler) {
      requests.add(request);
      return CompletableFuture.failedFuture(new IOException("network blocked by test"));
    }

    @Override
    public <T> CompletableFuture<HttpResponse<T>> sendAsync(
        HttpRequest request, HttpResponse.BodyHandler<T> handler, HttpResponse.PushPromiseHandler<T> push) {
      return sendAsync(request, handler);
    }

    @Override
    public Optional<CookieHandler> cookieHandler() {
      return Optional.empty();
    }

    @Override
    public Optional<Duration> connectTimeout() {
      return Optional.empty();
    }

    @Override
    public Redirect followRedirects() {
      return Redirect.NEVER;
    }

    @Override
    public Optional<ProxySelector> proxy() {
      return Optional.empty();
    }

    @Override
    public SSLContext sslContext() {
      return null;
    }

    @Override
    public SSLParameters sslParameters() {
      return null;
    }

    @Override
    public Optional<Authenticator> authenticator() {
      return Optional.empty();
    }

    @Override
    public Version version() {
      return Version.HTTP_1_1;
    }

    @Override
    public Optional<Executor> executor() {
      return Optional.empty();
    }
  }
}
