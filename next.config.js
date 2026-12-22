/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // Nothing uses next/image: switch the optimizer off so /_next/image is not served
  // (it is where most of Next's recent RCE and DoS advisories live, through sharp).
  images: {
    unoptimized: true,
  },
}

module.exports = nextConfig
