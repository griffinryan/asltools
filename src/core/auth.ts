export interface AuthState {
  mode: 'guest' | 'oauth';
  displayName: string;
  userId?: string;
  sessionId?: string;
}

const GUEST_KEY = 'rtv_guest';
const MODE_KEY = 'rtv_auth_mode';
const USER_ID_KEY = 'rtv_user_id';
const SESSION_ID_KEY = 'rtv_session_id';
const PROFILE_KEY = 'rtv_profile';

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
  if (existingUser && existingSession) {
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
    session?: { id?: string };
  };

  if (data.user?.id) localStorage.setItem(USER_ID_KEY, data.user.id);
  if (data.session?.id) localStorage.setItem(SESSION_ID_KEY, data.session.id);

  return { userId: data.user?.id, sessionId: data.session?.id };
}

export async function resolveAuthState(): Promise<AuthState | null> {
  const modeRaw = localStorage.getItem(MODE_KEY);
  if (!modeRaw) return null;
  const mode = modeRaw.startsWith('oauth') ? 'oauth' : 'guest';
  const profile = parseProfile();
  const guest = parseGuest();
  const displayName = profile?.displayName ?? guest?.displayName ?? 'Guest Operator';

  if (mode === 'oauth' && !profile?.displayName) {
    return null;
  }

  const { userId, sessionId } = await ensureGuestSession(displayName);

  return {
    mode,
    displayName,
    userId,
    sessionId
  };
}
