'use client';

import { useState, useEffect } from 'react';
import { useGameStore } from '@/store/gameStore';
import { useWallet } from '@/components/MiniKitProvider';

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

  return (
    <div className="flex flex-col min-h-full p-4 pb-24">
      {/* Profile Header */}
      <div className="text-center py-6">
        <div className="w-20 h-20 bg-primary/20 rounded-full flex items-center justify-center mx-auto mb-3">
          <span className="text-3xl">👤</span>
        </div>
        <h1 className="text-xl font-bold">@{displayUsername}</h1>
        {signInError && <p className="text-xs text-accent mt-2">{signInError}</p>}
      </div>

      {/* Streak Card */}
      <div className="bg-card border border-border rounded-2xl p-4 mb-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-muted">Current Streak</p>
            <p className="text-3xl font-bold streak-badge">
              🔥 {isLoadingStats ? '...' : (stats.currentStreak ?? currentStreak)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-sm text-muted">Best Streak</p>
            <p className="text-2xl font-bold">
              {isLoadingStats ? '...' : stats.longestStreak}
            </p>
          </div>
        </div>
        
        {(stats.hasStreakInsurance || hasStreakInsurance) && (
          <div className="mt-3 pt-3 border-t border-border">
            <div className="flex items-center gap-2 text-success">
              <span>🛡️</span>
              <span className="text-sm">Streak Insurance Active</span>
            </div>
            <p className="text-xs text-muted mt-1">
              If you lose tomorrow, you&apos;ll get 50% of your entry fee back
            </p>
          </div>
        )}
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div className="bg-card border border-border rounded-xl p-4">
          <p className="text-2xl font-bold">
            {isLoadingStats ? '...' : stats.totalGames}
          </p>
          <p className="text-xs text-muted">Games Played</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-4">
          <p className="text-2xl font-bold text-success">
            {isLoadingStats ? '...' : stats.totalWins}
          </p>
          <p className="text-xs text-muted">Wins</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-4">
          <p className="text-2xl font-bold">
            {isLoadingStats ? '...' : `${stats.winRate}%`}
          </p>
          <p className="text-xs text-muted">Win Rate</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-4">
          <p className="text-2xl font-bold text-primary">
            {isLoadingStats ? '...' : `$${stats.totalEarnings.toFixed(2)}`}
          </p>
          <p className="text-xs text-muted">Total Earnings</p>
        </div>
      </div>

      {/* Leaderboard Position */}
      <div className="bg-card border border-border rounded-2xl p-4 mb-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-muted">Global Rank</p>
            <p className="text-2xl font-bold">
              {isLoadingStats ? '...' : (stats.rank ? `#${stats.rank}` : 'Unranked')}
            </p>
          </div>
          <div className="text-4xl">🏆</div>
        </div>
      </div>

      {/* Badges */}
      <div className="bg-card border border-border rounded-2xl p-4 mb-4">
        <h3 className="font-bold mb-3">Badges</h3>
        <div className="flex flex-wrap gap-2">
          {(stats.currentStreak ?? currentStreak) >= 7 && (
            <div className="bg-primary/20 border border-primary/50 rounded-lg px-3 py-1 text-sm">
              🔥 7-Day Streak
            </div>
          )}
          {stats.totalWins >= 10 && (
            <div className="bg-success/10 border border-success/30 rounded-lg px-3 py-1 text-sm">
              🏆 10 Wins
            </div>
          )}
          {stats.winRate >= 50 && (
            <div className="bg-primary/10 border border-primary/30 rounded-lg px-3 py-1 text-sm">
              📈 50%+ Win Rate
            </div>
          )}
        </div>
      </div>

      {/* Notification Settings */}
      <div className="bg-card border border-border rounded-2xl p-4">
        <button
          onClick={() => setShowNotificationSettings(!showNotificationSettings)}
          className="w-full flex items-center justify-between"
        >
          <div className="flex items-center gap-3">
            <span className="text-2xl">🔔</span>
            <div className="text-left">
              <h3 className="font-bold">Notifications</h3>
              <p className="text-xs text-muted">
                {notificationPrefs.notifications_enabled ? 'Enabled' : 'Disabled'}
              </p>
            </div>
          </div>
          <svg 
            className={`w-5 h-5 text-muted transition-transform ${showNotificationSettings ? 'rotate-180' : ''}`} 
            fill="none" 
            stroke="currentColor" 
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {showNotificationSettings && (
          <div className="mt-4 pt-4 border-t border-border space-y-4">
            {/* Master Toggle */}
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">All Notifications</p>
                <p className="text-xs text-muted">Master toggle</p>
              </div>
              <button
                onClick={() => toggleNotificationPref('notifications_enabled')}
                disabled={savingPrefs}
                className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                  notificationPrefs.notifications_enabled 
                    ? 'bg-primary' 
                    : 'bg-gray-300'
                }`}
              >
                <span 
                  className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200 ${
                    notificationPrefs.notifications_enabled ? 'translate-x-5' : 'translate-x-0'
                  }`} 
                />
              </button>
            </div>

            {/* Category Toggles */}
            <div className={`space-y-4 ${!notificationPrefs.notifications_enabled ? 'opacity-50 pointer-events-none' : ''}`}>
              {/* Streak Risk */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span>🔥</span>
                  <p className="text-sm">Streak reminders</p>
                </div>
                <button
                  onClick={() => toggleNotificationPref('notify_streak_risk')}
                  disabled={savingPrefs}
                  className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                    notificationPrefs.notify_streak_risk 
                      ? 'bg-primary' 
                      : 'bg-gray-300'
                  }`}
                >
                  <span 
                    className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200 ${
                      notificationPrefs.notify_streak_risk ? 'translate-x-5' : 'translate-x-0'
                    }`} 
                  />
                </button>
              </div>

              {/* Achievements */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span>🏆</span>
                  <p className="text-sm">Achievements</p>
                </div>
                <button
                  onClick={() => toggleNotificationPref('notify_achievements')}
                  disabled={savingPrefs}
                  className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                    notificationPrefs.notify_achievements 
                      ? 'bg-primary' 
                      : 'bg-gray-300'
                  }`}
                >
                  <span 
                    className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200 ${
                      notificationPrefs.notify_achievements ? 'translate-x-5' : 'translate-x-0'
                    }`} 
                  />
                </button>
              </div>

              {/* Reminders */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span>⏰</span>
                  <p className="text-sm">Daily reminders</p>
                </div>
                <button
                  onClick={() => toggleNotificationPref('notify_reminders')}
                  disabled={savingPrefs}
                  className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                    notificationPrefs.notify_reminders 
                      ? 'bg-primary' 
                      : 'bg-gray-300'
                  }`}
                >
                  <span 
                    className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200 ${
                      notificationPrefs.notify_reminders ? 'translate-x-5' : 'translate-x-0'
                    }`} 
                  />
                </button>
              </div>

              {/* Results */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span>💰</span>
                  <p className="text-sm">Results & prizes</p>
                </div>
                <button
                  onClick={() => toggleNotificationPref('notify_results')}
                  disabled={savingPrefs}
                  className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                    notificationPrefs.notify_results 
                      ? 'bg-primary' 
                      : 'bg-gray-300'
                  }`}
                >
                  <span 
                    className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200 ${
                      notificationPrefs.notify_results ? 'translate-x-5' : 'translate-x-0'
                    }`} 
                  />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
