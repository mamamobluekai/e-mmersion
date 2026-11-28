import { useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useNotifications } from '../../hooks/useNotifications';
import styles from './NotificationBell.module.css';

function formatTime(value) {
  const date = new Date(value);
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return date.toLocaleDateString();
}

export default function NotificationBell() {
  const navigate = useNavigate();
  const { notifications, unreadCount, loading, error, refresh, markRead, markAllRead, deleteAll } = useNotifications();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const wrapperRef = useRef(null);

  useEffect(() => {
    function handlePointerDown(event) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target)) setOpen(false);
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') setOpen(false);
    }

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const runAction = async (action) => {
    setBusy(true);
    setActionError('');
    try {
      await action();
    } catch (err) {
      setActionError(err.message || 'Could not update notifications.');
    } finally {
      setBusy(false);
    }
  };

  const openNotification = (notification) => {
    if (!notification.is_read) void runAction(() => markRead(notification.id));
    if (notification.action_url) {
      setOpen(false);
      navigate(notification.action_url);
    }
  };

  return (
    <div className={styles.wrapper} ref={wrapperRef}>
      <button
        type="button"
        className={styles.button}
        onClick={() => setOpen((value) => !value)}
        aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
        aria-expanded={open}
      >
        <Bell size={19} strokeWidth={1.8} />
        {unreadCount > 0 && <span className={styles.badge}>{unreadCount > 99 ? '99+' : unreadCount}</span>}
      </button>

      {open && (
        <div className={styles.panel} role="dialog" aria-label="Notifications">
          <div className={styles.header}>
            <strong>Notifications</strong>
            <div className={styles.actions}>
              {unreadCount > 0 && (
                <button type="button" className={styles.readAll} disabled={busy} onClick={() => runAction(markAllRead)}>
                  <CheckCheck size={14} /> Mark all read
                </button>
              )}
              {notifications.length > 0 && (
                <button type="button" className={styles.clearAll} disabled={busy} onClick={() => runAction(deleteAll)}>
                  <Trash2 size={14} /> Clear all
                </button>
              )}
            </div>
          </div>
          {(actionError || error) && <div className={styles.empty} role="alert">
            <p>{actionError || error}</p>
            <button type="button" className={styles.readAll} disabled={busy} onClick={() => runAction(refresh)}>Refresh notifications</button>
          </div>}
          <div className={styles.list}>
            {loading && <p className={styles.empty}>Loading...</p>}
            {!loading && !error && notifications.length === 0 && <p className={styles.empty}>No notifications.</p>}
            {!loading && notifications.map((notification) => (
              <button
                type="button"
                key={notification.id}
                disabled={busy}
                className={`${styles.item} ${notification.is_read ? styles.read : styles.unread}`}
                onClick={() => openNotification(notification)}
              >
                <span className={styles.itemTitle}>{notification.title}</span>
                <span className={styles.itemMessage}>{notification.message}</span>
                <span className={styles.itemTime}>{formatTime(notification.created_at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
