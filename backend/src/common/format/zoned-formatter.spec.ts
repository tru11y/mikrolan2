import { localDayOfWeekAndHour } from '../../modules/analytics/period.util';
import { localDateKey } from '../../modules/analytics/forecast/forecast.series';

describe('formateurs de date des rapports (regression report-memory)', () => {
  it('ne crée pas un Intl.DateTimeFormat par ligne', () => {
    const create = jest.spyOn(Intl, 'DateTimeFormat');
    for (let i = 0; i < 1000; i += 1) {
      const at = new Date(Date.UTC(2026, 11, 1, 0, i));
      localDayOfWeekAndHour(at, 'Africa/Lagos');
      localDateKey(at, 'Africa/Lagos');
    }
    expect(create.mock.calls.length).toBeLessThanOrEqual(3);
    create.mockRestore();
  });

  it('garde le fuseau de chaque tenant', () => {
    const at = new Date('2026-12-31T23:30:00.000Z');
    expect(localDateKey(at, 'Africa/Abidjan')).toBe('2026-12-31');
    expect(localDateKey(at, 'Africa/Lagos')).toBe('2027-01-01');
    expect(localDayOfWeekAndHour(at, 'Africa/Abidjan')).toEqual({ dayOfWeek: 3, hour: 23 });
    expect(localDayOfWeekAndHour(at, 'Africa/Lagos')).toEqual({ dayOfWeek: 4, hour: 0 });
  });
});
