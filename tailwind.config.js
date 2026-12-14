/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        gold: {
          DEFAULT: '#C8872A',
          light: '#FDF3E3',
          medium: '#E8A94A',
          dark: '#9A6018'
        },
        sage: {
          DEFAULT: '#4A7C59',
          light: '#EBF5EE'
        },
        terra: {
          DEFAULT: '#C0522A',
          light: '#FAEDE7'
        },
        walnut: '#7C4A1E',
        charcoal: '#2C2820',
        mid: '#7C6A58',
        muted: '#B8A898',
        border: '#E0D8CE',
        parchment: '#F5F0E8',
        cream: '#FDF3E3',
        white: '#FFFFFF',
      },
      fontFamily: {
        display: ['"DM Serif Display"', 'Georgia', 'serif'],
        body: ['"Plus Jakarta Sans"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace']
      },
      borderRadius: {
        'xl': '20px',
        'lg': '16px',
        'md': '12px',
        'sm': '8px'
      },
      boxShadow: {
        'card': '0 2px 16px rgba(124, 74, 30, 0.08)',
        'modal': '0 24px 60px rgba(44, 40, 32, 0.3)'
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'shimmer': 'shimmer 2s infinite'
      },
      keyframes: {
        shimmer: {
          '100%': { transform: 'translateX(100%)' }
        }
      }
    },
  },
  plugins: [],
}
