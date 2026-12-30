import { Logo } from './Icons';

export function ScreenHeader({ title }: { title: string }) {
  return (
    <header className="flex items-center gap-3">
      <Logo />
      <h1 className="min-w-0 truncate text-[25px] font-bold tracking-tight">{title}</h1>
    </header>
  );
}
