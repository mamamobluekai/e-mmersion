import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  deleteAllNotifications,
} from '../api/notificationApi';
import { useAuth } from './AuthContext';
import { NotificationContext } from './notificationContext';
import { SOCKET_URL } from '../config/api';

const emptyInbox = { notifications: [], unreadCount: 0, error: '' };

export function NotificationProvider({ children }) {
  const { user, token } = useAuth();
  const userId = user?.id;
  const [inbox, setInbox] = useState(emptyInbox);
  const refreshRef = useRef(null);

  useEffect(() => {
    if (!userId || !token) return undefined;

    let mounted = true;
    let version = 0;
    let refreshSoon;
    const load = async () => {
      const request = ++version;
      try {
        const data = await getNotifications();
        if (mounted && request === version) {
          setInbox({ owner: userId, notifications: data.notifications || [], unreadCount: data.unreadCount ?? 0, error: '' });
        }
      } catch (err) {
        if (mounted && request === version) {
          setInbox((current) => ({ ...(current.owner === userId ? current : emptyInbox), owner: userId, error: err.message }));
        }
      }
    };
    refreshRef.current = load;
    const queueRefresh = () => {
      if (refreshSoon !== undefined) return;
      refreshSoon = window.setTimeout(() => {
        refreshSoon = undefined;
        void load();
      }, 100);
    };

    void load();
    const refreshId = window.setInterval(load, 60000);
    const socket = io(SOCKET_URL, { auth: { token } });
    socket.on('notification:new', queueRefresh);
    socket.on('notification:changed', queueRefresh);
    socket.on('connect', queueRefresh);

    return () => {
      mounted = false;
      window.clearInterval(refreshId);
      window.clearTimeout(refreshSoon);
      socket.disconnect();
      refreshRef.current = null;
    };
  }, [userId, token]);

  const refresh = useCallback(() => refreshRef.current?.(), []);
  const markRead = useCallback(async (id) => {
    await markNotificationRead(id);
    await refresh();
  }, [refresh]);

  const markAllRead = useCallback(async () => {
    await markAllNotificationsRead();
    await refresh();
  }, [refresh]);

  const deleteAll = useCallback(async () => {
    await deleteAllNotifications();
    await refresh();
  }, [refresh]);

  const isCurrent = Boolean(token && userId && inbox.owner === userId);
  const { notifications, unreadCount, error } = isCurrent ? inbox : emptyInbox;
  const loading = Boolean(userId && token && !isCurrent);
  const value = useMemo(() => ({
    notifications,
    unreadCount,
    loading,
    error,
    refresh,
    markRead,
    markAllRead,
    deleteAll,
  }), [notifications, unreadCount, loading, error, refresh, markRead, markAllRead, deleteAll]);

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

