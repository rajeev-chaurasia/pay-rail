package com.payrail.outbox;

import com.payrail.config.PayRailProperties;
import com.payrail.persistence.PaymentRepository;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Finishes payments whose provider message was lost or quarantined. The provider returns its first
 * answer for a repeated key and only a processing payment can be completed, so racing the normal
 * message, or another instance, cannot move money twice.
 */
@Component
public class StuckPayments {
  private static final Logger LOG = LoggerFactory.getLogger(StuckPayments.class);
  private static final Duration STUCK_AFTER = Duration.ofMinutes(2);

  private final PaymentRepository payments;
  private final ProviderWorker worker;
  private final PayRailProperties.Outbox config;

  public StuckPayments(
      PaymentRepository payments, ProviderWorker worker, PayRailProperties properties) {
    this.payments = payments;
    this.worker = worker;
    this.config = properties.outbox();
  }

  @Scheduled(fixedDelay = 15_000)
  public void run() {
    // A restored copy keeps its outbox off until it is reconciled, so it must not settle either.
    if (config.enabled()) finish(STUCK_AFTER);
  }

  public void finish(Duration age) {
    for (var stuck : payments.processingLongerThan(age, 100)) {
      try {
        worker.settle("stuck:" + stuck.id(), stuck.tenant(), stuck.id(), stuck.metadata());
      } catch (RuntimeException failure) {
        LOG.warn("Payment {} is still processing and will be tried again", stuck.id(), failure);
      }
    }
  }
}
