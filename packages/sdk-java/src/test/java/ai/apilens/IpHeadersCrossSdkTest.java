package ai.apilens;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

/**
 * The cross-SDK table of captured headers under the client IP options: header names and values, and
 * what every SDK must send for them without a client IP ({@code no_ip}) and with an anonymised one
 * ({@code anonymized}). The canonical copy is {@code testdata/privacy/ip_headers.json}. Every SDK
 * checks all the copies, so a change to one SDK fails until the others follow.
 */
class IpHeadersCrossSdkTest {
  private static final String NAME = "ip_headers.json";
  private static final ObjectMapper JSON = new ObjectMapper();

  @Test
  void everySdkHasTheCanonicalTable() throws IOException {
    // Maven runs the tests from the module directory, packages/sdk-java.
    Path root = Path.of("..", "..");
    Path canonical = root.resolve("testdata/privacy/" + NAME);
    assumeTrue(Files.isRegularFile(canonical), "not in the monorepo");
    for (String directory : List.of(
        "packages/sdk-python/tests/data/",
        "packages/sdk-typescript/tests/data/",
        "packages/sdk-java/src/test/resources/")) {
      Path copy = root.resolve(directory + NAME);
      assertArrayEquals(Files.readAllBytes(canonical), Files.readAllBytes(copy), copy.toString());
    }
  }

  @TestFactory
  List<DynamicTest> everyHeaderIsSentAsTheTableSays() throws IOException {
    List<DynamicTest> tests = new ArrayList<>();
    for (JsonNode c : JSON.readTree(fixture()).path("cases")) {
      String header = c.get("header").asText();
      String value = c.get("value").asText();
      String noIp = c.get("no_ip").asText();
      String anonymized = c.get("anonymized").asText();
      tests.add(DynamicTest.dynamicTest(header + ": " + value, () -> {
        assertSent(value, header, value, true, false);
        assertSent(noIp, header, value, false, false);
        assertSent(anonymized, header, value, true, true);
        assertSent(noIp, header, value, false, true);
      }));
    }
    assertFalse(tests.isEmpty(), "expected the shared cases");
    return tests;
  }

  private static void assertSent(
      String expected, String header, String value, boolean captureIp, boolean anonymizeIp) throws IOException {
    String sent = new Redactor().serializeHeaders(Map.of(header, value), captureIp, anonymizeIp, name -> null);
    assertEquals(
        Map.of(header.toLowerCase(Locale.ROOT), expected),
        JSON.readValue(sent, Map.class),
        "captureIp=" + captureIp + ", anonymizeIp=" + anonymizeIp);
  }

  private static byte[] fixture() throws IOException {
    try (InputStream in = IpHeadersCrossSdkTest.class.getResourceAsStream("/" + NAME)) {
      assertNotNull(in, NAME + " is not on the test classpath");
      return in.readAllBytes();
    }
  }
}
