import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react({
      jsxImportSource: '@emotion/react',
      babel: {
        plugins: ['@emotion/babel-plugin']
      }
    })
  ],
  base: '/',
  resolve: {
    alias: {
      '@': '/src'
    }
  },
  assetsInclude: ['**/*.wasm'],
  optimizeDeps: {
    exclude: ['manifold-3d'],
    include: [
      '@wagmi/core',
      '@web3modal/wagmi',
      'viem'
    ]
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/]
    },
    rollupOptions: {
      input: {
        main: 'index.html',
        'playground-gallery': 'playground-gallery.html',
        'based': 'based.html',
        'customs': 'customs.html',
        'details': 'details.html',
        'ogmfers': 'ogmfers.html'
      }
    }
  },
  server: {
    proxy: {
      '/cybermfers': {
        target: 'https://cybermfers.sfo3.digitaloceanspaces.com',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path
      }
    },
    host: true,
    port: 5173,
    allowedHosts: [
      '*.ngrok-free.app'
    ]
  },
  resolve: {
    alias: {
      'use-sync-external-store/shim/with-selector': 'use-sync-external-store/shim/with-selector.js'
    }
  },
  build: {
    outDir: 'dist',
    commonjsOptions: {
      include: [/node_modules/],
      transformMixedEsModules: true
    },
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          three: ['three', '@react-three/fiber', '@react-three/drei'],
          web3: ['wagmi', 'viem', '@web3modal/wagmi']
        }
      }
    },
    optimizeDeps: {
      include: [
        '@web3modal/wagmi', 
        'wagmi', 
        'viem',
        'use-sync-external-store/shim/with-selector.js'
      ]
    }
  }
}) 