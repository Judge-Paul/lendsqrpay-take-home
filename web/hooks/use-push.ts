'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api-client';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((character) => character.charCodeAt(0)));
}

export function usePushNotifications() {
  const [supported, setSupported] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const available =
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window;
    setSupported(available);
    if (!available) {
      return;
    }
    api
      .get<{ data: { publicKey: string | null } }>('/notifications/push/key')
      .then(({ data }) => setConfigured(Boolean(data.publicKey)))
      .catch(() => setConfigured(false));
    navigator.serviceWorker
      .getRegistration()
      .then(async (registration) => {
        const subscription = registration ? await registration.pushManager.getSubscription() : null;
        setSubscribed(Boolean(subscription));
      })
      .catch(() => undefined);
  }, []);

  const enable = useCallback(async () => {
    setPending(true);
    setError(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setError('Browser notifications were not allowed.');
        return;
      }
      const registration = await navigator.serviceWorker.register('/sw.js');
      const { data } = await api.get<{ data: { publicKey: string | null } }>('/notifications/push/key');
      if (!data.publicKey) {
        setError('Browser notifications are not configured.');
        return;
      }
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.publicKey) as BufferSource,
      });
      await api.post('/notifications/push/subscribe', subscription.toJSON());
      setSubscribed(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not enable browser notifications.');
    } finally {
      setPending(false);
    }
  }, []);

  const disable = useCallback(async () => {
    setPending(true);
    setError(null);
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = registration ? await registration.pushManager.getSubscription() : null;
      if (subscription) {
        await api.post('/notifications/push/unsubscribe', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      setSubscribed(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not turn off browser notifications.');
    } finally {
      setPending(false);
    }
  }, []);

  return { supported: supported && configured, subscribed, pending, error, enable, disable };
}
