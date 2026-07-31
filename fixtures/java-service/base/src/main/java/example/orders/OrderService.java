package example.orders;

public final class OrderService {
  private final PaymentGateway paymentGateway;

  public OrderService(PaymentGateway paymentGateway) {
    this.paymentGateway = paymentGateway;
  }

  public PaymentGateway.Receipt placeOrder(
      String orderId, String idempotencyKey) {
    return paymentGateway.charge(orderId, idempotencyKey);
  }
}
