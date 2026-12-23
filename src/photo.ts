// Lets a grown-up choose a square picture (a photo of the child, or any picture saved on the device,
// including ones from Google Photos / Drive via the system picker). The picture is kept on the device only.
import { Platform } from 'react-native';

async function persist(uri: string): Promise<string> {
  try {
    if (Platform.OS === 'web') {
      if (uri.startsWith('data:')) return uri;
      const blob = await (await fetch(uri)).blob();
      return await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
    }
    const FS: any = await import('expo-file-system');
    const dir = FS.documentDirectory ?? FS.Paths?.document?.uri ?? FS.Paths?.document;
    if (!dir) return uri;
    const base = String(dir);
    const ext = (uri.split('.').pop() || 'jpg').split('?')[0].replace(/[^a-zA-Z0-9]/g, '') || 'jpg';
    const dest = `${base.endsWith('/') ? base : base + '/'}buddy-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
    if (typeof FS.copyAsync === 'function') { await FS.copyAsync({ from: uri, to: dest }); return dest; }
    if (FS.File) { try { const dst = new FS.File(dest); new FS.File(uri).copy(dst); return dst.uri ?? dest; } catch { /* fall through */ } }
    return uri;
  } catch {
    return uri;
  }
}

export async function pickPhoto(): Promise<string | null> {
  try {
    const ImagePicker = await import('expo-image-picker');
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return null;
    }
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.5 });
    if (result.canceled || !result.assets?.[0]?.uri) return null;
    return await persist(result.assets[0].uri);
  } catch {
    return null;
  }
}
