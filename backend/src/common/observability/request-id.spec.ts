import {
  getRequestId,
  setRequestId,
  tenantStore,
} from '../context/tenant-context';
import { ContextLogger } from './context-logger';

describe('requestId AsyncLocalStorage propagation', () => {
  it('returns undefined outside any request scope', () => {
    expect(getRequestId()).toBeUndefined();
  });

  it('exposes the requestId seeded into the scope', () => {
    tenantStore.run({ requestId: 'req-1' }, () => {
      expect(getRequestId()).toBe('req-1');
    });
  });

  it('propagates the requestId across async boundaries', async () => {
    await tenantStore.run({ requestId: 'req-async' }, async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 1));
      expect(getRequestId()).toBe('req-async');
    });
  });

  it('isolates the requestId between concurrent scopes', async () => {
    const seen: Record<string, string | undefined> = {};
    await Promise.all([
      tenantStore.run({ requestId: 'a' }, async () => {
        await new Promise((r) => setTimeout(r, 5));
        seen.a = getRequestId();
      }),
      tenantStore.run({ requestId: 'b' }, async () => {
        await new Promise((r) => setTimeout(r, 1));
        seen.b = getRequestId();
      }),
    ]);
    expect(seen).toEqual({ a: 'a', b: 'b' });
  });

  it('setRequestId mutates the current scope', () => {
    tenantStore.run({}, () => {
      expect(getRequestId()).toBeUndefined();
      setRequestId('late');
      expect(getRequestId()).toBe('late');
    });
  });

  it('setRequestId is a no-op outside a scope', () => {
    expect(() => setRequestId('orphan')).not.toThrow();
    expect(getRequestId()).toBeUndefined();
  });
});

describe('ContextLogger', () => {
  it('prefixes string messages with the requestId inside a scope', () => {
    const logger = new ContextLogger();
    const spy = jest
      .spyOn(ConsoleLoggerProto, 'log')
      .mockImplementation(() => undefined);
    try {
      tenantStore.run({ requestId: 'req-log' }, () => {
        logger.log('hello');
      });
      expect(spy).toHaveBeenCalledWith('[req:req-log] hello');
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves messages untouched when no requestId is in scope', () => {
    const logger = new ContextLogger();
    const spy = jest
      .spyOn(ConsoleLoggerProto, 'log')
      .mockImplementation(() => undefined);
    try {
      logger.log('bare');
      expect(spy).toHaveBeenCalledWith('bare');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not stringify non-string messages', () => {
    const logger = new ContextLogger();
    const spy = jest
      .spyOn(ConsoleLoggerProto, 'error')
      .mockImplementation(() => undefined);
    const payload = { code: 'BOOM' };
    try {
      tenantStore.run({ requestId: 'req-obj' }, () => {
        logger.error(payload);
      });
      expect(spy).toHaveBeenCalledWith(payload);
    } finally {
      spy.mockRestore();
    }
  });
});

// Prototype of ConsoleLogger (super of ContextLogger) for spying on the
// delegated calls without depending on console output.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ConsoleLoggerProto = Object.getPrototypeOf(
  ContextLogger.prototype,
) as Record<string, (...args: unknown[]) => void>;
