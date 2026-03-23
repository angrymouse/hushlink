'use client';

import { Capacitor } from '@capacitor/core';
import { useEffect } from 'react';

export function PWARegistrar() {
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !('serviceWorker' in navigator)) {
      return;
    }

    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error) => {
      console.error('Service worker registration failed', error);
    });
  }, []);

  return null;
}
