import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from './zod-validation.pipe';

const schema = z.object({
  name: z.string().min(1),
  age: z.number().int().positive(),
});

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(schema);

  it('returns the parsed, typed value for a valid payload', () => {
    const out = pipe.transform({ name: 'Flo', age: 30 });
    expect(out).toEqual({ name: 'Flo', age: 30 });
  });

  it('strips nothing it should keep and respects the constructor schema', () => {
    const strictPipe = new ZodValidationPipe(z.string());
    expect(strictPipe.transform('hello')).toBe('hello');
    expect(() => strictPipe.transform(42)).toThrow(BadRequestException);
  });

  it('throws BadRequestException for an invalid payload', () => {
    expect(() => pipe.transform({ name: '', age: -1 })).toThrow(
      BadRequestException,
    );
  });

  it('exposes mapped issues (path + message) on the thrown exception', () => {
    try {
      pipe.transform({ name: '', age: -1 });
      fail('expected the pipe to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      const response = (err as BadRequestException).getResponse() as {
        message: string;
        issues: { path: string; message: string }[];
      };
      expect(response.message).toBe('Validation failed');
      expect(Array.isArray(response.issues)).toBe(true);
      expect(response.issues.map((i) => i.path).sort()).toEqual(['age', 'name']);
      for (const issue of response.issues) {
        expect(typeof issue.message).toBe('string');
      }
    }
  });
});
