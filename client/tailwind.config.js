/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: { 50: '#eef5f1', 100: '#d5e8dd', 200: '#a9d0bb', 500: '#2f7a55', 600: '#226343', 700: '#1a4f36', 800: '#143d2a', 900: '#0e2b1e' },
        ink: { 400: '#8a948f', 500: '#66706b', 600: '#4b544f', 700: '#323a36', 900: '#141a17' },
      },
      fontFamily: { sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'] },
    },
  },
  plugins: [],
};
