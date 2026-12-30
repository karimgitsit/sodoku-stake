'use client';

import { useGameStore } from '@/store/gameStore';
import { BottomNav } from './BottomNav';
import { HomeScreen } from './screens/HomeScreen';
import { PuzzleScreen } from './screens/PuzzleScreen';
import { ResultsScreen } from './screens/ResultsScreen';
import { LeaderboardScreen } from './screens/LeaderboardScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { useWallet } from './MiniKitProvider';
import { useEffect } from 'react';

export function App() {
  const { currentScreen, gameStatus, puzzle, setScreen, setUserInfo } = useGameStore();
  const { user, username } = useWallet();

  // Support deep links from push notifications (e.g., /?screen=profile)
  useEffect(() => {
    const screen = new URLSearchParams(window.location.search).get('screen');
    if (screen === 'home' || screen === 'leaderboard' || screen === 'profile') {
      setScreen(screen);
    }
  }, [setScreen]);

  // Initialize user info from MiniKit when available
  useEffect(() => {
    // The username can arrive after the streak has loaded, so keep the streak
    const { currentStreak, hasStreakInsurance } = useGameStore.getState();
    setUserInfo({
      username: username || 'Player',
      walletAddress: user?.walletAddress || '',
      streak: currentStreak,
      insurance: hasStreakInsurance,
    });
  }, [setUserInfo, username, user]);

  const renderScreen = () => {
    switch (currentScreen) {
      case 'home':
        return <HomeScreen />;
      case 'puzzle':
        return <PuzzleScreen />;
      case 'results':
        return <ResultsScreen />;
      case 'leaderboard':
        return <LeaderboardScreen />;
      case 'profile':
        return <ProfileScreen />;
      default:
        return <HomeScreen />;
    }
  };

  const isInGame =
    currentScreen === 'puzzle' && puzzle !== null && gameStatus !== 'not_started' && gameStatus !== 'paying';

  return (
    <div className="mobile-frame">
      <div id="app-container" className="flex flex-col h-full bg-background">
        <main className="flex flex-1 flex-col overflow-y-auto overflow-x-hidden">
          {renderScreen()}
        </main>
        {!isInGame && <BottomNav />}
      </div>
    </div>
  );
}

