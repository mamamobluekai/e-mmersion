import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { logoutUser } from '../api/userApi';
import { useSessionActivity } from '../hooks/useSessionActivity';
import { authSessionId, sameAuthSession, SESSION_ENDED, SESSION_TOKEN_UPDATED } from '../utils/authRefresh';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try {
      const storedUser = localStorage.getItem('wim-user');
      return storedUser ? JSON.parse(storedUser) : null;
    } catch {
      return null;
    }
  });

  const [token, setToken] = useState(() => localStorage.getItem('wim-token') || '');
  const [csrfToken, setCsrfToken] = useState(() => localStorage.getItem('wim-csrf') || '');
  const latestAccountUpdate = useRef(0);

  useEffect(() => {
    function updateToken(event) {
      setToken(event.detail);
      setCsrfToken(localStorage.getItem('wim-csrf') || '');
    }
    function endSession() {
      setUser(null);
      setToken('');
      setCsrfToken('');
    }
    function syncSession(event) {
      if (event.key !== 'wim-token') return;
      if (!event.newValue) endSession();
      else if (sameAuthSession(event.oldValue, event.newValue)) setToken(event.newValue);
      else window.location.reload();
    }
    window.addEventListener(SESSION_TOKEN_UPDATED, updateToken);
    window.addEventListener(SESSION_ENDED, endSession);
    window.addEventListener('storage', syncSession);
    return () => {
      window.removeEventListener(SESSION_TOKEN_UPDATED, updateToken);
      window.removeEventListener(SESSION_ENDED, endSession);
      window.removeEventListener('storage', syncSession);
    };
  }, []);

  useEffect(() => {
    if (user) {
      localStorage.setItem('wim-user', JSON.stringify(user));
    } else {
      localStorage.removeItem('wim-user');
    }
  }, [user]);

  useEffect(() => {
    if (token) {
      localStorage.setItem('wim-token', token);
    } else {
      localStorage.removeItem('wim-token');
    }
  }, [token]);

  useEffect(() => {
    if (csrfToken) {
      localStorage.setItem('wim-csrf', csrfToken);
    } else {
      localStorage.removeItem('wim-csrf');
    }
  }, [csrfToken]);

  const syncAccountStatus = useCallback(({ id, status, terms_accepted }, startedAt) => {
    // A response started before password setup or agreement acceptance may
    // arrive after that action has already updated the account in this tab.
    if (startedAt < latestAccountUpdate.current) return;
    latestAccountUpdate.current = startedAt;
    const must_change_password = status === 'pending_activation';
    setUser((current) => {
      if (!current || current.id !== id) return current;
      if (current.status === status && current.terms_accepted === terms_accepted && current.must_change_password === must_change_password) return current;
      return { ...current, status, terms_accepted, must_change_password };
    });
  }, []);
  useSessionActivity(user ? authSessionId(token) : null, syncAccountStatus);

  const login = useCallback((authData) => {
    latestAccountUpdate.current = performance.now();
    const nextUser = authData?.user || null;
    // The dashboard can make its first requests as soon as the login form navigates.
    if (nextUser && authData.accessToken) {
      localStorage.setItem('wim-user', JSON.stringify(nextUser));
      localStorage.setItem('wim-token', authData.accessToken);
      if (authData.csrfToken) localStorage.setItem('wim-csrf', authData.csrfToken);
    }
    setUser(nextUser);
    setToken(authData?.accessToken || '');
    setCsrfToken(authData?.csrfToken || '');
    if (typeof nextUser?.skip_splash_screen === 'boolean') {
      localStorage.setItem('wim-skip-splash-screen', String(nextUser.skip_splash_screen));
    }
  }, []);

  // Clears local state first and revokes the session on the server after, so a
  // failed request (offline, expired token) can never strand the user in a
  // half-logged-in state. Admins revoke through /admin/logout via
  // AdminAuthContext, so their token is skipped here.
  const logout = useCallback(async () => {
    const isAdmin = user?.role === 'admin';

    setUser(null);
    setToken('');
    setCsrfToken('');

    if (isAdmin) return;

    try {
      await logoutUser();
    } catch (e) {
      // The local session is already gone, so a revoke failure is not worth
      // blocking the user on; the server expires the token on its own.
      console.error('Logout revoke error:', e.message);
    }
  }, [user]);

  const updateUser = useCallback((partial) => {
    latestAccountUpdate.current = performance.now();
    setUser((prev) => (prev ? { ...prev, ...partial } : null));
  }, []);

  const value = useMemo(
    () => ({ user, token, login, logout, updateUser, isAuthenticated: Boolean(user) }),
    [user, token, login, logout, updateUser]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
