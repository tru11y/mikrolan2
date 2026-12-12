import { routerOsIdSchema } from './hotspot.schemas';

describe('routerOsIdSchema', () => {
  it.each(['*1', '*A', '*1F', '*0', '*deadBEEF'])(
    'accepte un identifiant RouterOS valide (%s)',
    (id) => {
      expect(routerOsIdSchema.safeParse(id).success).toBe(true);
    },
  );

  it('trim les espaces autour d’un identifiant valide', () => {
    const r = routerOsIdSchema.safeParse('  *1A  ');
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toBe('*1A');
  });

  it.each([
    '',
    '1',
    '*',
    '*G',
    '*1 ; /ip/hotspot/user/remove',
    '*1=disabled=yes',
    '*1\n=name=pwn',
    '/ip/hotspot/user/profile/remove',
    '* 1',
    '*-1',
  ])('rejette un identifiant malformé ou une injection (%j)', (id) => {
    expect(routerOsIdSchema.safeParse(id).success).toBe(false);
  });
});
