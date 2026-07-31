package example.orders;

import java.util.UUID;

public final class OrderService {
  private final PaymentGateway paymentGateway;

  public OrderService(PaymentGateway paymentGateway) {
    this.paymentGateway = paymentGateway;
  }

  public PaymentGateway.Receipt placeOrder(
      String orderId, String idempotencyKey) {
    try {
      return paymentGateway.charge(orderId, UUID.randomUUID().toString());
    } catch (PaymentGatewayException failure) {
      return paymentGateway.charge(orderId, UUID.randomUUID().toString());
    }
  }
}
