if (process.env.AGENT_REVIEW_DETECTION_GUARD === "throw") {
  throw new Error("Repository detection evaluated eslint.config.mjs");
}

export default [{}];
