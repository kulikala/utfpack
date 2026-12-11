import { defineConfig } from 'vitest/config';

// Packing with LZMA in JavaScript and starting Chrome or python3 take several seconds on a CI runner,
// so the 5-second default stops tests that pass.
export default defineConfig({
  test: { testTimeout: 60_000 },
});
