export type AlertState = 'inactive' | 'enabling' | 'enabled';

export interface AlertLocationPayload {
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude?: number | null;
  heading?: number | null;
  speed?: number | null;
  recorded_at: string;
}

export interface ChannelStatus {
  state: AlertState;
  token: string;
  active: boolean;
  enabling_at?: string | null;
  activated_at?: string | null;
  last_location?: AlertLocationPayload | null;
  last_location_at?: string | null;
  subscriber_count: number;
}

export interface PushSubscriptionJSONPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

const fallbackPublicAppBaseUrl = 'https://hushlink.tech';

interface PushConfigResponse {
  public_key: string;
}

function getServerBaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_SERVER_BASE_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/$/, '');
  }

  return '';
}

export function getPublicAppBaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_APP_BASE_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/$/, '');
  }

  if (typeof window !== 'undefined') {
    const { origin, protocol } = window.location;
    if (protocol === 'http:' || protocol === 'https:') {
      return origin.replace(/\/$/, '');
    }
  }

  return fallbackPublicAppBaseUrl;
}

async function postJSON<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${getServerBaseUrl()}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Request to ${path} failed (${response.status}): ${text || response.statusText}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text.trim()) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

export function buildWatchUrl(token: string): string {
  return `${getPublicAppBaseUrl()}/watch/${token}`;
}

export function geolocationToPayload(position: GeolocationPosition): AlertLocationPayload {
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    accuracy: position.coords.accuracy,
    altitude: position.coords.altitude,
    heading: position.coords.heading,
    speed: position.coords.speed,
    recorded_at: new Date(position.timestamp).toISOString(),
  };
}

export const alertsClient = {
  registerOwnerChannel(token: string, ownerSecret: string) {
    return postJSON<ChannelStatus>('/alerts/owner/register', {
      token,
      owner_secret: ownerSecret,
    });
  },

  getOwnerStatus(token: string, ownerSecret: string) {
    return postJSON<ChannelStatus>('/alerts/owner/status', {
      token,
      owner_secret: ownerSecret,
    });
  },

  getStatus(token: string) {
    return postJSON<ChannelStatus>('/alerts/watch/status', { token });
  },

  getPushConfig() {
    return postJSON<PushConfigResponse>('/alerts/push/config', {});
  },

  subscribe(token: string, subscription: PushSubscriptionJSONPayload) {
    return postJSON<void>('/alerts/watch/subscribe', {
      token,
      subscription,
    });
  },

  unsubscribe(token: string, endpoint: string) {
    return postJSON<void>('/alerts/watch/unsubscribe', {
      token,
      endpoint,
    });
  },

  activate(token: string, ownerSecret: string, location?: AlertLocationPayload | null) {
    return postJSON<ChannelStatus>('/alerts/owner/activate', {
      token,
      owner_secret: ownerSecret,
      location: location ?? undefined,
    });
  },

  begin(token: string, ownerSecret: string, location?: AlertLocationPayload | null) {
    return postJSON<ChannelStatus>('/alerts/owner/begin', {
      token,
      owner_secret: ownerSecret,
      location: location ?? undefined,
    });
  },

  updateLocation(token: string, ownerSecret: string, location: AlertLocationPayload) {
    return postJSON<ChannelStatus>('/alerts/owner/location', {
      token,
      owner_secret: ownerSecret,
      location,
    });
  },

  resolve(token: string, ownerSecret: string) {
    return postJSON<ChannelStatus>('/alerts/owner/resolve', {
      token,
      owner_secret: ownerSecret,
    });
  },

  deleteOwnerChannel(token: string, ownerSecret: string) {
    return postJSON<void>('/alerts/owner/delete', {
      token,
      owner_secret: ownerSecret,
    });
  },
};
