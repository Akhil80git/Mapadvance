import {formatDistance, formatDuration} from './osmRouting';

export type NavNotificationPermission = NotificationPermission | 'unsupported';

interface ExtendedNotificationOptions extends NotificationOptions {
  renotify?: boolean;
  actions?: {action: string; title: string}[];
}

export interface LiveNavNotificationPayload {
  speedKmh: number;
  distanceToTurnMeters: number;
  turnTypeLabel: string;
  roadName: string;
  remainingMeters: number;
  remainingSeconds: number;
  destinationName: string;
  force?: boolean;
}

const LIVE_NAV_TAG = 'wayfinder-live-nav';
let cachedSwReg: ServiceWorkerRegistration | null = null;
let lastNotifSentAt = 0;
let lastNotifKey = '';

export function getNotificationPermissionState(): NavNotificationPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function ensureNavNotificationRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    if (cachedSwReg && cachedSwReg.active) {
      return cachedSwReg;
    }

    const existing = await navigator.serviceWorker.getRegistration('/');
    if (existing && (existing.active || existing.installing || existing.waiting)) {
      cachedSwReg = existing;
      return existing;
    }

    // In Vite dev preview where Workbox SW is disabled, register lightweight no-fetch worker
    if (import.meta.env.DEV) {
      const reg = await navigator.serviceWorker.register('/nav-notify-sw.js', {scope: '/'});
      cachedSwReg = reg;
      return reg;
    }

    const readyReg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    if (readyReg) {
      cachedSwReg = readyReg;
      return readyReg;
    }
  } catch {
    // Fallback cleanly to window.Notification if SW unavailable
  }
  return null;
}

export async function requestNavNotificationPermission(): Promise<NavNotificationPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  void ensureNavNotificationRegistration();

  if (Notification.permission === 'granted') {
    return 'granted';
  }
  if (Notification.permission === 'denied') {
    return 'denied';
  }
  try {
    const result = await Notification.requestPermission();
    return result;
  } catch {
    return Notification.permission;
  }
}

export async function pushLiveNavNotification(
  payload: LiveNavNotificationPayload
): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const speed = Math.max(0, Math.round(payload.speedKmh));
  const turnDistText =
    payload.distanceToTurnMeters < 1000
      ? `${Math.max(0, Math.round(payload.distanceToTurnMeters))} m`
      : formatDistance(payload.distanceToTurnMeters);
  const remDistText = formatDistance(payload.remainingMeters);
  const remEtaText = formatDuration(payload.remainingSeconds);
  const road = payload.roadName?.trim() || 'Route Ahead';

  const title = `${speed} km/h • ${payload.turnTypeLabel} in ${turnDistText}`;
  const body = `${road} · ${remDistText} left (${remEtaText}) → ${payload.destinationName}`;
  const contentKey = `${title}|${body}`;

  const now = Date.now();
  if (!payload.force) {
    if (contentKey === lastNotifKey) return;
    if (now - lastNotifSentAt < 900) return;
  }

  lastNotifKey = contentKey;
  lastNotifSentAt = now;

  try {
    const reg = await ensureNavNotificationRegistration();
    if (reg && typeof reg.showNotification === 'function') {
      const swOptions: ExtendedNotificationOptions = {
        body,
        tag: LIVE_NAV_TAG,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        silent: true,
        renotify: false,
        requireInteraction: false,
        data: {url: '/'},
        actions: [{action: 'stop', title: 'Stop Nav'}],
      };
      await reg.showNotification(title, swOptions);
      return;
    }

    // Fallback for desktop / non-SW contexts
    const fallbackOptions: ExtendedNotificationOptions = {
      body,
      tag: LIVE_NAV_TAG,
      icon: '/pwa-192x192.png',
      silent: true,
      renotify: false,
    };
    const n = new Notification(title, fallbackOptions);
    n.onclick = () => {
      window.focus();
    };
  } catch {
    // Ignore browser notification quota/permission exceptions
  }
}

export async function clearLiveNavNotification(): Promise<void> {
  lastNotifKey = '';
  lastNotifSentAt = 0;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = cachedSwReg || (await navigator.serviceWorker.getRegistration('/'));
    if (reg && typeof reg.getNotifications === 'function') {
      const list = await reg.getNotifications({tag: LIVE_NAV_TAG});
      for (const n of list) {
        n.close();
      }
    }
  } catch {
    // Ignore
  }
}
