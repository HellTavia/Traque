// Accès au matériel : GPS (y compris écran éteint), vibration, écran allumé, partage.
// Sur navigateur (pour tester sur PC), on retombe sur les API web.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Share } from '@capacitor/share';

const native = Capacitor.isNativePlatform();
const BackgroundGeolocation = registerPlugin('BackgroundGeolocation');

let watcherId = null;
let webWatch = null;

/**
 * Démarre le suivi GPS. Sur Android, un service de premier plan (notification
 * permanente) garde le GPS actif même téléphone en poche, écran éteint.
 */
export async function startLocation(onPos, onError) {
  await stopLocation();
  if (native) {
    watcherId = await BackgroundGeolocation.addWatcher(
      {
        backgroundTitle: 'Traque — partie en cours',
        backgroundMessage: 'Ta position exacte reste sur ton téléphone.',
        requestPermissions: true,
        stale: false,
        distanceFilter: 2,
      },
      (loc, err) => {
        if (err) {
          if (err.code === 'NOT_AUTHORIZED') onError?.('Autorise la localisation (« Toujours » ou « Pendant l’utilisation ») dans les réglages Android.');
          else onError?.(err.message);
          return;
        }
        if (loc) onPos({ lat: loc.latitude, lng: loc.longitude, acc: loc.accuracy, t: Date.now() });
      },
    );
    return;
  }
  if (!('geolocation' in navigator)) { onError?.('GPS indisponible sur cet appareil.'); return; }
  webWatch = navigator.geolocation.watchPosition(
    (p) => onPos({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }),
    (e) => onError?.(e.message),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
  );
}

export async function stopLocation() {
  if (watcherId != null) {
    try { await BackgroundGeolocation.removeWatcher({ id: watcherId }); } catch {}
    watcherId = null;
  }
  if (webWatch != null) { navigator.geolocation.clearWatch(webWatch); webWatch = null; }
}

export function openLocationSettings() {
  if (native) BackgroundGeolocation.openSettings().catch(() => {});
}

// Sur iPhone (web), pas de vibration possible : on émet un petit bip à la place.
let audioCtx = null;
function unlockAudio() {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch {}
}
if (!native) document.addEventListener('pointerdown', unlockAudio, { passive: true });

function beep(kind) {
  if (!audioCtx) return;
  const pattern = kind === 'alert' ? [880, 0, 880] : kind === 'warn' ? [660] : kind === 'ok' ? [523, 784] : [];
  let t = audioCtx.currentTime;
  for (const f of pattern) {
    if (f) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      o.connect(g).connect(audioCtx.destination); o.start(t); o.stop(t + 0.2);
    }
    t += 0.22;
  }
}

export async function buzz(kind = 'light') {
  if (!native && !('vibrate' in navigator)) { beep(kind); return; }
  try {
    if (kind === 'warn') await Haptics.notification({ type: NotificationType.Warning });
    else if (kind === 'alert') await Haptics.notification({ type: NotificationType.Error });
    else if (kind === 'ok') await Haptics.notification({ type: NotificationType.Success });
    else await Haptics.impact({ style: ImpactStyle.Light });
  } catch {
    navigator.vibrate?.(kind === 'alert' ? [200, 100, 200] : 80);
  }
}

// ─── Écran allumé ────────────────────────────────────────────────────────────
// Android : plugin natif. Web (iPhone) : API Screen Wake Lock, que le
// navigateur relâche dès que la page est masquée → on la redemande au retour
// et au premier toucher (Safari peut exiger un geste de l'utilisateur).
let wantAwake = false;
let wakeLock = null;

async function acquireWebLock() {
  if (!wantAwake || wakeLock || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { wakeLock = null; }
}

if (!native) {
  document.addEventListener('visibilitychange', acquireWebLock);
  document.addEventListener('pointerdown', acquireWebLock, { passive: true });
}

export async function setKeepAwake(on) {
  wantAwake = on;
  if (native) {
    try { on ? await KeepAwake.keepAwake() : await KeepAwake.allowSleep(); } catch {}
    return;
  }
  if (on) await acquireWebLock();
  else if (wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
}

export const isNative = native;
export const isIOSWeb = !native && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
export const canHoldScreen = native || 'wakeLock' in navigator;

export async function shareCode(code) {
  const text = `Rejoins ma partie de Traque ! Code : ${code}`;
  try {
    if (native) await Share.share({ title: 'Traque', text });
    else if (navigator.share) await navigator.share({ title: 'Traque', text });
    else { await navigator.clipboard.writeText(code); return 'copied'; }
  } catch {}
}
