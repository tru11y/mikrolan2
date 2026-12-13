/**
 * Suppression d'un routeur par son tenant — DB PostgreSQL réelle (testcontainers).
 * Les contraintes FK RESTRICT ne se voient pas avec un Prisma mocké : ces cas
 * renvoyaient 500 en prod (PDF archivé, session ouverte sur un autre routeur).
 */
import request from 'supertest';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createTestApp } from '../helpers/app.helper';
import { signupUser } from '../helpers/auth.helper';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('DELETE /routers/:id (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function seedRouterWithVoucher(tenantId: string) {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const router = await prisma.router.create({ data: { tenantId, identity: `del-${tag}` } });
    const plan = await prisma.plan.create({
      data: {
        tenantId,
        routerId: router.id,
        name: '1 heure',
        slug: `1h-${tag}`,
        durationMinutes: 60,
        priceXof: 100,
        sharedUsers: 1,
      },
    });
    const batch = await prisma.voucherBatch.create({
      data: { tenantId, routerId: router.id, planId: plan.id, quantity: 1 },
    });
    const voucher = await prisma.voucher.create({
      data: {
        tenantId,
        routerId: router.id,
        planId: plan.id,
        batchId: batch.id,
        code: `c-${tag}`,
        password: 'p',
      },
    });
    return { router, batch, voucher };
  }

  it('routeur avec PDF de tickets archivé : supprimé, ligne et fichier du coffre purgés', async () => {
    const u = await signupUser(app);
    const { tenantId } = await prisma.user.findUniqueOrThrow({ where: { email: u.email.toLowerCase() } });
    const { router, batch } = await seedRouterWithVoucher(tenantId);

    const storagePath = join('private-uploads', 'ticket-vault', tenantId, `${batch.id}.pdf`);
    const absPath = join(process.cwd(), storagePath);
    await fs.mkdir(join(process.cwd(), 'private-uploads', 'ticket-vault', tenantId), { recursive: true });
    await fs.writeFile(absPath, '%PDF-1.4');
    await prisma.ticketVault.create({
      data: { tenantId, batchId: batch.id, fileName: 'lot.pdf', storagePath, sizeByte: 8 },
    });

    await request(app.getHttpServer()).delete(`/api/routers/${router.id}`).set(bearer(u.accessToken)).expect(200);

    expect(await prisma.router.findUnique({ where: { id: router.id } })).toBeNull();
    expect(await prisma.ticketVault.count({ where: { batchId: batch.id } })).toBe(0);
    expect(await prisma.voucherBatch.findUnique({ where: { id: batch.id } })).toBeNull();
    await expect(fs.access(absPath)).rejects.toThrow();
  });

  it('ticket du routeur utilisé sur un autre routeur du lien : supprimé, l’autre routeur intact', async () => {
    const u = await signupUser(app);
    const { tenantId } = await prisma.user.findUniqueOrThrow({ where: { email: u.email.toLowerCase() } });
    const a = await seedRouterWithVoucher(tenantId);
    const b = await seedRouterWithVoucher(tenantId);
    // Ticket émis par A, session ouverte sur B (lien multi-routeurs).
    await prisma.session.create({
      data: { tenantId, voucherId: a.voucher.id, routerId: b.router.id, acctSessionId: 'acct-roaming' },
    });
    const ownSession = await prisma.session.create({
      data: { tenantId, voucherId: b.voucher.id, routerId: b.router.id, acctSessionId: 'acct-own' },
    });

    await request(app.getHttpServer()).delete(`/api/routers/${a.router.id}`).set(bearer(u.accessToken)).expect(200);

    expect(await prisma.router.findUnique({ where: { id: a.router.id } })).toBeNull();
    expect(await prisma.voucher.findUnique({ where: { id: a.voucher.id } })).toBeNull();
    expect(await prisma.session.count({ where: { voucherId: a.voucher.id } })).toBe(0);
    // Le routeur B, son ticket et sa propre session ne sont pas touchés.
    expect(await prisma.router.findUnique({ where: { id: b.router.id } })).not.toBeNull();
    expect(await prisma.voucher.findUnique({ where: { id: b.voucher.id } })).not.toBeNull();
    expect(await prisma.session.findUnique({ where: { id: ownSession.id } })).not.toBeNull();
  });

  it('routeur d’un autre tenant : 404, rien n’est supprimé', async () => {
    const owner = await signupUser(app);
    const intruder = await signupUser(app);
    const { tenantId } = await prisma.user.findUniqueOrThrow({ where: { email: owner.email.toLowerCase() } });
    const { router } = await seedRouterWithVoucher(tenantId);

    await request(app.getHttpServer()).delete(`/api/routers/${router.id}`).set(bearer(intruder.accessToken)).expect(404);

    expect(await prisma.router.findUnique({ where: { id: router.id } })).not.toBeNull();
  });
});
