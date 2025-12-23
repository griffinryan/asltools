export interface AuthState {
  mode: 'guest' | 'oauth' | 'user';
  displayName: string;
  userId?: string;
  sessionId?: string;
  token?: string;
}

const GUEST_KEY = 'rtv_guest';
const MODE_KEY = 'rtv_auth_mode';
const USER_ID_KEY = 'rtv_user_id';
const SESSION_ID_KEY = 'rtv_session_id';
const PROFILE_KEY = 'rtv_profile';
const TOKEN_KEY = 'rtv_auth_token';

function getApiBase(): string | null {
  const base = (import.meta as any).env?.VITE_API_BASE_URL as string | undefined;
  if (!base) return null;
  return base.endsWith('/') ? base.slice(0, -1) : base;
}

function parseGuest(): { displayName: string } | null {
  const raw = localStorage.getItem(GUEST_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { displayName?: string };
    return { displayName: parsed.displayName ?? 'Guest Operator' };
  } catch {
    return null;
  }
}

function parseProfile(): { displayName: string } | null {
  const raw = localStorage.getItem(PROFILE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { displayName?: string };
    if (!parsed.displayName) return null;
    return { displayName: parsed.displayName };
  } catch {
    return null;
  }
}

async function ensureGuestSession(displayName: string): Promise<{ userId?: string; sessionId?: string }> {
  const apiBase = getApiBase();
  if (!apiBase) return {};
  const existingUser = localStorage.getItem(USER_ID_KEY);
  const existingSession = localStorage.getItem(SESSION_ID_KEY);
  const existingToken = localStorage.getItem(TOKEN_KEY);
  if (existingUser && existingSession && existingToken) {
    return { userId: existingUser, sessionId: existingSession };
  }

  const response = await fetch(`${apiBase}/guest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName })
  });

  if (!response.ok) {
    return {};
  }

  const data = (await response.json()) as {
    user?: { id?: string };
    session?: { id?: string; token?: string };
  };

  if (data.user?.id) localStorage.setItem(USER_ID_KEY, data.user.id);
  if (data.session?.id) localStorage.setItem(SESSION_ID_KEY, data.session.id);
  if (data.session?.token) localStorage.setItem(TOKEN_KEY, data.session.token);

  return { userId: data.user?.id, sessionId: data.session?.id };
}

export async function resolveAuthState(): Promise<AuthState | null> {
  const modeRaw = localStorage.getItem(MODE_KEY);
  if (!modeRaw) return null;
  const mode = modeRaw.startsWith('oauth')
    ? 'oauth'
    : modeRaw === 'user'
      ? 'user'
      : 'guest';
  const profile = parseProfile();
  const guest = parseGuest();
  const displayName = profile?.displayName ?? guest?.displayName ?? 'Guest Operator';

  const token = localStorage.getItem(TOKEN_KEY) ?? undefined;
  const apiBase = getApiBase();

  if (token && apiBase) {
    const response = await fetch(`${apiBase}/me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (response.ok) {
      const data = (await response.json()) as { user?: { id: string; display_name: string } };
      if (data.user?.id) {
        localStorage.setItem(USER_ID_KEY, data.user.id);
      }
      if (data.user?.display_name) {
        localStorage.setItem(PROFILE_KEY, JSON.stringify({ displayName: data.user.display_name }));
      }
      return {
        mode,
        displayName: data.user?.display_name ?? displayName,
        userId: data.user?.id,
        sessionId: localStorage.getItem(SESSION_ID_KEY) ?? undefined,
        token
      };
    }
  }

  if (mode === 'oauth' && !profile?.displayName) {
    return null;
  }

  const { userId, sessionId } = await ensureGuestSession(displayName);

  return {
    mode,
    displayName,
    userId,
    sessionId,
    token
  };
}
