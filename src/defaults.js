export const defaults = {
  maxMillis: 120_000,
  maxAssets: 50_000,
  maxZipMB: 2000,
  concurrency: 25,
  requestTimeoutMs: 30_000,
  maxScrollIterations: 50,
  embedThresholdKB: 500,

  redact: false,
  stripScripts: false,
  skipVideo: false,
  replaceIframesWithPoster: true,

  captureScrollAnimations: true,

  denylist: [],
};
