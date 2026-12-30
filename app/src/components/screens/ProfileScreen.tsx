'use client';

import { useState, useEffect } from 'react';
import { useGameStore } from '@/store/gameStore';
import { useWallet } from '@/components/MiniKitProvider';
import { ScreenHeader } from '@/components/ScreenHeader';
import { StreakTiles } from '@/components/StreakTiles';
import { BellIcon, ChevronDownIcon } from '@/components/Icons';
import {
  getWorldNotificationPermission,
  requestWorldNotificationPermission,
  type WorldNotificationPermissionState,
} from '@/lib/worldcoin';

interface NotificationPreferences {
  notifications_enabled: boolean;
  notify_streak_risk: boolean;
  notify_achievements: boolean;
  notify_reminders: boolean;
  notify_results: boolean;
}

interface UserStats {
  totalGames: number;
  totalWins: number;
  winRate: number;
  totalEarnings: number;
  currentStreak: number;
  longestStreak: number;
  hasStreakInsurance: boolean;
  rank: number | null;
}

const NOTIFICATION_TYPES: { key: keyof NotificationPreferences; label: string }[] = [
  { key: 'notify_streak_risk', label: 'Streak reminders' },
  { key: 'notify_achievements', label: 'Achievements' },
  { key: 'notify_reminders', label: 'Daily reminders' },
  { key: 'notify_results', label: 'Results and prizes' },
];

function Toggle({ label, isOn, disabled, onToggle }: {
  label: string;
  isOn: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between">
      <span>{label}</span>
      <button
        role="switch"
        aria-checked={isOn}
        aria-label={label}
        disabled={disabled}
        onClick={onToggle}
        className={`relative h-8 w-[52px] shrink-0 rounded-full transition-colors ${isOn ? 'bg-primary' : 'bg-[#8b8579]'}`}
      >
        <span
          className={`absolute top-[3px] left-[3px] h-[26px] w-[26px] rounded-full bg-white transition-transform duration-200 ${
            isOn ? 'translate-x-5' : ''
          }`}
        />
      </button>
    </div>
  );
}

export function ProfileScreen() {
  const { 
    currentStreak,
    hasStreakInsurance,
  } = useGameStore();
  
  // Get the actual username from MiniKit/World App
  const { username: miniKitUsername, signIn, signInError } = useWallet();
  
  // Prefer MiniKit username, fallback to store or 'Anonymous'
  const displayUsername = miniKitUsername || 'Anonymous';

  const [userStats, setUserStats] = useState<UserStats | null>(null);
  const [isLoadingStats, setIsLoadingStats] = useState(true);
  const [resolvedUserId, setResolvedUserId] = useState<string | null>(null);
  const [showNotificationSettings, setShowNotificationSettings] = useState(false);
  const [notificationPrefs, setNotificationPrefs] = useState<NotificationPreferences>({
    notifications_enabled: true,
    notify_streak_risk: true,
    notify_achievements: true,
    notify_reminders: true,
    notify_results: true,
  });
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [worldNotifPerm, setWorldNotifPerm] = useState<WorldNotificationPermissionState>('unknown');
  const [requestingWorldNotifs, setRequestingWorldNotifs] = useState(false);
  const [worldNotifMessage, setWorldNotifMessage] = useState<string | null>(null);

  // Check World App's OS/mini-app notification permission state
  useEffect(() => {
    let cancelled = false;
    getWorldNotificationPermission().then((state) => {
      if (!cancelled) setWorldNotifPerm(state);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Use fetched stats or defaults
  const stats = userStats || {
    totalGames: 0,
    totalWins: 0,
    winRate: 0,
    totalEarnings: 0,
    currentStreak: 0,
    longestStreak: 0,
    hasStreakInsurance: false,
    rank: null,
  };

  useEffect(() => {
    signIn()
      .then((user) => setResolvedUserId(user.id))
      .catch(() => setIsLoadingStats(false));
  }, [signIn]);

  // Fetch user stats from API
  useEffect(() => {
    const fetchUserStats = async () => {
      if (!resolvedUserId) {
        return;
      }
      
      setIsLoadingStats(true);
      try {
        const response = await fetch('/api/user/stats');
        if (response.ok) {
          const data = await response.json();
          if (data.success && data.stats) {
            setUserStats({
              totalGames: data.stats.totalGames,
              totalWins: data.stats.totalWins,
              winRate: data.stats.winRate,
              totalEarnings: data.stats.totalEarnings,
              currentStreak: data.stats.currentStreak,
              longestStreak: data.stats.longestStreak,
              hasStreakInsurance: data.stats.hasStreakInsurance,
              rank: data.stats.rank,
            });
          }
        } else if (response.status === 404) {
          // User not found in DB - they haven't played yet, show zeros
          console.log('[Profile] User not found in database - showing default stats');
          setUserStats({
            totalGames: 0,
            totalWins: 0,
            winRate: 0,
            totalEarnings: 0,
            currentStreak: 0,
            longestStreak: 0,
            hasStreakInsurance: false,
            rank: null,
          });
        }
      } catch (error) {
        console.error('[Profile] Failed to fetch user stats:', error);
      } finally {
        setIsLoadingStats(false);
      }
    };

    fetchUserStats();
  }, [resolvedUserId]);

  // Fetch notification preferences on load
  useEffect(() => {
    const fetchNotificationPrefs = async () => {
      if (!resolvedUserId) return;
      
      try {
        const response = await fetch('/api/user/notifications');
        if (response.ok) {
          const prefs = await response.json();
          setNotificationPrefs(prefs);
        }
      } catch (error) {
        console.error('[Notifications] Failed to fetch preferences:', error);
      }
    };

    fetchNotificationPrefs();
  }, [resolvedUserId]);

  const handleEnableWorldNotifications = async () => {
    setRequestingWorldNotifs(true);
    setWorldNotifMessage(null);
    try {
      const result = await requestWorldNotificationPermission();
      if (result.granted) {
        setWorldNotifPerm('granted');
        setWorldNotifMessage('World App notifications are enabled.');
      } else if (result.message) {
        setWorldNotifMessage(result.message);
      }
      return result.granted;
    } finally {
      setRequestingWorldNotifs(false);
    }
  };

  // Toggle a notification preference
  const toggleNotificationPref = async (key: keyof NotificationPreferences) => {
    const newValue = !notificationPrefs[key];
    const newPrefs = { ...notificationPrefs, [key]: newValue };
    
    // If disabling master toggle, disable all
    if (key === 'notifications_enabled' && !newValue) {
      Object.keys(newPrefs).forEach(k => {
        if (k !== 'notifications_enabled') {
          newPrefs[k as keyof NotificationPreferences] = false;
        }
      });
    }
    
    // If enabling a category, ensure master is on
    if (key !== 'notifications_enabled' && newValue) {
      newPrefs.notifications_enabled = true;
    }

    // If enabling notifications while World App permission is denied, prompt World App
    if (newValue && worldNotifPerm === 'denied') {
      await handleEnableWorldNotifications();
    }
    
    setNotificationPrefs(newPrefs);
    
    // Save to server
    if (!resolvedUserId) {
      console.log('[Notifications] No userId - preferences updated locally only');
      return;
    }
    
    setSavingPrefs(true);
    try {
      await fetch('/api/user/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newPrefs),
      });
      console.log('[Notifications] Preferences saved');
    } catch (error) {
      console.error('[Notifications] Failed to save preferences:', error);
    } finally {
      setSavingPrefs(false);
    }
  };

  const show = (value: string | number) => (isLoadingStats ? '...' : value);
  const streak = userStats ? userStats.currentStreak : currentStreak;
  const earnings = `$${stats.totalEarnings.toFixed(2)}`;
  const earningsSize = earnings.length <= 6 ? '!text-[56px]' : earnings.length <= 7 ? '!text-[46px]' : '!text-[36px]';

  const badges = [
    streak >= 7 && '7-day streak',
    stats.totalWins >= 10 && '10 wins',
    stats.winRate >= 50 && '50%+ win rate',
  ].filter((badge): badge is string => Boolean(badge));

  return (
    <div className="screen">
      <ScreenHeader title={`@${displayUsername}`} />
      {signInError && <p role="alert" className="text-center text-sm text-accent">{signInError}</p>}

      <div className="tile-board">
        <div className="tile col-span-2 row-span-2">
          <span className="text-[15px] font-semibold">Earned</span>
          <strong className={`money !leading-tight !tracking-tighter ${earningsSize}`}>{show(earnings)}</strong>
        </div>
        <div className="tile">
          <strong>{show(stats.rank ? `#${stats.rank}` : '--')}</strong>
          rank
        </div>
        <div className="tile">
          <strong>{show(`${stats.winRate}%`)}</strong>
          win rate
        </div>
        <div className="tile">
          <strong>{show(stats.totalGames)}</strong>
          played
        </div>
        <div className="tile">
          <strong>{show(stats.totalWins)}</strong>
          won
        </div>
        <div className="tile">
          <strong>{show(stats.longestStreak)}</strong>
          best streak
        </div>
      </div>

      <StreakTiles streak={streak} isInsured={stats.hasStreakInsurance || hasStreakInsurance} />

      {badges.length > 0 && (
        <ul aria-label="Badges" className="flex flex-wrap justify-center gap-2">
          {badges.map((badge) => (
            <li key={badge} className="rounded-[10px] border-3 border-ink bg-amber px-3 py-1 text-sm font-bold text-ink">
              {badge}
            </li>
          ))}
        </ul>
      )}

      <div className="rounded-2xl border-3 border-ink bg-tile px-4 font-bold text-ink">
        <button
          onClick={() => setShowNotificationSettings(!showNotificationSettings)}
          aria-expanded={showNotificationSettings}
          className="flex h-14 w-full items-center gap-2.5"
        >
          <BellIcon />
          Notifications
          <span className="ml-auto text-sm font-medium text-ink-soft">
            {worldNotifPerm === 'denied'
              ? 'Off in World App'
              : notificationPrefs.notifications_enabled
                ? 'On'
                : 'Off'}
          </span>
          <span className={`transition-transform ${showNotificationSettings ? 'rotate-180' : ''}`}>
            <ChevronDownIcon size={18} />
          </span>
        </button>

        {showNotificationSettings && (
          <div className="border-t-2 border-tan py-2">
            {worldNotifPerm === 'denied' && (
              <div className="mb-2 border-b-2 border-tan pb-3 pt-1">
                <p className="mb-2.5 text-sm font-medium text-ink-soft">
                  Allow notifications in World App to receive prize alerts and reminders.
                </p>
                <button
                  onClick={handleEnableWorldNotifications}
                  disabled={requestingWorldNotifs}
                  className="key h-11 w-full bg-primary text-sm text-white"
                >
                  {requestingWorldNotifs ? 'Opening World App...' : 'Allow in World App'}
                </button>
              </div>
            )}
            {worldNotifMessage && (
              <p className="py-1.5 text-xs font-medium text-ink-soft">{worldNotifMessage}</p>
            )}
            <Toggle
              label="All notifications"
              isOn={notificationPrefs.notifications_enabled}
              disabled={savingPrefs}
              onToggle={() => toggleNotificationPref('notifications_enabled')}
            />
            <div className={`font-medium ${notificationPrefs.notifications_enabled ? '' : 'pointer-events-none opacity-50'}`}>
              {NOTIFICATION_TYPES.map(({ key, label }) => (
                <Toggle
                  key={key}
                  label={label}
                  isOn={notificationPrefs[key]}
                  disabled={savingPrefs}
                  onToggle={() => toggleNotificationPref(key)}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
