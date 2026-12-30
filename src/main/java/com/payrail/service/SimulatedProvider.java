package com.payrail.service;

import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class SimulatedProvider {
  private final JdbcTemplate jdbc;
  private final int failEvery;
  private final AtomicLong calls = new AtomicLong();
  private final java.util.Set<String> faulted = ConcurrentHashMap.newKeySet();

  public SimulatedProvider(
      JdbcTemplate jdbc, @Value("${payrail.provider.fail-after-accept-every:0}") int failEvery) {
    this.jdbc = jdbc;
    this.failEvery = failEvery;
  }

  public record Answer(String reference, boolean approved) {}

  /** The first call decides the answer; every later call for the same key returns it unchanged. */
  public Answer authorize(String stableKey, boolean declineCard) {
    String proposed = "prov_" + UUID.randomUUID().toString().replace("-", "");
    jdbc.update(
        "insert into simulated_provider_operations(stable_key,provider_reference,status) values (?,?,?) on conflict(stable_key) do nothing",
        stableKey,
        proposed,
        declineCard ? "declined" : "accepted");
    Answer answer =
        jdbc.queryForObject(
            "select provider_reference,status from simulated_provider_operations where stable_key=?",
            (rs, row) -> new Answer(rs.getString(1), "accepted".equals(rs.getString(2))),
            stableKey);
    if (failEvery > 0 && calls.incrementAndGet() % failEvery == 0 && faulted.add(stableKey))
      throw new ProviderAmbiguousException("simulated response loss after provider acceptance");
    return answer;
  }

  public static class ProviderAmbiguousException extends RuntimeException {
    public ProviderAmbiguousException(String message) {
      super(message);
    }
  }
}
