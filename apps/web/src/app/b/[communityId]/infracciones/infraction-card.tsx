import {
  INFRACTION_CATEGORY_LABEL,
  INFRACTION_STATUS_LABEL,
  INFRACTION_STATUS_TAG,
  formatDayTime,
  formatMoney,
} from '@/lib/labels';
import type { Infraction } from '@/lib/types';
import { PhotoStrip } from '@/components/attached-photos';

const OUTCOME_TEXT = {
  fined: 'Se aplicó una multa',
  warning: 'Se aplicó un apercibimiento',
  dismissed: 'Se anuló el acta',
} as const;

/** El acta con lo que pasó, el descargo de la UF y cómo se resolvió. Sirve en el panel y en el portal. */
export function InfractionCard({
  communityId,
  infraction: i,
  children,
}: {
  communityId: string;
  infraction: Infraction;
  children?: React.ReactNode;
}) {
  const title = `${INFRACTION_CATEGORY_LABEL[i.category]} en la UF ${i.lotCode}`;
  return (
    <article className="ficha acta" aria-label={title}>
      <div className="obra-cabeza">
        <h2>{title}</h2>
        <span className={`etiqueta ${INFRACTION_STATUS_TAG[i.status]}`}>{INFRACTION_STATUS_LABEL[i.status]}</span>
      </div>
      <dl className="acta-datos">
        <div>
          <dt>Cuándo</dt>
          <dd>{formatDayTime(i.occurredAt)}</dd>
        </div>
        {i.place && (
          <div>
            <dt>Dónde</dt>
            <dd>{i.place}</dd>
          </div>
        )}
        {i.plate && (
          <div>
            <dt>Patente</dt>
            <dd>{i.plate}</dd>
          </div>
        )}
        <div>
          <dt>Labró el acta</dt>
          <dd>{i.reportedByName}</dd>
        </div>
      </dl>
      <p className="acta-texto">{i.description}</p>
      <PhotoStrip
        count={i.photos}
        base={`/api/backend/communities/${communityId}/infractions/${i.id}/photos`}
        noun="del acta"
      />

      {i.appeal && (
        <section className="acta-parte" aria-label="Descargo de la UF">
          <h3>Descargo de {i.appeal.authorName}</h3>
          <p className="apagado">{formatDayTime(i.appeal.createdAt)}</p>
          <p className="acta-texto">{i.appeal.text}</p>
          <PhotoStrip
            count={i.appealPhotos}
            base={`/api/backend/communities/${communityId}/infractions/${i.id}/appeal-photos`}
            noun="del descargo"
          />
        </section>
      )}

      {i.decision && (
        <section className="acta-parte" aria-label="Resolución">
          <h3>
            {OUTCOME_TEXT[i.decision.outcome]}
            {i.decision.fineAmount !== null && ` de ${formatMoney(i.decision.fineAmount)}`}
          </h3>
          <p className="apagado">
            {i.decision.decidedByName}, {formatDayTime(i.decision.decidedAt)}
          </p>
          <p className="acta-texto">{i.decision.reason}</p>
        </section>
      )}
      {children}
    </article>
  );
}
