package example.orders;

import java.util.ArrayList;
import java.util.List;

public final class OrderServiceTest {
  public static void main(String[] args) {
    var gateway = new RetryingGateway();
    var service = new OrderService(gateway);

    service.placeOrder("order-16", "idempotency-16");

    if (!gateway.keys.equals(List.of("idempotency-16", "idempotency-16"))) {
      throw new AssertionError("A retry must reuse the idempotency key.");
    }
  }

  private static final class RetryingGateway implements PaymentGateway {
    private final List<String> keys = new ArrayList<>();

    @Override
    public Receipt charge(String orderId, String idempotencyKey) {
      keys.add(idempotencyKey);
      if (keys.size() == 1) {
        throw new PaymentGatewayException("transient failure");
      }
      return new Receipt("payment-16");
    }
  }
}
