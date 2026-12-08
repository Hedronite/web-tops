import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["src/layers/render/{region,motion,settle-facts}.test.ts"], testTimeout: 30000 } });
