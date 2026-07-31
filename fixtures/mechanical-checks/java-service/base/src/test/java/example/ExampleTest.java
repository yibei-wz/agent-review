package example;

public final class ExampleTest {
  public void valueIsStable() {
    if (new Example().value() != 1) {
      throw new AssertionError("unexpected value");
    }
  }
}
