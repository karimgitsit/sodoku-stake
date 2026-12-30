'use client';

import { useState, useEffect, useCallback } from 'react';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useWallet } from '@/components/MiniKitProvider';

type LeaderboardTab = 'fastest' | 'weekly' | 'alltime' | 'streaks';

interface LeaderboardEntry {
  rank: number;
  username: string;
  value: string;
  subValue?: string;
}

interface LeaderboardData {
  title: string;
  metric: string;
  data: LeaderboardEntry[];
}

const TABS: { id: LeaderboardTab; label: string }[] = [
  { id: 'fastest', label: 'Today' },
  { id: 'weekly', label: 'Week' },
  { id: 'alltime', label: 'All time' },
  { id: 'streaks', label: 'Streaks' },
];

// Left to right: 2nd, 1st, 3rd
const PODIUM = [
  { index: 1, className: 'h-[84px] bg-tan' },
  { index: 0, className: 'h-[118px] bg-[#eab308]' },
  { index: 2, className: 'h-[62px] bg-[#e2a878]' },
];

export function LeaderboardScreen() {
  const { username } = useWallet();
  const [activeTab, setActiveTab] = useState<LeaderboardTab>('fastest');
  const [leaderboardData, setLeaderboardData] = useState<LeaderboardData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch leaderboard data from API
  const fetchLeaderboard = useCallback(async (type: LeaderboardTab) => {
    setIsLoading(true);
    setError(null);
    
    try {
      const response = await fetch(`/api/leaderboard?type=${type}&limit=50`);
      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error || 'Failed to fetch leaderboard');
      }
      
      setLeaderboardData({
        title: data.title,
        metric: data.metric,
        data: data.data,
      });
    } catch (err) {
      console.error('Failed to fetch leaderboard:', err);
      setError(err instanceof Error ? err.message : 'Failed to load leaderboard');
      setLeaderboardData(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Fetch data when tab changes
  useEffect(() => {
    fetchLeaderboard(activeTab);
  }, [activeTab, fetchLeaderboard]);

  const getEmptyMessage = (tab: LeaderboardTab): string => {
    switch (tab) {
      case 'fastest': return 'No one has solved today\'s puzzle yet. Be the first!';
      case 'weekly': return 'No winners this week yet. Start playing to appear here!';
      case 'alltime': return 'No players yet. Be the first to win!';
      case 'streaks': return 'No active streaks. Play daily to build your streak!';
    }
  };

  const entries = leaderboardData?.data ?? [];
  const isCurrentUser = (entry: LeaderboardEntry) => username !== null && entry.username === username;

  return (
    <div className="screen !justify-start">
      <ScreenHeader title="Ranks" />

      <div className="grid grid-cols-4 gap-1 rounded-2xl border-3 border-ink bg-tan p-[3px]">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            aria-pressed={activeTab === id}
            className={`h-11 rounded-[10px] text-sm font-bold transition-colors ${
              activeTab === id ? 'bg-primary text-white' : 'text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="m-auto h-9 w-9 animate-spin rounded-full border-4 border-tan border-t-ink" role="status" aria-label="Loading" />
      ) : error ? (
        <div className="m-auto text-center">
          <p role="alert" className="mb-4 text-sm text-accent">{error}</p>
          <button onClick={() => fetchLeaderboard(activeTab)} className="key h-12 bg-tile px-6 text-ink">
            Try again
          </button>
        </div>
      ) : entries.length === 0 ? (
        <p className="m-auto max-w-64 text-center text-ink-soft">{getEmptyMessage(activeTab)}</p>
      ) : (
        <>
          <div className="flex justify-between text-sm text-ink-soft">
            <span>{leaderboardData?.title}</span>
            <span>{leaderboardData?.metric}</span>
          </div>

          <div className="grid grid-cols-3 items-end gap-2 border-b-[6px] border-ink">
            {PODIUM.map(({ index, className }) => {
              const entry = entries[index];
              return entry ? (
                <div key={index} className="min-w-0 text-center">
                  <p className="truncate text-[15px] font-bold">@{entry.username}</p>
                  <p className="text-xl font-bold tracking-tight">{entry.value}</p>
                  {entry.subValue && <p className="text-xs text-ink-soft">{entry.subValue}</p>}
                  <div
                    className={`mt-2 rounded-t-[14px] border-3 border-b-0 border-ink pt-2 text-[34px] leading-none font-bold ${className} ${
                      isCurrentUser(entry) ? '!bg-primary text-white' : 'text-ink'
                    }`}
                  >
                    {entry.rank}
                  </div>
                </div>
              ) : (
                <div key={index} />
              );
            })}
          </div>

          <ol start={4} className="flex flex-col gap-[9px]">
            {entries.slice(3).map((entry) => (
              <li
                key={entry.rank}
                className={`flex min-h-14 items-center gap-3.5 rounded-[14px] border-3 border-ink px-4 py-1.5 font-bold ${
                  isCurrentUser(entry) ? 'bg-primary text-white' : 'bg-tile text-ink'
                }`}
              >
                <span className="min-w-5 text-lg">{entry.rank}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate">@{entry.username}</p>
                  {entry.subValue && <p className="text-xs font-medium">{entry.subValue}</p>}
                </div>
                <span className="text-lg">{entry.value}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
