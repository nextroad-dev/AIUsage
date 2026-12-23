import { formatPositiveNumberInput, parsePositiveNumberInput } from '@/ui/number-input';

describe('parsePositiveNumberInput', () => {
  it.each(['', ' ', '\t\n '])('treats only blank input as empty: %j', (input) => {
    expect(parsePositiveNumberInput(input)).toEqual({ type: 'empty' });
  });

  it.each([
    ['12', 12],
    ['12.50', 12.5],
    ['12,50', 12.5],
    [' 12,50 ', 12.5],
    ['0.5', 0.5],
    ['.5', 0.5],
    [',5', 0.5],
    ['12.', 12],
    ['12,', 12],
    ['0012.50', 12.5],
  ])('accepts a positive plain decimal: %s', (input, value) => {
    expect(parsePositiveNumberInput(String(input))).toEqual({ type: 'valid', value });
  });

  it.each([
    'Infinity',
    '-Infinity',
    'NaN',
    '-1',
    '-0.5',
    '0',
    '0.00',
    '0,00',
    '12 USD',
    '$12',
    '1,234.56',
    '1.234,56',
    '1,2,3',
    '1.2.3',
    '1 000',
    '1_000',
    '1e3',
    '0x10',
    '0b10',
    '+12',
    '.',
    ',',
  ])('rejects nonblank invalid input without treating it as empty: %j', (input) => {
    expect(parsePositiveNumberInput(input)).toEqual({ type: 'invalid' });
  });

  it('rejects decimal values that overflow or round down to zero', () => {
    expect(parsePositiveNumberInput('9'.repeat(309))).toEqual({ type: 'invalid' });
    expect(parsePositiveNumberInput(`0.${'0'.repeat(400)}1`)).toEqual({ type: 'invalid' });
  });
});

describe('formatPositiveNumberInput', () => {
  it.each([12.5, 0.0000001, 1.25e-8, 1.25e21, Number.MIN_VALUE, Number.MAX_VALUE])(
    'round-trips saved positive values without scientific notation: %s',
    (value) => {
      const text = formatPositiveNumberInput(value);
      expect(text).not.toMatch(/e/i);
      expect(parsePositiveNumberInput(text)).toEqual({ type: 'valid', value });
    },
  );
});
