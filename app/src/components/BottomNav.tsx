'use client';

import { useGameStore } from '@/store/gameStore';
import { AppScreen } from '@/types';
import { HomeIcon, ProfileIcon, PuzzleIcon, RanksIcon } from './Icons';

const navItems: { id: AppScreen; label: string; Icon: typeof HomeIcon }[] = [
  { id: 'home', label: 'Home', Icon: HomeIcon },
  { id: 'puzzle', label: 'Play', Icon: PuzzleIcon },
  { id: 'leaderboard', label: 'Ranks', Icon: RanksIcon },
  { id: 'profile', label: 'Profile', Icon: ProfileIcon },
];

export function BottomNav() {
  const { currentScreen, setScreen } = useGameStore();
  const activeScreen = currentScreen === 'results' ? 'puzzle' : currentScreen;

  return (
    <nav className="bottom-nav">
      {navItems.map(({ id, label, Icon }) => (
        <button
          key={id}
          onClick={() => setScreen(id)}
          aria-current={activeScreen === id ? 'page' : undefined}
          className="nav-item"
        >
          <Icon />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
