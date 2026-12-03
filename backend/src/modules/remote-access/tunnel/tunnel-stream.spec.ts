import * as net from 'node:net';
import { TunnelStream } from './tunnel-stream';
import { decode, FrameType, INITIAL_CREDIT } from './tunnel-protocol';

/** Démarre un serveur TCP éphémère qui collecte les octets reçus. */
async function echoSink(): Promise<{
  port: number;
  received: () => Buffer;
  close: () => void;
}> {
  const chunks: Buffer[] = [];
  const server = net.createServer((sock) => {
    sock.on('data', (c) => chunks.push(c));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    received: () => Buffer.concat(chunks),
    close: () => server.close(),
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('TunnelStream — données reçues avant connexion', () => {
  it('rejoue les octets client reçus avant la fin du connect (pas de perte)', async () => {
    const sink = await echoSink();
    const sent: Buffer[] = [];

    const stream = new TunnelStream(
      1,
      (frame) => sent.push(frame),
      () => 0,
      () => {},
    );

    // Le client parle en premier : DATA avant que la socket routeur soit prête.
    const early = Buffer.from('WINBOX-HELLO');
    stream.onData(early);

    await stream.connect('127.0.0.1', sink.port);
    await wait(50);

    expect(sink.received().toString()).toBe('WINBOX-HELLO');

    // Le crédit client est réapprovisionné une fois les octets écrits (WINDOW).
    const credited = sent
      .map((f) => decode(f))
      .filter((f) => f.type === FrameType.WINDOW)
      .reduce((n, f) => n + (f as { credit: number }).credit, 0);
    expect(credited).toBe(early.length);

    stream.destroy();
    sink.close();
  });

  it('ne perd pas les octets post-connexion (chemin normal)', async () => {
    const sink = await echoSink();
    const stream = new TunnelStream(2, () => {}, () => 0, () => {});
    await stream.connect('127.0.0.1', sink.port);
    stream.onData(Buffer.from('AFTER'));
    await wait(50);
    expect(sink.received().toString()).toBe('AFTER');
    stream.destroy();
    sink.close();
  });

  it('ferme le stream si le client flood au-delà du crédit avant connexion', () => {
    let closed = false;
    const stream = new TunnelStream(3, () => {}, () => 0, () => {
      closed = true;
    });
    // Dépasse INITIAL_CREDIT avant tout connect() → teardown, pas de croissance mémoire.
    stream.onData(Buffer.alloc(INITIAL_CREDIT + 1));
    expect(closed).toBe(true);
  });
});
