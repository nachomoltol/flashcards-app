import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  serverExternalPackages: ['pdf-lib'],
  experimental: {
    // Las fotos de apuntes viajan en base64 dentro de la acción del servidor (por defecto el límite es 1 MB).
    // Vercel admite como máximo 4,5 MB por petición, así que se queda por debajo.
    serverActions: { bodySizeLimit: '4mb' },
  },
  async redirects() {
    return [
      {
        // Redirigir de apex (flashmente.com) a www EXCEPTO /.well-known/assetlinks.json
        // y /.well-known/apple-app-site-association para que Google y Apple reciban HTTP 200 directo.
        source: '/:path((?!\\.well-known/(?:assetlinks\\.json|apple-app-site-association)$).*)',
        has: [
          {
            type: 'host',
            value: 'flashmente.com',
          },
        ],
        destination: 'https://www.flashmente.com/:path',
        permanent: true,
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: '/privacy',
        destination: '/privacidad',
      },
      {
        source: '/auth/confirm',
        destination: '/auth/callback',
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/(privacidad|privacy)',
        headers: [
          {
            key: 'X-Robots-Tag',
            value: 'all, index, follow',
          },
          {
            key: 'Access-Control-Allow-Origin',
            value: '*',
          },
          {
            key: 'Access-Control-Allow-Methods',
            value: 'GET, HEAD, OPTIONS',
          },
          {
            key: 'Cache-Control',
            value: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate',
          },
        ],
      },
      {
        source: '/robots.txt',
        headers: [
          {
            key: 'Content-Type',
            value: 'text/plain; charset=utf-8',
          },
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400',
          },
        ],
      },
      {
        source: '/.well-known/assetlinks.json',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/json',
          },
          {
            key: 'Access-Control-Allow-Origin',
            value: '*',
          },
        ],
      },
      {
        source: '/.well-known/apple-app-site-association',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/json',
          },
          {
            key: 'Access-Control-Allow-Origin',
            value: '*',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
