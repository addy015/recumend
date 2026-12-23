import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { handleRikaRequest } from './api/rika.js'
import linkTitleHandler from './api/link-title.js'

// Local dev middleware so POST /api/rika and GET /api/link-title work directly under `npm run dev`
function localRikaApiPlugin() {
  return {
    name: 'local-rika-api',
    configureServer(server) {
      server.middlewares.use('/api/link-title', async (req, res) => {
        const parsed = new URL(req.url || '/', 'http://localhost')
        req.query = Object.fromEntries(parsed.searchParams.entries())
        const resShim = {
          setHeader: (k, v) => res.setHeader(k, v),
          status: (code) => {
            res.statusCode = code
            return resShim
          },
          json: (payload) => {
            if (!res.getHeader('Content-Type')) {
              res.setHeader('Content-Type', 'application/json; charset=utf-8')
            }
            res.end(JSON.stringify(payload))
          },
        }
        try {
          await linkTitleHandler(req, resShim)
        } catch {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Local link-title API error' }))
        }
      })

      server.middlewares.use('/api/rika', (req, res) => {
        const MAX_DEV_BODY = 64 * 1024
        const chunks = []
        let totalBytes = 0
        let tooLarge = false
        req.on('data', (chunk) => {
          totalBytes += chunk.length
          if (totalBytes > MAX_DEV_BODY) {
            tooLarge = true
            chunks.length = 0
            return
          }
          if (!tooLarge) chunks.push(chunk)
        })
        req.on('end', async () => {
          if (tooLarge) {
            res.statusCode = 413
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: 'Request payload too large.' }))
            return
          }
          const env = { ...process.env, ...loadEnv(server.config.mode, process.cwd(), '') }
          let parsedBody = null
          if (chunks.length > 0) {
            try {
              parsedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            } catch {
              res.statusCode = 400
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Invalid JSON request body.' }))
              return
            }
          }
          try {
            const result = await handleRikaRequest({
              method: req.method,
              headers: req.headers || {},
              body: parsedBody,
              env,
            })
            res.statusCode = result.status
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.setHeader('Cache-Control', 'no-store')
            if (result.body === null) {
              res.end()
              return
            }
            res.end(JSON.stringify(result.body))
          } catch (err) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: err?.message || 'Local Rika API error' }))
          }
        })
      })
    },
  }
}

// Vite project configuration
export default defineConfig({
  plugins: [react(), localRikaApiPlugin()],
  // Local development server settings
  server: {
    port: 5174,
    host: true,
    allowedHosts: true,
    headers: {
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    },
  },
  // Production preview server headers (CSP + HSTS)
  preview: {
    headers: {
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://apis.google.com https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://*.googleusercontent.com https://ui-avatars.com; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://accounts.google.com ws: wss:; frame-src https://accounts.google.com; object-src 'none'; base-uri 'self';",
    },
  },
  // Split large dependencies into separate bundle chunks
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('@supabase')) return 'supabase'
            if (id.includes('lucide-react')) return 'icons'
            if (id.includes('react') || id.includes('scheduler')) return 'vendor'
          }
        },
      },
    },
  },
})

