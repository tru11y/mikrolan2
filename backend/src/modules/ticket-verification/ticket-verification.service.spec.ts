import { AuditAction, EventOutcome, RouterLinkAuthMode, VoucherStatus } from '@prisma/client';
import {
  NOT_FOUND_RESPONSE,
  TicketVerificationService,
  UNAVAILABLE_RESPONSE,
} from './ticket-verification.service';
import type { TicketVerifierScope } from '../../common/guards/ticket-verifier-scope.guard';

const SCOPE: TicketVerifierScope = {
  userId: 'U-VER',
  tenantId: 'T-A',
  routerId: 'R-A1',
  linkId: null,
};

type VoucherRow = {
  id: string;
  tenantId: string;
  routerId: string;
  linkId: string | null;
  code: string;
  status: VoucherStatus;
  mikrotikId: string | null;
  radiusDistributable: boolean;
  expiresAt: Date | null;
  usedAt: Date | null;
  plan: { name: string; durationMinutes: number };
  link: { authMode: RouterLinkAuthMode } | null;
};

// Reproduit le filtre Prisma: tenant + code (insensible casse) + OR(routeur
// assigné, voucher distribuable du lien RADIUS).
type OrClause =
  | { routerId: string }
  | { linkId: string; radiusDistributable: true };

function makeDb(rows: VoucherRow[]) {
  return {
    voucher: {
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const code = (where as { code: { equals: string } }).code.equals.toLowerCase();
        const tenantId = where['tenantId'] as string;
        const or = where['OR'] as OrClause[];
        const matchesOr = (r: VoucherRow) =>
          or.some((c) =>
            'routerId' in c
              ? r.routerId === c.routerId
              : r.linkId === c.linkId && r.radiusDistributable === true,
          );
        const found = rows.find(
          (r) =>
            r.tenantId === tenantId &&
            r.code.toLowerCase() === code &&
            matchesOr(r),
        );
        return found
          ? {
              id: found.id,
              status: found.status,
              mikrotikId: found.mikrotikId,
              radiusDistributable: found.radiusDistributable,
              expiresAt: found.expiresAt,
              usedAt: found.usedAt,
              plan: found.plan,
              link: found.link,
            }
          : null;
      }),
    },
  };
}

function makeEvents() {
  return {
    emit: jest.fn(async () => undefined),
    failure: jest.fn(async () => undefined),
  };
}

function voucher(partial: Partial<VoucherRow>): VoucherRow {
  return {
    id: 'V1',
    tenantId: 'T-A',
    routerId: 'R-A1',
    linkId: null,
    code: 'ABC123',
    status: VoucherStatus.GENERATED,
    mikrotikId: 'mk-1',
    radiusDistributable: false,
    expiresAt: null,
    usedAt: null,
    plan: { name: '1H', durationMinutes: 60 },
    link: null,
    ...partial,
  };
}

describe('TicketVerificationService', () => {
  it('VALID: provisioned, GENERATED, in scope', async () => {
    const db = makeDb([voucher({})]);
    const events = makeEvents();
    const svc = new TicketVerificationService(db as never, events as never);
    const res = await svc.verify(SCOPE, 'ABC123');
    expect(res.status).toBe('VALID');
    expect(res.recommendedAction).toBe('ALLOW_CUSTOMER');
    expect(res.ticket).toEqual(
      expect.objectContaining({ planName: '1H', durationMinutes: 60 }),
    );
  });

  it('ALREADY_USED: USED status', async () => {
    const db = makeDb([voucher({ status: VoucherStatus.USED })]);
    const svc = new TicketVerificationService(db as never, makeEvents() as never);
    const res = await svc.verify(SCOPE, 'ABC123');
    expect(res.status).toBe('ALREADY_USED');
    expect(res.recommendedAction).toBe('DO_NOT_REPLACE');
  });

  it('ALREADY_USED: ACTIVE + duration not yet elapsed → IN_USE mapped as ALREADY_USED', async () => {
    const past = new Date(Date.now() - 10 * 60 * 1000);
    const db = makeDb([
      voucher({ status: VoucherStatus.ACTIVE, usedAt: past }),
    ]);
    const svc = new TicketVerificationService(db as never, makeEvents() as never);
    const res = await svc.verify(SCOPE, 'ABC123');
    expect(res.status).toBe('ALREADY_USED');
  });

  it('EXPIRED: stored status → recommendedAction SELL_NEW_TICKET', async () => {
    const db = makeDb([voucher({ status: VoucherStatus.EXPIRED })]);
    const svc = new TicketVerificationService(db as never, makeEvents() as never);
    const res = await svc.verify(SCOPE, 'ABC123');
    expect(res.status).toBe('EXPIRED');
    expect(res.recommendedAction).toBe('SELL_NEW_TICKET');
  });

  it('EXPIRED: ACTIVE but duration elapsed', async () => {
    const long = new Date(Date.now() - 10 * 60 * 60 * 1000); // 10h ago
    const db = makeDb([
      voucher({ status: VoucherStatus.ACTIVE, usedAt: long }),
    ]);
    const svc = new TicketVerificationService(db as never, makeEvents() as never);
    const res = await svc.verify(SCOPE, 'ABC123');
    expect(res.status).toBe('EXPIRED');
  });

  describe('REVOKED is hidden as NOT_FOUND (product decision)', () => {
    const CANONICAL = {
      status: 'NOT_FOUND',
      message: 'Ticket inexistant',
      recommendedAction: 'CHECK_ENTERED_CODE',
    };

    it('REVOKED in scope → canonical NOT_FOUND', async () => {
      const db = makeDb([voucher({ id: 'V-REV', status: VoucherStatus.REVOKED })]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(res).toEqual(CANONICAL);
      expect(res).toBe(NOT_FOUND_RESPONSE);
    });

    it('REVOKED never exposes BLOCKED / Ticket bloqué / CONTACT_MANAGER / REVOKED / ids', async () => {
      const db = makeDb([voucher({ id: 'V-REV', status: VoucherStatus.REVOKED, mikrotikId: 'mk-secret' })]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const flat = JSON.stringify(await svc.verify(SCOPE, 'ABC123'));
      for (const bad of ['BLOCKED', 'bloqué', 'CONTACT_MANAGER', 'REVOKED', 'V-REV', 'mk-secret', 'R-A1', 'T-A', 'ticket']) {
        expect(flat).not.toContain(bad);
      }
      expect(Object.keys(JSON.parse(flat)).sort()).toEqual(['message', 'recommendedAction', 'status']);
    });

    it('four public responses are strictly identical: REVOKED, nowhere, other router, other tenant', async () => {
      const make = (rows: Parameters<typeof makeDb>[0]) =>
        new TicketVerificationService(makeDb(rows) as never, makeEvents() as never);
      const results = await Promise.all([
        make([voucher({ status: VoucherStatus.REVOKED })]).verify(SCOPE, 'ABC123'),
        make([]).verify(SCOPE, 'ABC123'),
        make([voucher({ routerId: 'R-A2' })]).verify(SCOPE, 'ABC123'),
        make([voucher({ tenantId: 'T-B', routerId: 'R-B1' })]).verify(SCOPE, 'ABC123'),
      ]);
      const serialized = results.map((r) => JSON.stringify(r));
      expect(new Set(serialized).size).toBe(1);
      expect(serialized[0]).toBe(JSON.stringify(CANONICAL));
    });

    it('internal audit keeps REVOKED (not exposed): result NOT_FOUND + internalState REVOKED, no raw code', async () => {
      const events = makeEvents();
      const svc = new TicketVerificationService(
        makeDb([voucher({ id: 'V-REV', status: VoucherStatus.REVOKED })]) as never,
        events as never,
      );
      await svc.verify(SCOPE, 'ABC123');
      const call = (events.emit as jest.Mock).mock.calls[0]![0] as {
        entityId?: string;
        metadata: Record<string, unknown>;
      };
      expect(call.metadata['result']).toBe('NOT_FOUND');
      expect(call.metadata['internalState']).toBe('REVOKED');
      expect(call.entityId).toBe('V-REV');
      expect(JSON.stringify(call.metadata)).not.toContain('ABC123');
    });

    it('non-revoked results carry no internalState in the audit', async () => {
      const events = makeEvents();
      const svc = new TicketVerificationService(makeDb([voucher({})]) as never, events as never);
      await svc.verify(SCOPE, 'ABC123');
      const call = (events.emit as jest.Mock).mock.calls[0]![0] as { metadata: Record<string, unknown> };
      expect(call.metadata['internalState']).toBeUndefined();
    });
  });

  it('TEMPORARILY_UNAVAILABLE: not provisioned (mikrotikId empty)', async () => {
    const db = makeDb([voucher({ mikrotikId: null })]);
    const svc = new TicketVerificationService(db as never, makeEvents() as never);
    const res = await svc.verify(SCOPE, 'ABC123');
    expect(res).toEqual(UNAVAILABLE_RESPONSE);
  });

  describe('RADIUS mode provisioning', () => {
    const RADIUS = { authMode: RouterLinkAuthMode.RADIUS };

    it('RADIUS distribuable (radiusDistributable=true, mikrotikId null) → VALID, pas UNAVAILABLE', async () => {
      const db = makeDb([
        voucher({ mikrotikId: null, radiusDistributable: true, link: RADIUS }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(res.status).toBe('VALID');
      expect(res.recommendedAction).toBe('ALLOW_CUSTOMER');
    });

    it('RADIUS lien non prêt (radiusDistributable=false) → TEMPORARILY_UNAVAILABLE', async () => {
      const db = makeDb([
        voucher({ mikrotikId: null, radiusDistributable: false, link: RADIUS }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(res).toEqual(UNAVAILABLE_RESPONSE);
    });

    it('RADIUS : mikrotikId présent mais non distribuable → UNAVAILABLE (mikrotikId ignoré en RADIUS)', async () => {
      const db = makeDb([
        voucher({ mikrotikId: 'mk-x', radiusDistributable: false, link: RADIUS }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(res).toEqual(UNAVAILABLE_RESPONSE);
    });

    it('DIRECT inchangé : provisionné via mikrotikId → VALID (régression)', async () => {
      const db = makeDb([
        voucher({ mikrotikId: 'mk-1', radiusDistributable: false, link: { authMode: RouterLinkAuthMode.DIRECT } }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(res.status).toBe('VALID');
    });
  });

  describe('Quota partagé : vérification inter-routeurs sur un lien RADIUS', () => {
    const RADIUS = { authMode: RouterLinkAuthMode.RADIUS };
    // Vendeur affecté au routeur R-A2, membre du lien L-1.
    const SCOPE_B: TicketVerifierScope = {
      userId: 'U-VER',
      tenantId: 'T-A',
      routerId: 'R-A2',
      linkId: 'L-1',
    };

    it('voucher émis sur R-A1 est VALIDE depuis R-A2 (même lien, distribuable)', async () => {
      const db = makeDb([
        voucher({
          routerId: 'R-A1',
          linkId: 'L-1',
          mikrotikId: null,
          radiusDistributable: true,
          link: RADIUS,
        }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE_B, 'ABC123');
      expect(res.status).toBe('VALID');
    });

    it('voucher non distribuable du lien → non trouvé via le lien (pas de fuite prématurée)', async () => {
      const db = makeDb([
        voucher({
          routerId: 'R-A1',
          linkId: 'L-1',
          mikrotikId: null,
          radiusDistributable: false,
          link: RADIUS,
        }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE_B, 'ABC123');
      expect(res).toEqual(NOT_FOUND_RESPONSE);
    });

    it("voucher d'un AUTRE lien reste NOT_FOUND (isolation inter-liens)", async () => {
      const db = makeDb([
        voucher({
          routerId: 'R-X',
          linkId: 'L-2',
          mikrotikId: null,
          radiusDistributable: true,
          link: RADIUS,
        }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE_B, 'ABC123');
      expect(res).toEqual(NOT_FOUND_RESPONSE);
    });

    it('la requête élargit au lien via OR quand scope.linkId est présent', async () => {
      const db = makeDb([
        voucher({ routerId: 'R-A1', linkId: 'L-1', mikrotikId: null, radiusDistributable: true, link: RADIUS }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      await svc.verify(SCOPE_B, 'ABC123');
      const whereArg = ((db.voucher.findFirst as jest.Mock).mock.calls[0]![0] as {
        where: Record<string, unknown>;
      }).where;
      expect(whereArg['OR']).toEqual([
        { routerId: 'R-A2' },
        { linkId: 'L-1', radiusDistributable: true },
      ]);
    });
  });

  describe('NOT_FOUND — identical response, no global fallback', () => {
    it('nowhere in DB', async () => {
      const db = makeDb([]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      await expect(svc.verify(SCOPE, 'XYZ999')).resolves.toEqual(
        NOT_FOUND_RESPONSE,
      );
    });

    it('exists on ANOTHER router of the SAME tenant', async () => {
      const db = makeDb([
        voucher({ id: 'V-OTHER', routerId: 'R-A2' }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(res).toEqual(NOT_FOUND_RESPONSE);
      // Exactly ONE DB query — no secondary global lookup.
      expect(db.voucher.findFirst).toHaveBeenCalledTimes(1);
      // And that lookup was tenant-scoped, router via the OR clause.
      const whereArg = ((db.voucher.findFirst as jest.Mock).mock.calls[0]![0] as {
        where: Record<string, unknown>;
      }).where;
      expect(whereArg['tenantId']).toBe('T-A');
      expect(whereArg['OR']).toEqual([{ routerId: 'R-A1' }]);
    });

    it('exists at ANOTHER tenant', async () => {
      const db = makeDb([
        voucher({ id: 'V-FOREIGN', tenantId: 'T-B', routerId: 'R-B1' }),
      ]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      await expect(svc.verify(SCOPE, 'ABC123')).resolves.toEqual(
        NOT_FOUND_RESPONSE,
      );
      expect(db.voucher.findFirst).toHaveBeenCalledTimes(1);
    });

    it('three NOT_FOUND cases return byte-identical response', async () => {
      const dbEmpty = makeDb([]);
      const dbForeignRouter = makeDb([voucher({ routerId: 'R-A2' })]);
      const dbForeignTenant = makeDb([voucher({ tenantId: 'T-B' })]);
      const svcs = [
        new TicketVerificationService(dbEmpty as never, makeEvents() as never),
        new TicketVerificationService(
          dbForeignRouter as never,
          makeEvents() as never,
        ),
        new TicketVerificationService(
          dbForeignTenant as never,
          makeEvents() as never,
        ),
      ];
      const results = await Promise.all(
        svcs.map((s) => s.verify(SCOPE, 'ABC123')),
      );
      // Deep equality + stable key ordering.
      const serialized = results.map((r) => JSON.stringify(r));
      expect(serialized[0]).toBe(serialized[1]);
      expect(serialized[1]).toBe(serialized[2]);
    });
  });

  describe('audit', () => {
    it('writes exactly one audit event per attempt with AuditAction.VERIFY', async () => {
      const db = makeDb([voucher({})]);
      const events = makeEvents();
      const svc = new TicketVerificationService(db as never, events as never);
      await svc.verify(SCOPE, 'ABC123');
      expect(events.emit).toHaveBeenCalledTimes(1);
      expect(events.failure).not.toHaveBeenCalled();
      const call = (events.emit as jest.Mock).mock.calls[0]![0];
      expect(call.action).toBe(AuditAction.VERIFY);
      expect(call.entityType).toBe('Voucher');
      expect(call.outcome).toBe(EventOutcome.SUCCESS);
    });

    it('audit metadata contains a code fingerprint, NOT the raw code', async () => {
      const db = makeDb([voucher({})]);
      const events = makeEvents();
      const svc = new TicketVerificationService(db as never, events as never);
      await svc.verify(SCOPE, 'ABC123');
      const meta = ((events.emit as jest.Mock).mock.calls[0]![0] as { metadata: Record<string, unknown> }).metadata;
      expect(meta['result']).toBe('VALID');
      expect(meta['source']).toBe('MANUAL');
      expect(meta['routerId']).toBe('R-A1');
      expect(typeof meta['codeFingerprint']).toBe('string');
      expect((meta['codeFingerprint'] as string).length).toBe(16);
      // No raw code anywhere
      expect(JSON.stringify(meta)).not.toContain('ABC123');
    });

    it('NOT_FOUND audit records NO entityId (never leaks foreign voucherId)', async () => {
      const db = makeDb([voucher({ id: 'V-FOREIGN', tenantId: 'T-B' })]);
      const events = makeEvents();
      const svc = new TicketVerificationService(db as never, events as never);
      await svc.verify(SCOPE, 'ABC123');
      const call = (events.emit as jest.Mock).mock.calls[0]![0];
      expect(call.entityId).toBeUndefined();
      expect((call.metadata as Record<string, unknown>)['result']).toBe('NOT_FOUND');
    });

    it('audit carries tenantId/userId from the server-side scope', async () => {
      const db = makeDb([voucher({})]);
      const events = makeEvents();
      const svc = new TicketVerificationService(db as never, events as never);
      await svc.verify(SCOPE, 'ABC123');
      const call = (events.emit as jest.Mock).mock.calls[0]![0];
      expect(call.tenantId).toBe('T-A');
      expect(call.userId).toBe('U-VER');
    });
  });

  describe('errors', () => {
    it('DB failure → TEMPORARILY_UNAVAILABLE (never NOT_FOUND), traced via failure()', async () => {
      const db = {
        voucher: {
          findFirst: jest.fn(async () => {
            throw new Error('P2010 relation does not exist');
          }),
        },
      };
      const events = makeEvents();
      const svc = new TicketVerificationService(db as never, events as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(res).toEqual(UNAVAILABLE_RESPONSE);
      expect(events.failure).toHaveBeenCalledTimes(1);
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('error details are not leaked to the public response', async () => {
      const db = {
        voucher: {
          findFirst: jest.fn(async () => {
            throw new Error('syntax error at or near "SELECT secret"');
          }),
        },
      };
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      expect(JSON.stringify(res)).not.toContain('syntax');
      expect(JSON.stringify(res)).not.toContain('secret');
    });
  });

  describe('response shape — no sensitive data', () => {
    it('response never exposes tenantId / routerId / voucherId / mikrotikId / password', async () => {
      const db = makeDb([voucher({})]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'ABC123');
      const flat = JSON.stringify(res);
      expect(flat).not.toContain('T-A');
      expect(flat).not.toContain('R-A1');
      expect(flat).not.toContain('V1');
      expect(flat).not.toContain('mk-1');
      expect(flat).not.toMatch(/password/i);
    });
  });

  describe('case / trim normalization aligned with existing verifier', () => {
    it('case-insensitive match for mixed-case historical codes', async () => {
      const db = makeDb([voucher({ code: 'AbC123' })]);
      const svc = new TicketVerificationService(db as never, makeEvents() as never);
      const res = await svc.verify(SCOPE, 'abc123');
      expect(res.status).toBe('VALID');
    });
  });
});
