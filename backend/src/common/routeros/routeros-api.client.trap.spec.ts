import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { RouterOsApiClient } from './routeros-api.client';

const sentence = (words: string[]): Buffer =>
  Buffer.concat([
    ...words.map((w) => Buffer.concat([Buffer.from([Buffer.byteLength(w)]), Buffer.from(w)])),
    Buffer.from([0]),
  ]);

describe('RouterOsApiClient : !trap suivi de son !done en retard', () => {
  it('le !done en retard ne répond pas à la commande suivante', async () => {
    let received = 0;
    const server = createServer((socket) => {
      socket.on('data', () => {
        received += 1;
        if (received === 1) {
          socket.write(sentence(['!trap', '=message=no such item']));
          setTimeout(() => socket.write(sentence(['!done'])), 30);
        } else {
          setTimeout(() => {
            socket.write(sentence(['!re', '=.id=*1']));
            socket.write(sentence(['!done']));
          }, 60);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const client = new RouterOsApiClient({ host: '127.0.0.1', port, username: 'u', password: 'p' });
    await client.connect();
    try {
      await expect(client.command(['/a'])).rejects.toThrow('no such item');
      await expect(client.command(['/b'])).resolves.toEqual([{ '.id': '*1' }]);
    } finally {
      client.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
