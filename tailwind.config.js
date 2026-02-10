/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./src/renderer/**/*.{js,jsx,ts,tsx}",
    "./src/main/**/*.{js,jsx,ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // Yggdrasil color palette
        'ygg-deep': '#0B1118',
        'ygg-panel': '#161F2C',
        'ygg-elevated': '#1a2432',
        'ygg-hover': '#1e293b',

        // Node type colors
        'ygg-component': '#3b82f6',
        'ygg-hook': '#a855f7',
        'ygg-page': '#22c55e',
        'ygg-utility': '#64748b',
        'ygg-style': '#ec4899',
        'ygg-test': '#f59e0b',
        'ygg-type': '#06b6d4',
      },
      fontFamily: {
        sans: ['Space Grotesk', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Consolas', 'Monaco', 'monospace'],
      },
      boxShadow: {
        'glow-blue': '0 0 25px rgba(59, 130, 246, 0.4)',
        'glow-purple': '0 0 25px rgba(168, 85, 247, 0.4)',
        'glow-green': '0 0 25px rgba(34, 197, 94, 0.4)',
      },
      animation: {
        'fade-in': 'fadeIn 0.3s ease-out',
        'slide-in': 'slideIn 0.3s ease-out',
        'pulse-slow': 'pulse 3s ease-in-out infinite',
      },
      keyframes: {
        fadeIn: {
          from: { opacity: '0', transform: 'translateY(4px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        slideIn: {
          from: { transform: 'translateX(-100%)' },
          to: { transform: 'translateX(0)' },
        },
      },
    },
  },
  plugins: [],
}
