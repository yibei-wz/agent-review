package example.orders;

public interface PaymentGateway {
  Receipt charge(String orderId, String idempotencyKey);

  record Receipt(String paymentId) {}
}

final class PaymentGatewayException extends RuntimeException {
  PaymentGatewayException(String message) {
    super(message);
  }
}
