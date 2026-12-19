import { eventDayText, inviteMessage, parseGuestList } from '../src/lib/events';

describe('lista de invitados pegada o escrita, una persona por renglón', () => {
  test.each([
    ['Ana Gómez 30.111.222', { fullName: 'Ana Gómez', documentNumber: '30111222' }],
    ['Beto Pérez', { fullName: 'Beto Pérez', documentNumber: null }],
    ['Caro Díaz, DNI 28123456', { fullName: 'Caro Díaz', documentNumber: '28123456' }],
    ['Dani Ruiz;30222333', { fullName: 'Dani Ruiz', documentNumber: '30222333' }],
    ['Eva Luna - 27.333.444', { fullName: 'Eva Luna', documentNumber: '27333444' }],
    ['Fran Paz AB123456', { fullName: 'Fran Paz', documentNumber: 'AB123456' }],
    ['1. Gabi Sosa 29.000.111', { fullName: 'Gabi Sosa', documentNumber: '29000111' }],
    ['12) Hugo Vera', { fullName: 'Hugo Vera', documentNumber: null }],
    ['Juan Pablo II', { fullName: 'Juan Pablo II', documentNumber: null }],
    ['Lali 2', { fullName: 'Lali 2', documentNumber: null }],
  ])('"%s" se lee como %j', (line, expected) => {
    expect(parseGuestList(line)).toEqual([expected]);
  });

  test('los renglones vacíos no cuentan', () => {
    expect(parseGuestList('Ana\n\n   \nBeto\r\n')).toEqual([
      { fullName: 'Ana', documentNumber: null },
      { fullName: 'Beto', documentNumber: null },
    ]);
  });

  test('un renglón que es solo un documento no es un invitado: queda como está para que se vea el error', () => {
    expect(parseGuestList('30.111.222')).toEqual([{ fullName: '30.111.222', documentNumber: null }]);
  });
});

describe('mensaje para avisar a los invitados por WhatsApp', () => {
  test('dice el día de la semana con la fecha', () => {
    expect(eventDayText('2026-12-19')).toBe('sábado 19/12');
  });

  test('lleva qué, cuándo y dónde, y qué hacer en la guardia', () => {
    expect(
      inviteMessage(
        { title: 'Cumpleaños de Sofi', date: '2026-12-19', timeFrom: '21:00', timeUntil: '03:00', lotCode: '30' },
        'Solar del Bosque',
      ),
    ).toBe(
      'Te espero en Cumpleaños de Sofi, el sábado 19/12 de 21:00 a 03:00, en Solar del Bosque (UF 30). Estás en la lista: en la guardia decí tu nombre y mostrá tu DNI.',
    );
  });
});
