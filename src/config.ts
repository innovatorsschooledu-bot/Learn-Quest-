// Admin server connection. Set these in a .env file (see .env.example); they are baked in at build time.
// The app key is NOT a secret (it ships inside the app); it only stops random internet traffic. Real protection is
// the parent's consent, the strict validation on the server, and the admin login.
export const API_URL: string = (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/+$/, '');
export const APP_KEY: string = process.env.EXPO_PUBLIC_APP_KEY ?? '';
export const SYNC_ENABLED = !!API_URL && !!APP_KEY;
