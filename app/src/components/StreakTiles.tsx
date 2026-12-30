import { CheckIcon, ShieldIcon } from './Icons';

const INSURANCE_STREAK = 7;

function getStreakMessage(streak: number, isInsured: boolean): string {
  if (isInsured) return 'Streak insurance is on: lose and get 50% back';
  if (streak >= INSURANCE_STREAK) return 'Keep playing daily to earn streak insurance again';
  if (streak === 0) return `Play ${INSURANCE_STREAK} days in a row for streak insurance`;
  const daysLeft = INSURANCE_STREAK - streak;
  return `${daysLeft} more ${daysLeft === 1 ? 'day' : 'days'} to streak insurance`;
}

export function StreakTiles({ streak, isInsured }: { streak: number; isInsured: boolean }) {
  // A long streak without insurance has already used it, so its days no longer count towards the next one
  const daysCounted = streak >= INSURANCE_STREAK && !isInsured ? 0 : streak;

  return (
    <div>
      <div className="flex gap-1.5" aria-hidden="true">
        {Array.from({ length: INSURANCE_STREAK }, (_, i) => {
          const day = i + 1;
          const isInsuranceDay = day === INSURANCE_STREAK;
          const isReached = isInsuranceDay ? isInsured : daysCounted >= day;
          const color = !isReached ? 'bg-tile' : isInsuranceDay ? 'bg-money' : 'bg-amber';
          return (
            <div
              key={day}
              className={`flex h-9 flex-1 items-center justify-center rounded-[9px] border-3 border-ink text-[15px] font-bold text-ink ${color}`}
            >
              {isInsuranceDay ? <ShieldIcon size={20} /> : isReached ? <CheckIcon size={18} /> : day}
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-center text-sm font-medium text-ink-soft">{getStreakMessage(streak, isInsured)}</p>
    </div>
  );
}
