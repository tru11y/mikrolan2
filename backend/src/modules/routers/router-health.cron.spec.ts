import { RouterHealthCron } from './router-health.cron';

describe('RouterHealthCron (backstop REMOTE, silencieux)', () => {
  function build(rows: Array<Record<string, unknown>>) {
    const update = jest.fn().mockResolvedValue({});
    const findMany = jest.fn().mockResolvedValue(rows);
    const prisma = { router: { findMany, update } };
    return { cron: new RouterHealthCron(prisma as never), update, findMany };
  }

  it('ne requête QUE les routeurs REMOTE (jamais LOCAL, pas de faux OFFLINE) (regression audit-p3 router-health)', async () => {
    const { cron, findMany } = build([]);
    await cron.checkRouterHealth();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { deletedAt: null, mode: 'REMOTE' } }),
    );
  });

  it('marque OFFLINE un REMOTE sans heartbeat récent, sans notification (regression audit-p3 router-health)', async () => {
    const old = new Date(Date.now() - 10 * 60 * 1000);
    const { cron, update } = build([
      { id: 'r1', identity: 'R1', health: 'ONLINE', lastHeartbeat: old, syncFailCount: 0 },
    ]);
    await cron.checkRouterHealth();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'r1' }, data: { health: 'OFFLINE' } }),
    );
  });

  it('ne réécrit rien quand la santé est déjà correcte', async () => {
    const fresh = new Date(Date.now() - 10 * 1000);
    const { cron, update } = build([
      { id: 'r1', identity: 'R1', health: 'ONLINE', lastHeartbeat: fresh, syncFailCount: 0 },
    ]);
    await cron.checkRouterHealth();
    expect(update).not.toHaveBeenCalled();
  });
});
