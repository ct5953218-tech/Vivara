import type { NextConfig } from 'next';

const config: NextConfig = {
  // Self-contained server output for the offline Docker image.
  output: 'standalone',
  poweredByHeader: false,
  // No telemetry or outside calls: the console runs inside the private network.
  images: { unoptimized: true },
};

export default config;
