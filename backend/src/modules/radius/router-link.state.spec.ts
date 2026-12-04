import { RouterLinkAuthMode } from '@prisma/client';
import {
  IllegalRouterLinkTransitionError,
  RouterLinkMemberState,
  assertTransition,
  canTransition,
  routerLinkMemberState,
} from './router-link.state';

describe('routerLinkMemberState', () => {
  it('lien DIRECT → DIRECT quel que soit radiusReadyAt', () => {
    expect(routerLinkMemberState(RouterLinkAuthMode.DIRECT, null)).toBe(RouterLinkMemberState.DIRECT);
    expect(routerLinkMemberState(RouterLinkAuthMode.DIRECT, new Date())).toBe(
      RouterLinkMemberState.DIRECT,
    );
  });

  it('lien RADIUS sans radiusReadyAt → PENDING', () => {
    expect(routerLinkMemberState(RouterLinkAuthMode.RADIUS, null)).toBe(RouterLinkMemberState.PENDING);
    expect(routerLinkMemberState(RouterLinkAuthMode.RADIUS, undefined)).toBe(
      RouterLinkMemberState.PENDING,
    );
  });

  it('lien RADIUS avec radiusReadyAt → READY', () => {
    expect(routerLinkMemberState(RouterLinkAuthMode.RADIUS, new Date())).toBe(
      RouterLinkMemberState.READY,
    );
  });
});

describe('transitions', () => {
  const S = RouterLinkMemberState;

  const legal: Array<[RouterLinkMemberState, RouterLinkMemberState]> = [
    [S.DIRECT, S.DIRECT],
    [S.DIRECT, S.PENDING],
    [S.PENDING, S.PENDING],
    [S.PENDING, S.READY],
    [S.PENDING, S.DIRECT],
    [S.READY, S.READY],
    [S.READY, S.PENDING],
    [S.READY, S.DIRECT],
  ];

  const illegal: Array<[RouterLinkMemberState, RouterLinkMemberState]> = [[S.DIRECT, S.READY]];

  it.each(legal)('autorise %s → %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => assertTransition(from, to)).not.toThrow();
  });

  it.each(illegal)('rejette %s → %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(() => assertTransition(from, to)).toThrow(IllegalRouterLinkTransitionError);
  });

  it('couvre toutes les paires : exactement 8 légales / 1 illégale sur 9', () => {
    const all = Object.values(S);
    const pairs = all.flatMap((from) => all.map((to): [RouterLinkMemberState, RouterLinkMemberState] => [from, to]));
    expect(pairs.filter(([f, t]) => canTransition(f, t))).toHaveLength(legal.length);
    expect(pairs.filter(([f, t]) => !canTransition(f, t))).toHaveLength(illegal.length);
  });

  it("l'erreur illégale porte from/to", () => {
    expect(() => assertTransition(S.DIRECT, S.READY)).toThrow(/DIRECT → READY/);
    try {
      assertTransition(S.DIRECT, S.READY);
    } catch (err) {
      expect(err).toBeInstanceOf(IllegalRouterLinkTransitionError);
      expect((err as IllegalRouterLinkTransitionError).from).toBe(S.DIRECT);
      expect((err as IllegalRouterLinkTransitionError).to).toBe(S.READY);
    }
  });
});
