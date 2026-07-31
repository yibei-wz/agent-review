package example.orders;

public final class OrderController {
  private final OrderService orderService;

  public OrderController(OrderService orderService) {
    this.orderService = orderService;
  }

  public PaymentGateway.Receipt submit(
      String orderId, String idempotencyKey) {
    return orderService.placeOrder(orderId, idempotencyKey);
  }
}
