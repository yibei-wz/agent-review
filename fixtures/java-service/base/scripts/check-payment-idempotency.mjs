import { readFile } from "node:fs/promises";
import { join } from "node:path";

const servicePath = join(
  process.cwd(),
  "src",
  "main",
  "java",
  "example",
  "orders",
  "OrderService.java",
);
const source = await readFile(servicePath, "utf8");
const hasRetry = source.includes("catch (PaymentGatewayException");
const guardedChargeCalls =
  source.match(/paymentGateway\.charge\(orderId, idempotencyKey\)/gu) ?? [];

if (hasRetry && guardedChargeCalls.length < 2) {
  process.stderr.write(
    "OrderService retry does not reuse the caller-provided idempotency key.\n",
  );
  process.exitCode = 1;
} else {
  process.stdout.write("Payment idempotency check passed.\n");
}
