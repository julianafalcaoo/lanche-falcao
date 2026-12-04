import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: process.env.LF_DOCKER_BUILD === "1" ? "standalone" : undefined,
  distDir: process.env.LF_PLAYWRIGHT_BUILD === "1" ? ".next-playwright" : ".next",
  reactCompiler: true,
  poweredByHeader: false,
  outputFileTracingIncludes: {
    "/api/openapi": ["./docs/openapi.yaml"],
    "/docs/assets/*": ["./node_modules/swagger-ui-dist/swagger-ui-bundle.js", "./node_modules/swagger-ui-dist/swagger-ui.css"],
  },
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "DENY" },
    ] }];
  },
};

export default nextConfig;

