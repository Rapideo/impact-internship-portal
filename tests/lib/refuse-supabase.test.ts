import { describe, it, expect } from 'vitest';
import { refuseSupabase } from '../../db/refuse-supabase';

describe('refuseSupabase', () => {
  it.each([
    'postgresql://u:s3cret@db.abc.supabase.co:5432/postgres',
    'postgresql://u:s3cret@aws-1-us-east-2.pooler.supabase.com:5432/postgres',
    'postgresql://u:s3cret@DB.ABC.SUPABASE.CO:5432/postgres',
    'postgresql://u:s3cret@db.abc.supabase.co.:5432/postgres',
    'postgresql://u:s3cret@127.0.0.1,db.abc.supabase.co/postgres',
    'https://abc.supabase.co',
    'not a url with s3cret',
  ])('refuses %s without printing it', (url) => {
    let message = '';
    try {
      refuseSupabase('DATABASE_URL', url);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('s3cret');
    expect(message).not.toContain('abc');
  });

  it.each([
    'postgresql://u:p@127.0.0.1:5434/impact_test',
    'postgresql://u:p@localhost/x',
    'postgresql://u:p@supabase.co.example.com/x',
    undefined,
  ])('allows %s', (url) => {
    expect(() => refuseSupabase('DATABASE_URL', url)).not.toThrow();
  });
});
