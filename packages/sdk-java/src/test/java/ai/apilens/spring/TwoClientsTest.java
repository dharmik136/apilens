package ai.apilens.spring;

import static org.junit.jupiter.api.Assertions.assertEquals;

import ai.apilens.ApiLensClient;
import ai.apilens.ApiLensClientTest.IngestServer;
import ai.apilens.ApiLensConfig;
import ai.apilens.TraceContext;
import ai.apilens.http.ApiLensHttpTracing;
import ai.apilens.jdbc.ApiLensDataSource;
import ai.apilens.jdbc.ApiLensJdbcTracing;
import ai.apilens.logging.ApiLensLog4j2Appender;
import ai.apilens.logging.ApiLensLogbackAppender;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.LoggerContext;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.FilterChain;
import java.net.URI;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.apache.logging.log4j.core.config.DefaultConfiguration;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.server.MockServerWebExchange;
import reactor.core.publisher.Mono;

/** Two apps in one JVM, each with its own client: neither sends the other's data. */
class TwoClientsTest {
  private IngestServer ordersIngest;
  private IngestServer billingIngest;
  private ApiLensClient orders;
  private ApiLensClient billing;

  @BeforeEach
  void setUp() throws Exception {
    ordersIngest = IngestServer.start();
    billingIngest = IngestServer.start();
    orders = client(ordersIngest, "orders");
    billing = client(billingIngest, "billing");
  }

  @AfterEach
  void tearDown() {
    orders.shutdown(false);
    billing.shutdown(false);
    ordersIngest.close();
    billingIngest.close();
  }

  @Test
  void logbackSendsAServletRequestsLogsThroughItsOwnClientOnly() throws Exception {
    LoggerContext context = logback();
    Logger logger = context.getLogger("com.example.App");

    serve(orders, "/orders/1", () -> logger.error("orders failed"));
    serve(billing, "/bills/1", () -> logger.error("billing failed"));

    assertEquals(List.of("orders failed"), logs(orders, ordersIngest));
    assertEquals(List.of("billing failed"), logs(billing, billingIngest));
  }

  @Test
  void logsOfARequestThatIsNotCapturedStayWithItsApp() throws Exception {
    LoggerContext context = logback();
    Logger logger = context.getLogger("com.example.App");

    serve(orders, "/healthz", () -> logger.error("orders unhealthy"));
    reactive(billing, "/healthz", () -> logger.error("billing unhealthy"));

    assertEquals(List.of("orders unhealthy"), logs(orders, ordersIngest));
    assertEquals(List.of("billing unhealthy"), logs(billing, billingIngest));
  }

  @Test
  void logsOfAReactiveHandlerGoThroughItsOwnClientOnly() throws Exception {
    LoggerContext context = logback();
    Logger logger = context.getLogger("com.example.App");

    reactive(orders, "/orders/1", () -> logger.error("orders failed"));
    reactive(billing, "/bills/1", () -> logger.error("billing failed"));

    assertEquals(List.of("orders failed"), logs(orders, ordersIngest));
    assertEquals(List.of("billing failed"), logs(billing, billingIngest));
  }

  @Test
  void aTraceHandedToASharedThreadPoolKeepsItsClient() throws Exception {
    LoggerContext context = logback();
    Logger logger = context.getLogger("com.example.App");
    ExecutorService pool = Executors.newFixedThreadPool(2);
    List<Future<?>> work = new ArrayList<>();
    try {
      for (int i = 0; i < 4; i++) {
        serve(orders, "/orders/1", () -> work.add(submit(pool, () -> logger.error("orders job"))));
        serve(billing, "/bills/1", () -> work.add(submit(pool, () -> logger.error("billing job"))));
      }
      for (Future<?> job : work) {
        job.get(10, TimeUnit.SECONDS);
      }
    } finally {
      pool.shutdownNow();
    }

    assertEquals(List.of("orders job", "orders job", "orders job", "orders job"), logs(orders, ordersIngest));
    assertEquals(List.of("billing job", "billing job", "billing job", "billing job"), logs(billing, billingIngest));
  }

  @Test
  void log4j2SendsEachRequestsLogsThroughItsOwnClientAlsoAfterAReload() throws Exception {
    org.apache.logging.log4j.core.LoggerContext context = log4j2();
    new ApiLensLog4j2Appender(orders).attachTo(context);
    new ApiLensLog4j2Appender(billing).attachTo(context);
    org.apache.logging.log4j.Logger logger = context.getLogger("com.example.App");

    serve(orders, "/orders/1", () -> logger.error("orders failed"));
    serve(billing, "/bills/1", () -> logger.error("billing failed"));
    context.setConfiguration(new DefaultConfiguration());
    serve(orders, "/orders/1", () -> logger.error("orders reloaded"));
    serve(billing, "/bills/1", () -> logger.error("billing reloaded"));

    assertEquals(List.of("orders failed", "orders reloaded"), logs(orders, ordersIngest));
    assertEquals(List.of("billing failed", "billing reloaded"), logs(billing, billingIngest));
    context.stop();
  }

  @Test
  void log4j2KeepsTheLiveClientsAppenderWhenTheOtherShutsDown() throws Exception {
    org.apache.logging.log4j.core.LoggerContext context = log4j2();
    ApiLensLog4j2Appender ordersAppender = new ApiLensLog4j2Appender(orders);
    ordersAppender.attachTo(context);
    ApiLensLog4j2Appender billingAppender = new ApiLensLog4j2Appender(billing);
    billingAppender.attachTo(context);
    org.apache.logging.log4j.Logger logger = context.getLogger("com.example.App");

    billingAppender.detach();
    billing.shutdown(false);
    serve(orders, "/orders/1", () -> logger.error("orders failed"));

    assertEquals(List.of("orders failed"), logs(orders, ordersIngest));
    ordersAppender.detach();
    context.stop();
  }

  @Test
  void log4j2KeepsTheSecondClientsAppenderWhenTheFirstShutsDown() throws Exception {
    org.apache.logging.log4j.core.LoggerContext context = log4j2();
    ApiLensLog4j2Appender ordersAppender = new ApiLensLog4j2Appender(orders);
    ordersAppender.attachTo(context);
    ApiLensLog4j2Appender billingAppender = new ApiLensLog4j2Appender(billing);
    billingAppender.attachTo(context);
    org.apache.logging.log4j.Logger logger = context.getLogger("com.example.App");

    ordersAppender.detach();
    orders.shutdown(false);
    serve(billing, "/bills/1", () -> logger.error("billing failed"));

    assertEquals(List.of("billing failed"), logs(billing, billingIngest));
    billingAppender.detach();
    context.stop();
  }

  @Test
  void spansOfASharedDataSourceAndHttpClientCarryTheRequestsApp() throws Exception {
    JdbcDataSource h2 = new JdbcDataSource();
    h2.setURL("jdbc:h2:mem:two-clients");
    DataSource shared = ApiLensDataSource.wrap(h2, ApiLensJdbcTracing.of(orders));
    ApiLensHttpTracing http = ApiLensHttpTracing.of(orders);

    serve(billing, "/bills/1", () -> {
      try (Connection connection = shared.getConnection(); Statement statement = connection.createStatement()) {
        statement.executeQuery("SELECT 1").close();
      } catch (SQLException ex) {
        throw new IllegalStateException(ex);
      }
      http.start("GET", URI.create("https://rates.example.com/v1")).end(200, null);
    });
    billing.flushAll();

    List<JsonNode> spans = ApiLensWebFilterE2ETest.records(billingIngest, "parent_span_id");
    assertEquals(3, spans.size(), spans.toString());
    for (JsonNode span : spans) {
      assertEquals("billing", span.get("app_id").asText(), span.toString());
      assertEquals("billing-env", span.get("environment").asText(), span.toString());
      assertEquals("billing", span.get("service_name").asText(), span.toString());
    }
  }

  /** A Logback context with both clients' appenders on its root logger, as two apps attach them. */
  private LoggerContext logback() {
    LoggerContext context = new LoggerContext();
    Logger root = context.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME);
    new ApiLensLogbackAppender(orders).attachTo(root);
    new ApiLensLogbackAppender(billing).attachTo(root);
    return context;
  }

  private static org.apache.logging.log4j.core.LoggerContext log4j2() {
    org.apache.logging.log4j.core.LoggerContext context =
        new org.apache.logging.log4j.core.LoggerContext("apilens-two-clients");
    context.start(new DefaultConfiguration());
    return context;
  }

  /** Runs {@code work} on {@code pool} under the calling request's trace. */
  private static Future<?> submit(ExecutorService pool, Runnable work) {
    TraceContext trace = TraceContext.current();
    return pool.submit(() -> {
      try (TraceContext.Scope ignored = trace.makeCurrent()) {
        work.run();
      }
    });
  }

  private static ApiLensSpringOptions options(ApiLensClient client) {
    return ApiLensSpringOptions.builder().environment(client.config().environment()).build();
  }

  private static void serve(ApiLensClient client, String path, Runnable handler) throws Exception {
    FilterChain chain = (request, response) -> handler.run();
    new ApiLensSpringFilter(client, options(client))
        .doFilter(new MockHttpServletRequest("GET", path), new MockHttpServletResponse(), chain);
  }

  private static void reactive(ApiLensClient client, String path, Runnable handler) {
    // As in a WebFlux controller, the handler runs when the chain is subscribed to.
    new ApiLensWebFilter(client, options(client))
        .filter(MockServerWebExchange.from(MockServerHttpRequest.get(path).build()),
            exchange -> Mono.fromRunnable(handler))
        .block();
  }

  /** The messages of the logs {@code client} delivered to {@code ingest}. */
  private static List<String> logs(ApiLensClient client, IngestServer ingest) throws Exception {
    client.flushAll();
    List<String> out = new ArrayList<>();
    for (JsonNode log : ApiLensWebFilterE2ETest.records(ingest, "logger_name")) {
      out.add(log.get("message").asText());
    }
    return out;
  }

  private static ApiLensClient client(IngestServer ingest, String appId) {
    ApiLensClient client = new ApiLensClient(ApiLensConfig.builder()
        .apiKey("test")
        .appId(appId)
        .environment(appId + "-env")
        .baseUrl(ingest.url() + "/v1")
        .sendHeartbeat(false)
        .sendMetadata(false)
        .build());
    client.stop();
    return client;
  }
}
