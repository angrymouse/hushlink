'use client';

import { useEffect, useMemo, useState } from 'react';
import { alertsClient, buildWatchUrl, type ChannelStatus, type PushSubscriptionJSONPayload } from '@/lib/alerts';

const SERVICE_WORKER_URL = '/sw.js';
const SERVICE_WORKER_SCOPE = '/';
const PUSH_STEP_TIMEOUT_MS = 10000;
const WATCH_STORAGE_KEY = 'veil.watch.tokens';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return Uint8Array.from(rawData, (char) => char.charCodeAt(0));
}

function bufferSourceToBase64Url(value: ArrayBuffer | ArrayBufferView): string {
  const bytes = value instanceof ArrayBuffer
    ? new Uint8Array(value)
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);

  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function waitForServiceWorkerReady(timeoutMs = 10000): Promise<ServiceWorkerRegistration> {
  let timeoutId = 0;

  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          reject(new Error('Timed out waiting for the background worker to become ready.'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      window.clearTimeout(timeoutId);
    }
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeoutId = 0;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          reject(new Error(message));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      window.clearTimeout(timeoutId);
    }
  }
}

async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  const existingRegistration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_SCOPE);
  if (existingRegistration) {
    return waitForServiceWorkerReady();
  }

  await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: SERVICE_WORKER_SCOPE });
  return waitForServiceWorkerReady();
}

async function refreshServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map((registration) => registration.unregister()));
  await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: SERVICE_WORKER_SCOPE });
  return waitForServiceWorkerReady();
}

function subscriptionMatchesVapidKey(subscription: PushSubscription, expectedPublicKey: string): boolean {
  const applicationServerKey = subscription.options.applicationServerKey;
  if (!applicationServerKey) {
    return false;
  }
  return bufferSourceToBase64Url(applicationServerKey) === expectedPublicKey;
}

async function createPushSubscription(
  registration: ServiceWorkerRegistration,
  applicationServerKey: Uint8Array<ArrayBuffer>,
  timeoutMessage: string,
): Promise<PushSubscription> {
  return withTimeout(
    registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    }),
    PUSH_STEP_TIMEOUT_MS,
    timeoutMessage,
  );
}

async function loadExistingSubscription(
  registration: ServiceWorkerRegistration,
  expectedPublicKey: string,
): Promise<PushSubscription | null> {
  const existingSubscription = await withTimeout(
    registration.pushManager.getSubscription(),
    3000,
    'Timed out checking the existing notification subscription.',
  );

  if (!existingSubscription) {
    return null;
  }

  if (!subscriptionMatchesVapidKey(existingSubscription, expectedPublicKey)) {
    const unsubscribed = await withTimeout(
      existingSubscription.unsubscribe(),
      3000,
      'Timed out removing the outdated notification subscription.',
    );
    if (!unsubscribed) {
      throw new Error('The browser refused to replace an outdated notification subscription. Remove this app or clear site data and try again.');
    }
    return null;
  }

  return existingSubscription;
}

function formatTimestamp(value?: string | null): string {
  if (!value) {
    return '—';
  }
  return new Date(value).toLocaleString();
}

function normalizeNotificationError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Failed to enable notifications';

  if (message.includes('Timed out creating the browser push subscription')) {
    return 'This browser did not complete the Web Push subscription handshake. On Linux, some Chromium-derived browsers disable or break desktop web push. Try the watcher link in Google Chrome, Brave, or Firefox.';
  }

  if (message.includes('Timed out refreshing the background worker')) {
    return 'The browser background worker did not recover cleanly. Reopen the app or try the watcher link in Google Chrome, Brave, or Firefox.';
  }

  return message;
}

function readStoredWatchTokens(): string[] {
  if (typeof window === 'undefined') {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(WATCH_STORAGE_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return Array.from(new Set(parsed.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)));
  } catch {
    return [];
  }
}

function writeStoredWatchTokens(tokens: string[]): void {
  if (typeof window === 'undefined') {
    return;
  }

  const normalized = Array.from(new Set(tokens.map((token) => token.trim()).filter(Boolean)));
  window.localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(normalized));
}

function getSubscriptionPayload(subscription: PushSubscription): PushSubscriptionJSONPayload {
  const json = subscription.toJSON() as PushSubscriptionJSONPayload;
  if (!json.endpoint || !json.keys?.auth || !json.keys?.p256dh) {
    throw new Error('Browser created a push subscription without encryption keys.');
  }

  return {
    endpoint: json.endpoint,
    keys: {
      auth: json.keys.auth,
      p256dh: json.keys.p256dh,
    },
  };
}

export function WatcherPage({ token }: { token: string }) {
  const [status, setStatus] = useState<ChannelStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notificationState, setNotificationState] = useState<'idle' | 'pending' | 'subscribed' | 'blocked' | 'unsupported' | 'failed'>('idle');
  const [watchState, setWatchState] = useState<'idle' | 'pending' | 'linked' | 'failed'>('idle');
  const [deviceWatchCount, setDeviceWatchCount] = useState(0);
  const shareUrl = useMemo(() => buildWatchUrl(token), [token]);

  useEffect(() => {
    let mounted = true;

    const load = async () => {
      try {
        const nextStatus = await alertsClient.getStatus(token);
        if (mounted) {
          setStatus(nextStatus);
          setError('');
        }
      } catch (nextError) {
        if (mounted) {
          setError(nextError instanceof Error ? nextError.message : 'Failed to load watcher status');
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    void load();
    const interval = setInterval(() => {
      void load();
    }, 5000);

    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, [token]);

  useEffect(() => {
    const checkSubscription = async () => {
      const storedTokens = readStoredWatchTokens();
      setDeviceWatchCount(storedTokens.length);
      setWatchState(storedTokens.includes(token) ? 'linked' : 'idle');

      if (!window.isSecureContext) {
        setNotificationState('failed');
        setError('Push notifications require HTTPS or localhost. This Hush Watch page is running on an insecure origin.');
        return;
      }

      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        setNotificationState('unsupported');
        return;
      }

      const registration = await ensureServiceWorkerRegistration();
      const existingSubscription = await withTimeout(
        registration.pushManager.getSubscription(),
        3000,
        'Timed out checking the existing notification subscription.',
      );
      if (existingSubscription) {
        const config = await alertsClient.getPushConfig();
        if (!subscriptionMatchesVapidKey(existingSubscription, config.public_key)) {
          setNotificationState('failed');
          setError('This device has an outdated notification subscription. Click Enable Notifications to refresh it.');
          return;
        }

        setNotificationState('subscribed');
        setError('');
        if (storedTokens.includes(token)) {
          await alertsClient.subscribe(token, getSubscriptionPayload(existingSubscription));
          setWatchState('linked');
        }
        return;
      }

      if (Notification.permission === 'denied') {
        setNotificationState('blocked');
      }
    };

    void checkSubscription().catch((nextError) => {
      setNotificationState('failed');
      setError(normalizeNotificationError(nextError));
    });
  }, [token]);

  const handleEnableNotifications = async () => {
    if (!window.isSecureContext) {
      setNotificationState('failed');
      setError('Push notifications require HTTPS or localhost. This Hush Watch page is running on an insecure origin.');
      return;
    }

    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      setNotificationState('unsupported');
      return;
    }

    setNotificationState('pending');
    setError('');

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      setNotificationState(permission === 'denied' ? 'blocked' : 'idle');
      if (permission !== 'denied') {
        setError('Notification permission was dismissed before setup could finish.');
      }
      return;
    }

    try {
      const registration = await ensureServiceWorkerRegistration();
      const config = await alertsClient.getPushConfig();
      const applicationServerKeyBytes = urlBase64ToUint8Array(config.public_key);
      const applicationServerKey = new Uint8Array(new ArrayBuffer(applicationServerKeyBytes.length));
      applicationServerKey.set(applicationServerKeyBytes);

      let subscription = await loadExistingSubscription(registration, config.public_key);

      if (!subscription) {
        try {
          subscription = await createPushSubscription(
            registration,
            applicationServerKey,
            'Timed out creating the browser push subscription.',
          );
        } catch (subscribeError) {
          const existing = await loadExistingSubscription(registration, config.public_key);
          if (existing) {
            subscription = existing;
          } else if (subscribeError instanceof DOMException && subscribeError.name === 'InvalidStateError') {
            throw subscribeError;
          } else {
            const freshRegistration = await withTimeout(
              refreshServiceWorkerRegistration(),
              5000,
              'Timed out refreshing the background worker.',
            );

            subscription = await loadExistingSubscription(freshRegistration, config.public_key);
            if (!subscription) {
              subscription = await createPushSubscription(
                freshRegistration,
                applicationServerKey,
                'Timed out creating the browser push subscription after refreshing the background worker.',
              );
            }
          }
        }
      }

      setNotificationState('subscribed');
      setError('');
    } catch (nextError) {
      setNotificationState('failed');
      setError(normalizeNotificationError(nextError));
    }
  };

  const handleAddWatch = async () => {
    if (notificationState !== 'subscribed') {
      setWatchState('failed');
      setError('Enable browser notifications on this device before adding this watch.');
      return;
    }

    setWatchState('pending');
    setError('');

    try {
      const registration = await ensureServiceWorkerRegistration();
      const config = await alertsClient.getPushConfig();
      const subscription = await loadExistingSubscription(registration, config.public_key);
      if (!subscription) {
        throw new Error('No active browser push subscription was found. Enable notifications first.');
      }

      await alertsClient.subscribe(token, getSubscriptionPayload(subscription));

      const nextTokens = Array.from(new Set([...readStoredWatchTokens(), token]));
      writeStoredWatchTokens(nextTokens);
      setDeviceWatchCount(nextTokens.length);
      setWatchState('linked');
    } catch (nextError) {
      setWatchState('failed');
      setError(normalizeNotificationError(nextError));
    }
  };

  const handleRemoveWatch = async () => {
    setWatchState('pending');
    setError('');

    try {
      const registration = await ensureServiceWorkerRegistration();
      const existingSubscription = await withTimeout(
        registration.pushManager.getSubscription(),
        3000,
        'Timed out checking the existing notification subscription.',
      );

      if (existingSubscription) {
        await alertsClient.unsubscribe(token, existingSubscription.endpoint);
      }

      const nextTokens = readStoredWatchTokens().filter((storedToken) => storedToken !== token);
      writeStoredWatchTokens(nextTokens);
      setDeviceWatchCount(nextTokens.length);
      setWatchState('idle');
    } catch (nextError) {
      setWatchState('failed');
      setError(normalizeNotificationError(nextError));
    }
  };

  const handleResetNotifications = async () => {
    setNotificationState('pending');
    setWatchState('pending');
    setError('');

    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map(async (registration) => {
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) {
          await subscription.unsubscribe().catch(() => undefined);
        }
        await registration.unregister();
      }));

      if ('caches' in window) {
        const cacheKeys = await caches.keys();
        await Promise.all(cacheKeys.map((key) => caches.delete(key)));
      }

      writeStoredWatchTokens([]);
      setDeviceWatchCount(0);
      setNotificationState('idle');
      setWatchState('idle');
      setError('Cleared the local notification state. Try Enable Notifications again.');
    } catch (nextError) {
      setNotificationState('failed');
      setWatchState('failed');
      setError(normalizeNotificationError(nextError));
    }
  };

  const mapsUrl = status?.last_location
    ? `https://www.google.com/maps?q=${status.last_location.latitude},${status.last_location.longitude}`
    : '';

  return (
    <main className="screen items-center px-6 py-16 overflow-y-auto">
      <div className="max-w-[520px] w-full flex flex-col" style={{ gap: '28px' }}>
        <div className="text-center">
          <h1
            style={{
              fontFamily: 'var(--font-display)',
              fontStyle: 'italic',
              fontSize: 'clamp(30px, 7vw, 40px)',
              color: 'var(--color-text)',
              marginBottom: '12px',
            }}
          >
            Hush Watch
          </h1>
          <p className="text-sm text-text-secondary max-w-md mx-auto leading-relaxed">
            First enable browser notifications for this device, then add this specific watch link.
            If the alert activates, this page shows the live or last reported location from the owner device.
          </p>
        </div>

        <div className="glass-card" style={{ padding: '22px' }}>
          <div className="system-panel">
            <div className="system-row">
              <span className="system-label">Watcher link</span>
              <span className="system-value" style={{ fontFamily: 'var(--font-mono)' }}>{token.slice(0, 10)}…</span>
            </div>
            <div className="system-row">
              <span className="system-label">Alert state</span>
              <span
                className="system-value"
                style={{
                  color:
                    status?.state === 'enabled'
                      ? 'var(--color-danger)'
                      : status?.state === 'enabling'
                      ? 'var(--color-warning)'
                      : 'var(--color-accent)',
                }}
              >
                {status?.state === 'enabled'
                  ? 'Enabled'
                  : status?.state === 'enabling'
                  ? 'Enabling'
                  : 'Inactive'}
              </span>
            </div>
            <div className="system-row">
              <span className="system-label">Device notifications</span>
              <span className="system-value">
                {notificationState === 'subscribed'
                  ? 'Ready'
                  : notificationState === 'blocked'
                  ? 'Blocked'
                  : notificationState === 'unsupported'
                  ? 'Unsupported'
                  : notificationState === 'pending'
                  ? 'Working'
                  : 'Not ready'}
              </span>
            </div>
            <div className="system-row">
              <span className="system-label">This watch</span>
              <span className="system-value">
                {watchState === 'linked'
                  ? 'Added'
                  : watchState === 'pending'
                  ? 'Working'
                  : 'Not added'}
              </span>
            </div>
            <div className="system-row">
              <span className="system-label">Watched on device</span>
              <span className="system-value">{deviceWatchCount}</span>
            </div>
            <div className="system-row">
              <span className="system-label">Last location</span>
              <span className="system-value">{status?.last_location ? 'Available' : 'Waiting'}</span>
            </div>
            <div className="system-row" style={{ borderBottom: 'none' }}>
              <span className="system-label">Updated</span>
              <span className="system-value">{formatTimestamp(status?.last_location_at)}</span>
            </div>
          </div>
        </div>

        <div className="glass-card" style={{ padding: '22px' }}>
          <h2 className="text-sm font-semibold text-text" style={{ marginBottom: '16px' }}>Live / Last Known Coordinates</h2>
          {loading && (
            <p className="text-sm text-text-muted">Loading watcher status…</p>
          )}
          {!loading && status?.last_location && (
            <div className="space-y-3">
              <div className="glass-card" style={{ padding: '14px 16px', background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.08)' }}>
                <p className="text-xs text-text-muted mb-2">Latitude</p>
                <p className="text-sm text-text" style={{ fontFamily: 'var(--font-mono)' }}>{status.last_location.latitude.toFixed(6)}</p>
              </div>
              <div className="glass-card" style={{ padding: '14px 16px', background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.08)' }}>
                <p className="text-xs text-text-muted mb-2">Longitude</p>
                <p className="text-sm text-text" style={{ fontFamily: 'var(--font-mono)' }}>{status.last_location.longitude.toFixed(6)}</p>
              </div>
              <div className="glass-card" style={{ padding: '14px 16px', background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.08)' }}>
                <p className="text-xs text-text-muted mb-2">Accuracy</p>
                <p className="text-sm text-text" style={{ fontFamily: 'var(--font-mono)' }}>±{Math.round(status.last_location.accuracy)}m</p>
              </div>
              {typeof status.last_location.altitude === 'number' && (
                <div className="glass-card" style={{ padding: '14px 16px', background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.08)' }}>
                  <p className="text-xs text-text-muted mb-2">Altitude</p>
                  <p className="text-sm text-text" style={{ fontFamily: 'var(--font-mono)' }}>{status.last_location.altitude.toFixed(1)}m</p>
                </div>
              )}
              {typeof status.last_location.heading === 'number' && (
                <div className="glass-card" style={{ padding: '14px 16px', background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.08)' }}>
                  <p className="text-xs text-text-muted mb-2">Heading</p>
                  <p className="text-sm text-text" style={{ fontFamily: 'var(--font-mono)' }}>{Math.round(status.last_location.heading)}°</p>
                </div>
              )}
              {typeof status.last_location.speed === 'number' && (
                <div className="glass-card" style={{ padding: '14px 16px', background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.08)' }}>
                  <p className="text-xs text-text-muted mb-2">Speed</p>
                  <p className="text-sm text-text" style={{ fontFamily: 'var(--font-mono)' }}>{status.last_location.speed.toFixed(1)} m/s</p>
                </div>
              )}
              <div className="glass-card" style={{ padding: '14px 16px', background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.08)' }}>
                <p className="text-xs text-text-muted mb-2">Recorded</p>
                <p className="text-sm text-text" style={{ fontFamily: 'var(--font-mono)' }}>{formatTimestamp(status.last_location.recorded_at)}</p>
              </div>
              <a className="btn-primary w-full text-center" href={mapsUrl} target="_blank" rel="noreferrer">
                Open in Maps
              </a>
            </div>
          )}
          {!loading && !status?.last_location && (
            <p className="text-sm text-text-muted leading-relaxed">
              No GPS fix has been reported yet. If the alarm activates, this page will update with the live or most recent location the owner shared.
            </p>
          )}
        </div>

        <div className="glass-card" style={{ padding: '22px' }}>
          <h2 className="text-sm font-semibold text-text" style={{ marginBottom: '16px' }}>Notifications & This Watch</h2>
          <div className="flex flex-col" style={{ gap: '12px' }}>
            <button className="btn-primary w-full" onClick={handleEnableNotifications} disabled={notificationState === 'pending'}>
              {notificationState === 'subscribed'
                ? 'Notifications Ready'
                : notificationState === 'pending'
                ? 'Enabling Notifications...'
                : 'Enable Notifications'}
            </button>
            <button
              className="btn-secondary w-full"
              onClick={handleAddWatch}
              disabled={notificationState !== 'subscribed' || watchState === 'linked' || watchState === 'pending'}
            >
              {watchState === 'linked'
                ? 'This Watch Added'
                : watchState === 'pending'
                ? 'Adding This Watch...'
                : 'Add This Watch'}
            </button>
            {watchState === 'linked' && (
              <button className="btn-secondary w-full" onClick={handleRemoveWatch}>
                Remove This Watch
              </button>
            )}
            {(notificationState === 'failed' || notificationState === 'blocked') && (
              <button className="btn-secondary w-full" onClick={handleResetNotifications}>
                Reset Notifications
              </button>
            )}
            <button
              className="btn-secondary w-full"
              onClick={async () => {
                await navigator.clipboard.writeText(shareUrl);
              }}
            >
              Copy Link
            </button>
          </div>
          <p className="text-[11px] text-text-muted leading-relaxed" style={{ marginTop: '16px' }}>
            {notificationState === 'subscribed'
              ? watchState === 'linked'
                ? 'Browser notifications are ready, and this specific watch link is linked on this device.'
                : 'Browser notifications are ready. Add this specific watch link to receive alerts for it on this device.'
              : notificationState === 'blocked'
              ? 'Notifications are blocked in this browser.'
              : notificationState === 'unsupported'
              ? 'This browser does not support service worker push.'
              : notificationState === 'failed'
              ? 'Could not complete notification setup. Check the message below and try again.'
              : notificationState === 'pending'
              ? 'Setting up the background worker and browser push subscription.'
              : 'Step 1: enable browser notifications for this device. Step 2: add this watch link so Hush Link knows this device should receive alerts for it.'}
          </p>
        </div>

        {error && (
          <p className="text-xs text-warning text-center max-w-md mx-auto leading-relaxed">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
