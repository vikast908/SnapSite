export const defaults = {
  maxMillis: 120_000,
  maxAssets: 50_000,
  maxZipMB: 2000,
  maxMediaMB: 25,
  concurrency: 25,
  requestTimeoutMs: 30_000,
  maxScrollIterations: 50,
  embedThresholdKB: 500,

  redact: false,
  interactive: false,
  skipVideo: false,

  captureScrollAnimations: true,

  denylist: [],
};
