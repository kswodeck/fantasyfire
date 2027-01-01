import { describe, it, expect } from 'vitest';
import { normalizeInjuryStatus, sameOnBoards, type BoardInjury } from './injuries';

describe('normalizeInjuryStatus', () => {
  it('maps IL / suspension / paternity to out', () => {
    for (const s of ['60-Day-IL', '15-Day-IL', '10-Day-IL', '7-Day IL', 'Out', 'suspension', 'paternity', 'developmental list']) {
      expect(normalizeInjuryStatus(s)).toBe('out');
    }
  });
  it('maps the game-time-decision tiers', () => {
    expect(normalizeInjuryStatus('Doubtful')).toBe('doubtful');
    expect(normalizeInjuryStatus('Questionable')).toBe('questionable');
    expect(normalizeInjuryStatus('Day-To-Day')).toBe('day-to-day');
  });
});

describe('sameOnBoards', () => {
  const hurt = (playerId: number, over: Partial<BoardInjury> = {}): BoardInjury => ({
    playerId,
    status: 'questionable',
    fantasyStatus: 'GTD',
    detail: 'Right Ankle Sprain',
    returnDate: new Date('2027-01-03T00:00:00Z'),
    ...over,
  });

  it('ignores order, and the columns only a player page shows', () => {
    const withNews = [hurt(2), { ...hurt(1), comment: 'Practiced Friday.' }];
    expect(sameOnBoards([hurt(1), hurt(2)], withNews)).toBe(true);
  });

  it('sees a status change, a new injury and a recovery', () => {
    expect(sameOnBoards([hurt(1)], [hurt(1, { status: 'out' })])).toBe(false);
    expect(sameOnBoards([hurt(1)], [hurt(1), hurt(2)])).toBe(false);
    expect(sameOnBoards([hurt(1)], [])).toBe(false);
  });
});
