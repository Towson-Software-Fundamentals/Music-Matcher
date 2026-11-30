import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5178', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } },
    { name: 'mobile', use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 }, isMobile: true } },
  ],
  webServer: {
    command: 'npx vite --host 127.0.0.1 --port 5178 --strictPort',
    url: 'http://127.0.0.1:5178',
    env: {
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key-only-not-a-real-credential',
      // Fake 32-hex Spotify client ID so the import button shows; every Spotify call is mocked in the tests.
      VITE_SPOTIFY_CLIENT_ID: '0123456789abcdef0123456789abcdef',
      // Fake SoundCloud client ID so its button shows; SoundCloud and the soundcloud-token function are mocked.
      VITE_SOUNDCLOUD_CLIENT_ID: 'TestSoundCloudClientId0123456789',
    },
    reuseExistingServer: false,
  },
})
