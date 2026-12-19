import { PaymentSecrets } from '../src/fees/payment-secrets';

describe('credenciales de cobro cifradas', () => {
  const secrets = new PaymentSecrets('x'.repeat(40));
  const barrio = '6a1f8f9e-0000-4000-8000-000000000001';
  const otro = '6a1f8f9e-0000-4000-8000-000000000002';

  test('se guardan cifradas y se leen en el mismo barrio', () => {
    const sealed = secrets.seal(barrio, 'APP_USR-token-real');
    expect(sealed.toString('latin1')).not.toContain('APP_USR');
    expect(secrets.open(barrio, sealed)).toBe('APP_USR-token-real');
  });

  test('copiadas a otro barrio, o con otro secreto del servidor, no se leen', () => {
    const sealed = secrets.seal(barrio, 'APP_USR-token-real');
    expect(secrets.open(otro, sealed)).toBeNull();
    expect(new PaymentSecrets('y'.repeat(40)).open(barrio, sealed)).toBeNull();
  });

  test('un valor tocado no se lee', () => {
    const sealed = secrets.seal(barrio, 'APP_USR-token-real');
    sealed[sealed.length - 1] ^= 1;
    expect(secrets.open(barrio, sealed)).toBeNull();
    expect(secrets.open(barrio, Buffer.alloc(10))).toBeNull();
  });
});
