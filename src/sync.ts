// Sends a small progress snapshot to the admin server, but ONLY when a parent has switched sharing on.
// Never sent: PIN, photos, custom questions, answers. Failures are silent so the app always works offline.
import { Platform } from 'react-native';
import app from '../app.json';
import { API_URL, APP_KEY, SYNC_ENABLED } from './config';

export type Snapshot = {
  deviceId: string; name: string; year: number; buddyId: string;
  stars: number; coins: number; answered: number; correct: number; streak: number; stickers: number;
  doneE: number; doneM: number; doneS: number;
};

const headers = { 'Content-Type': 'application/json', 'x-app-key': APP_KEY };

export async function syncProfile(s: Snapshot): Promise<void> {
  if (!SYNC_ENABLED) return;
  try {
    await fetch(`${API_URL}/api/sync`, {
      method: 'POST', headers,
      body: JSON.stringify({ ...s, consent: true, platform: Platform.OS, appVersion: app.expo.version }),
    });
  } catch { /* offline: try again on the next change */ }
}

export async function deleteRemote(deviceId: string): Promise<boolean> {
  if (!SYNC_ENABLED) return true;
  try {
    const r = await fetch(`${API_URL}/api/sync`, { method: 'DELETE', headers, body: JSON.stringify({ deviceId }) });
    return r.ok;
  } catch { return false; }
}
