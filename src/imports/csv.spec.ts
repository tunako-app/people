import { describe, expect, it } from 'vitest';
import { csvToRecords, parseCsvRows } from './csv';

describe('csv', () => {
  it('reads quotes, doubled quotes, CRLF and a semicolon separator', () => {
    expect(parseCsvRows('a;b\r\n"x;y";"say ""hi"""\r\n')).toEqual([
      ['a', 'b'],
      ['x;y', 'say "hi"'],
    ]);
  });

  it('maps the template columns to import records', () => {
    const [r] = csvToRecords(
      'name,email,teams,JobTitle\nAda Martin,ada@example.com,Accounting|Management,Accountant\n',
    );
    expect(r).toEqual({
      name: 'Ada Martin',
      email: 'ada@example.com',
      teamNames: ['Accounting', 'Management'],
      jobTitle: 'Accountant',
    });
  });

  it('refuses a file with no name column', () => {
    expect(() => csvToRecords('email\nx@y.z\n')).toThrow('no name column');
  });
});
