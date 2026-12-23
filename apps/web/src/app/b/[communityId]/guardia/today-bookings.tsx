import type { GuardBooking } from '@/lib/types';

const BOOKING_STATE: Record<GuardBooking['state'], [string, string]> = {
  upcoming: ['Por empezar', 'dorada'],
  in_use: ['En uso', 'verde'],
  ended: ['Terminada', ''],
};

/** Los espacios comunes reservados hoy, para saber quién va al SUM o a la cancha. */
export function TodayBookings({ bookings, title = 'Reservas de hoy' }: { bookings: GuardBooking[]; title?: string }) {
  return (
    <section aria-labelledby="reservas-titulo">
      <h2 id="reservas-titulo">
        {title} <span className="cuenta">{bookings.length}</span>
      </h2>
      <ul className="reservas-hoy">
        {bookings.map((booking) => {
          const [label, tag] = BOOKING_STATE[booking.state];
          return (
            <li key={booking.id} className={booking.state} aria-label={`Reserva de ${booking.amenityName}, UF ${booking.lotCode}`}>
              <div>
                <strong>{booking.amenityName}</strong>
                <span className="apagado">
                  {' '}
                  · de {booking.from} a {booking.until} · UF {booking.lotCode}, reservó {booking.bookedByName}
                </span>
                {booking.note && <div className="apagado">{booking.note}</div>}
              </div>
              <span className={`etiqueta ${tag}`}>{label}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
