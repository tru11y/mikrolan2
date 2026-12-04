import { AlertService } from './alert.service';

describe('AlertService', () => {
  const ENV = { ...process.env };
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env = { ...ENV };
    delete process.env['ALERT_WEBHOOK_URL'];
    delete process.env['ALERT_COOLDOWN_MS'];
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    process.env = ENV;
  });

  it('no-op strict quand ALERT_WEBHOOK_URL absent (aucun fetch, retour false)', async () => {
    const svc = new AlertService();
    expect(svc.enabled).toBe(false);
    const sent = await svc.emit('k', 'title', 'body');
    expect(sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('émet un POST webhook quand configuré', async () => {
    process.env['ALERT_WEBHOOK_URL'] = 'https://hook.example/alert';
    const svc = new AlertService();
    const sent = await svc.emit('radius.sync-failed:l1:activate', 'RADIUS sync échoué', 'boom', {
      linkId: 'l1',
    });
    expect(sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://hook.example/alert');
    expect(init.method).toBe('POST');
    const payload = JSON.parse(init.body);
    expect(payload).toMatchObject({
      key: 'radius.sync-failed:l1:activate',
      title: 'RADIUS sync échoué',
      body: 'boom',
      context: { linkId: 'l1' },
    });
    expect(typeof payload.timestamp).toBe('string');
  });

  it('respecte le cooldown par clé (une seule émission dans la fenêtre)', async () => {
    process.env['ALERT_WEBHOOK_URL'] = 'https://hook.example/alert';
    process.env['ALERT_COOLDOWN_MS'] = '60000';
    const svc = new AlertService();

    expect(await svc.emit('same', 't', 'b')).toBe(true);
    expect(await svc.emit('same', 't', 'b')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Une clé différente n'est pas affectée par le cooldown d'une autre.
    expect(await svc.emit('other', 't', 'b')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ré-émet après expiration du cooldown', async () => {
    process.env['ALERT_WEBHOOK_URL'] = 'https://hook.example/alert';
    process.env['ALERT_COOLDOWN_MS'] = '1000';
    const nowSpy = jest.spyOn(Date, 'now');
    nowSpy.mockReturnValue(10_000);
    const svc = new AlertService();

    expect(await svc.emit('k', 't', 'b')).toBe(true);
    nowSpy.mockReturnValue(10_500); // < cooldown
    expect(await svc.emit('k', 't', 'b')).toBe(false);
    nowSpy.mockReturnValue(11_500); // > cooldown
    expect(await svc.emit('k', 't', 'b')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  it('libère le créneau en cas d’échec réseau (retry possible au prochain évènement)', async () => {
    process.env['ALERT_WEBHOOK_URL'] = 'https://hook.example/alert';
    const svc = new AlertService();
    fetchMock.mockRejectedValueOnce(new Error('network down'));

    expect(await svc.emit('k', 't', 'b')).toBe(false);
    // Deuxième tentative immédiate : le créneau a été relâché, donc on re-tente.
    expect(await svc.emit('k', 't', 'b')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('traite une réponse HTTP non-ok comme un échec', async () => {
    process.env['ALERT_WEBHOOK_URL'] = 'https://hook.example/alert';
    const svc = new AlertService();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    expect(await svc.emit('k', 't', 'b')).toBe(false);
  });
});
