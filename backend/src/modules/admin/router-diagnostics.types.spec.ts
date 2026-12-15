import {
  classifyHandshake,
  computeVerdict,
  isResolved,
  HANDSHAKE_STALE_S,
  type DiagnosticCheck,
} from './router-diagnostics.types';

const c = (status: DiagnosticCheck['status']): Pick<DiagnosticCheck, 'status'> => ({ status });

describe('router-diagnostics pure logic', () => {
  describe('computeVerdict', () => {
    it('HEALTHY quand tout est OK/SKIP', () => {
      expect(computeVerdict([c('OK'), c('SKIP'), c('OK')])).toBe('HEALTHY');
    });
    it('ISSUES quand au moins un WARN, aucun FAIL', () => {
      expect(computeVerdict([c('OK'), c('WARN'), c('SKIP')])).toBe('ISSUES');
    });
    it('CRITICAL dès un FAIL, prioritaire sur WARN', () => {
      expect(computeVerdict([c('WARN'), c('FAIL'), c('OK')])).toBe('CRITICAL');
    });
  });

  describe('isResolved', () => {
    it('vrai si aucun FAIL ni WARN', () => {
      expect(isResolved([c('OK'), c('SKIP')])).toBe(true);
    });
    it('faux si un WARN subsiste', () => {
      expect(isResolved([c('OK'), c('WARN')])).toBe(false);
    });
    it('faux si un FAIL subsiste', () => {
      expect(isResolved([c('OK'), c('FAIL')])).toBe(false);
    });
  });

  describe('classifyHandshake', () => {
    it('SKIP quand lecture live indisponible (null)', () => {
      expect(classifyHandshake(null).status).toBe('SKIP');
    });
    it('FAIL quand jamais de handshake (-1)', () => {
      expect(classifyHandshake(-1).status).toBe('FAIL');
    });
    it('OK quand handshake frais', () => {
      expect(classifyHandshake(120).status).toBe('OK');
    });
    it('WARN au-delà du seuil de 24 h', () => {
      expect(classifyHandshake(HANDSHAKE_STALE_S + 1).status).toBe('WARN');
    });
  });
});
