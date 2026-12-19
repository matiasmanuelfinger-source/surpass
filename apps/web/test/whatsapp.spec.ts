import { parcelMessage, whatsappLink, whatsappNumber } from '../src/lib/whatsapp';

describe('número de WhatsApp a partir del teléfono cargado', () => {
  test.each([
    ['11 5555-1212', '5491155551212'],
    ['011 15 5555-1212', '5491155551212'],
    ['(011) 15-5555-1212', '5491155551212'],
    ['+54 9 11 5555-1212', '5491155551212'],
    ['54 11 5555 1212', '5491155551212'],
    ['0221 15 456-7890', '5492214567890'],
    ['0351 15 123 4567', '5493511234567'],
    ['2944 123456', '5492944123456'],
  ])('%s se escribe %s', (phone, expected) => {
    expect(whatsappNumber(phone)).toBe(expected);
  });

  test.each([[null], [''], ['sin teléfono'], ['4567-8901'], ['123']])('%j no alcanza para armar un número', (phone) => {
    expect(whatsappNumber(phone)).toBeNull();
  });
});

describe('enlace para abrir WhatsApp con el mensaje listo', () => {
  test('con un número que se entiende, abre el chat de esa persona', () => {
    expect(whatsappLink('11 5555-1212', 'Hola Ana')).toBe('https://wa.me/5491155551212?text=Hola%20Ana');
  });

  test('sin un número que se entienda, abre WhatsApp para elegir a quién mandarlo', () => {
    expect(whatsappLink(null, 'Hola & chau')).toBe('https://wa.me/?text=Hola%20%26%20chau');
  });
});

describe('aviso de un paquete desde la guardia', () => {
  test('dice para quién es, de qué empresa, cuántos bultos y dónde retirarlo', () => {
    expect(
      parcelMessage('Olga Titular', 'Las Garzas', {
        recipientName: 'Olga Titular',
        carrier: 'Mercado Libre',
        pieces: 2,
        guardPostName: 'Garita principal',
      }),
    ).toBe(
      'Hola Olga Titular, llegó un paquete de Mercado Libre para Olga Titular (2 bultos). Está en la guardia de Las Garzas (Garita principal): pasá a retirarlo cuando puedas.',
    );
  });

  test('sin empresa y con un bulto, lo dice más corto', () => {
    expect(
      parcelMessage('Coni', 'Las Garzas', {
        recipientName: 'Olga Titular',
        carrier: null,
        pieces: 1,
        guardPostName: 'Garita principal',
      }),
    ).toBe(
      'Hola Coni, llegó un paquete para Olga Titular. Está en la guardia de Las Garzas (Garita principal): pasá a retirarlo cuando puedas.',
    );
  });
});
