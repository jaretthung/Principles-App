import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The dev server would print every Server Action's arguments: what a reader typed belongs in no log.
  logging: { serverFunctions: false },
};

export default nextConfig;
