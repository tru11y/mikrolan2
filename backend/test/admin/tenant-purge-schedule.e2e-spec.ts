/**
 * Suppression planifiée (grace period) et purge définitive des tenants par le
 * back-office SUPER_ADMIN. DB PostgreSQL réelle (testcontainers), injection
 * Nest réelle. Le cron de purge est invoqué directement (pas d'attente horaire).
 */
import request from 'supertest';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TenantStatus, ManagementMode, RemotePeerStatus } from '@prisma/client';
import { createTestApp } from '../helpers/app.helper';
import { signupUser, promoteToSuperAdmin } from '../helpers/auth.helper';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PurgeScheduleCron } from '../../src/modules/admin/purge-schedule.cron';

describe('Tenant purge schedule (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let cron: PurgeScheduleCron;
  let adminToken: string;
  let adminTenantId: string;

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  /** Crée un tenant jetable (victime) via signup et renvoie son id. */
  const createVictimTenant = async (): Promise<string> => {
    const u = await signupUser(app);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: u.email.toLowerCase() } });
    return user.tenantId;
  };

  beforeAll(async () => {
    process.env.TENANT_EXPORT_DIR = await mkdtemp(join(tmpdir(), 'mikrolan-exports-'));
    app = await createTestApp();
    prisma = app.get(PrismaService);
    cron = app.get(PurgeScheduleCron);

    const adminUser = await signupUser(app);
    const promoted = await promoteToSuperAdmin(app, adminUser.email.toLowerCase(), adminUser.password);
    adminToken = promoted.accessToken;
    adminTenantId = (
      await prisma.user.findUniqueOrThrow({ where: { email: adminUser.email.toLowerCase() } })
    ).tenantId;
  });

  afterAll(async () => {
    await app.close();
  });

  it('schedule-purge J+X : tenant SUSPENDED + purgeScheduledAt fixé', async () => {
    const tenantId = await createVictimTenant();

    const res = await request(app.getHttpServer())
      .post(`/api/admin/tenants/${tenantId}/schedule-purge`)
      .set(bearer(adminToken))
      .send({ days: 7 })
      .expect(200);

    expect(res.body.data).toMatchObject({ id: tenantId, status: TenantStatus.SUSPENDED });
    expect(res.body.data.purgeScheduledAt).not.toBeNull();

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.status).toBe(TenantStatus.SUSPENDED);
    expect(tenant.purgeScheduledAt).toBeInstanceOf(Date);
    expect(tenant.purgeScheduledByTenantId).toBe(adminTenantId);
  });

  it('cancel-schedule : tenant ACTIVE + champs de purge remis à null (réintégration)', async () => {
    const tenantId = await createVictimTenant();

    await request(app.getHttpServer())
      .post(`/api/admin/tenants/${tenantId}/schedule-purge`)
      .set(bearer(adminToken))
      .send({ days: 30 })
      .expect(200);

    const res = await request(app.getHttpServer())
      .delete(`/api/admin/tenants/${tenantId}/schedule-purge`)
      .set(bearer(adminToken))
      .expect(200);

    expect(res.body.data).toMatchObject({ id: tenantId, status: TenantStatus.ACTIVE });

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.status).toBe(TenantStatus.ACTIVE);
    expect(tenant.purgeScheduledAt).toBeNull();
    expect(tenant.purgeScheduledByTenantId).toBeNull();
  });

  it('cancel-schedule sans purge planifiée : 409 NO_SCHEDULED_PURGE', async () => {
    const tenantId = await createVictimTenant();

    const res = await request(app.getHttpServer())
      .delete(`/api/admin/tenants/${tenantId}/schedule-purge`)
      .set(bearer(adminToken))
      .expect(409);

    expect(JSON.stringify(res.body)).toContain('NO_SCHEDULED_PURGE');

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.status).toBe(TenantStatus.ACTIVE);
  });

  it('échéance atteinte : le cron purge le tenant (peer + session tunnel inclus, régression #220) et écrit un export', async () => {
    const tenantId = await createVictimTenant();

    // Garde-fou #220 : la purge doit supprimer RemoteTunnelSession (FK RESTRICT
    // vers RemotePeer) AVANT RemotePeer, sinon la purge échoue dès qu'un tenant
    // a une session tunnel. On seed donc un peer + une session rattachée.
    const suffix = Date.now() % 100000;
    const router = await prisma.router.create({
      data: { tenantId, identity: `purge-router-${suffix}`, mode: ManagementMode.LOCAL },
    });
    const peer = await prisma.remotePeer.create({
      data: {
        routerId: router.id,
        tenantId,
        wgPublicKey: `pk-purge-${suffix}`,
        wgIp: `10.94.${suffix % 255}.2`,
        allocatedPort: 35000 + (suffix % 1000),
        serverPublicKey: 'srv',
        endpoint: 'vps:51820',
        status: RemotePeerStatus.ACTIVE,
      },
    });
    const session = await prisma.remoteTunnelSession.create({
      data: {
        tenantId,
        routerId: router.id,
        peerId: peer.id,
        userId: `user-${suffix}`,
        ticketHash: `hash-purge-${suffix}`,
        sourceIp: '203.0.113.1',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await request(app.getHttpServer())
      .post(`/api/admin/tenants/${tenantId}/schedule-purge`)
      .set(bearer(adminToken))
      .send({ days: 5 })
      .expect(200);

    // Force l'échéance dans le passé pour que le cron la considère due.
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { purgeScheduledAt: new Date(Date.now() - 1000) },
    });

    await cron.runScheduledPurges();

    expect(await prisma.tenant.findUnique({ where: { id: tenantId } })).toBeNull();
    expect(await prisma.remotePeer.findUnique({ where: { id: peer.id } })).toBeNull();
    expect(
      await prisma.remoteTunnelSession.findUnique({ where: { id: session.id } }),
    ).toBeNull();

    const exportDir = process.env.TENANT_EXPORT_DIR as string;
    const files = await readdir(exportDir);
    expect(files.some((f) => f.startsWith(`tenant-${tenantId}-`))).toBe(true);
  });

  it('double DELETE /admin/tenants/:id : 2e appel 409 TENANT_DELETED (idempotence)', async () => {
    const tenantId = await createVictimTenant();

    const first = await request(app.getHttpServer())
      .delete(`/api/admin/tenants/${tenantId}`)
      .set(bearer(adminToken))
      .expect(200);
    expect(first.body.data).toMatchObject({ purged: true });
    expect(await prisma.tenant.findUnique({ where: { id: tenantId } })).toBeNull();

    const second = await request(app.getHttpServer())
      .delete(`/api/admin/tenants/${tenantId}`)
      .set(bearer(adminToken))
      .expect(409);
    expect(JSON.stringify(second.body)).toContain('TENANT_DELETED');
  });

  it('schedule-purge de son propre tenant : 403 ADMIN_SELF_DELETE', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/admin/tenants/${adminTenantId}/schedule-purge`)
      .set(bearer(adminToken))
      .send({ days: 10 })
      .expect(403);

    expect(JSON.stringify(res.body)).toContain('ADMIN_SELF_DELETE');

    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: adminTenantId } });
    expect(tenant.status).not.toBe(TenantStatus.SUSPENDED);
    expect(tenant.purgeScheduledAt).toBeNull();
  });
});
