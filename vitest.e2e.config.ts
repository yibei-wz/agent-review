import { mergeConfig } from "vitest/config";

import baseConfig from "./vitest.config.js";

export default mergeConfig(baseConfig, {
  test: {
    globalSetup: ["./tests/helpers/isolated-cli-test-global-setup.ts"],
    include: ["tests/e2e/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
